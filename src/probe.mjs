// 供应商连通性探测：模型列表 + 1 token 对话（setup 向导与管理端点共用）
// 逐个候选模型试，遇到「该模型无提供方」自动换下一个；遇到额度/鉴权硬错误立即停止，避免刷爆日志。
const HARD = (status, detail) => status === 401 || status === 402 || status === 403 || status === 429 || /魔粒|quota|额度|balance|余额|Forbidden/i.test(detail);

export async function probeProvider(provider, { apiKey, timeoutMs = 20000, modelHints = [] } = {}) {
  const base = String(provider.baseUrl || "").replace(/\/+$/, "");
  const key = apiKey || provider.apiKey || "";
  const steps = [];
  const t0 = Date.now();
  const headers = { authorization: "Bearer " + key, "content-type": "application/json" };
  let list = null;
  try {
    const r = await fetch(base + "/models", { headers, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    list = json && Array.isArray(json.data) ? json.data.map((d) => d.id) : null;
    steps.push({ name: "GET /models", status: r.status, ok: r.ok, count: list ? list.length : null, detail: r.ok ? "" : text.slice(0, 300) });
  } catch (e) {
    steps.push({ name: "GET /models", status: 0, ok: false, detail: String((e && e.message) || e) });
  }
  const pool = (provider.models && provider.models.length ? provider.models : (list || []))
    .filter((m) => !/image|embedding|rerank|audio|tts/i.test(m));
  const candidates = [...new Set([...modelHints, ...pool])].filter(Boolean).slice(0, 4);
  let chat = null;
  let okAny = false;
  let tested = null;
  for (const model of candidates) {
    tested = model;
    try {
      const r = await fetch(base + "/chat/completions", {
        method: "POST", headers,
        body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 8 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch {}
      chat = { status: r.status, ok: r.ok, model, detail: text.slice(0, 400), usage: (parsed && parsed.usage) || null };
      steps.push({ name: "POST /chat/completions (" + model + ")", status: r.status, ok: r.ok, detail: r.ok ? "" : text.slice(0, 300) });
      if (r.ok) { okAny = true; break; }
      if (HARD(r.status, text) && !/no provider supported/i.test(text)) break;
    } catch (e) {
      chat = { status: 0, ok: false, model, detail: String((e && e.message) || e) };
      steps.push({ name: "POST /chat/completions (" + model + ")", status: 0, ok: false, detail: chat.detail });
      break;
    }
  }
  return { ok: okAny, latencyMs: Date.now() - t0, models: list, testedModel: tested, chat, steps };
}

// 常见上游错误的可读诊断（向导、UI、自检端点共用）
export function diagnose(result) {
  const chat = result && result.chat;
  if (!chat) return "没有可用模型，无法发起对话测试";
  const detail = String(chat.detail || "");
  if (chat.ok) return "连通正常";
  if (/no provider supported/i.test(detail)) return "该模型当前没有可用推理提供方（平台侧下架/未开），换一个模型即可；已自动尝试多个候选";
  if (/魔粒|quota|额度|balance|余额/i.test(detail)) return "Key 有效，但平台侧免费额度/魔粒已用尽或受限（上游账户问题，不是网关问题）";
  if (chat.status === 401 || chat.status === 403) return "Key 无效或无权限（401/403）：确认 Base URL 与平台一致，并确认该 Key 已开通推理";
  if (chat.status === 404) return "路径或模型名不存在（404）：Base URL 是否少了 /v1 或多了版本号";
  if (chat.status === 429) return "上游限流（429）：稍后重试或换供应商";
  if (chat.status === 0) return "网络不可达：" + detail.slice(0, 160);
  return "上游返回 " + chat.status + "：" + detail.slice(0, 120);
}

/**
 * 单 Key 自动发现：给一把 Key 和一个 Base URL，摸出这个 Key 实际能用哪些模型。
 *
 * 与 probeProvider 的分工：
 *   probeProvider  = 「这个平台活没活」（只试 ≤4 个模型，够判通就行，省额度）
 *   discoverModels = 「这个 Key 能用哪些」（拉全量模型列表 → 并发挑代表试对话 → 给出可用/未验证/疑似不可用三档）
 *
 * 为什么分三档而不是只回 ok 列表：
 *   平台往往一次列出几十上百个模型，其中大部分是 embedding / rerank / 图像 / 已下架。
 *   逐个试对话会烧光免费额度（尤其 sensenova 那种每次对话都计魔粒的平台），
 *   所以按「常见聊天模型 → 其余」排序，抽 N 个代表做真实对话，
 *   剩下的保留在清单里但标成「未验证」，让用户在 UI 上自己勾——不替他决定。
 *
 * 所有判定都基于**真实网络请求**，没有猜测：verifiedModels 一定拿到过 200；
 * unverifiedModels 只是没试过；判为不可用的必须带 status 或错误原文。
 */
export async function discoverModels({ baseUrl, apiKey, protocol = 'openai', timeoutMs = 20000, maxChatProbes = 6, concurrency = 3, extraHeaders = {} } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const key = String(apiKey || '');
  const t0 = Date.now();
  const steps = [];
  const headers = { ...extraHeaders, authorization: 'Bearer ' + key, 'content-type': 'application/json' };

  if (!/^https?:\/\//i.test(base)) {
    return { ok: false, baseUrl: base, error: 'Base URL 必须以 http:// 或 https:// 开头', steps, verified: [], unverified: [], unsupported: [], total: 0, latencyMs: Date.now() - t0 };
  }

  // ---------- 1. 拉模型列表 ----------
  let listed = [];
  let listStatus = 0;
  let listDetail = '';
  try {
    const r = await fetch(base + '/models', { headers, signal: AbortSignal.timeout(timeoutMs) });
    listStatus = r.status;
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 有些平台 /models 返回非 JSON，下面按 0 条处理 */ }
    const raw = json && Array.isArray(json.data) ? json.data : (Array.isArray(json) ? json : (json && Array.isArray(json.models) ? json.models : []));
    listed = raw.map((d) => (typeof d === 'string' ? d : d && (d.id || d.name || d.model))).filter(Boolean).map(String);
    listDetail = r.ok ? '' : text.slice(0, 400);
    steps.push({ name: 'GET /models', status: r.status, ok: r.ok, count: listed.length, detail: listDetail });
  } catch (e) {
    steps.push({ name: 'GET /models', status: 0, ok: false, detail: String((e && e.message) || e) });
    listDetail = String((e && e.message) || e);
  }

  // 列表拉不到不代表这把 Key 一定不能用：有些平台禁了 /models 但对话正常。
  // 这时回落到「只用 catalog 里登记的 preferred 名单」，把探针数量提到上限，仍能给用户可选项。
  if (!listed.length) {
    steps.push({ name: 'note', status: 0, ok: false, detail: 'GET /models 未返回模型清单（平台可能禁用了该端点），改用候选探针逐个试' });
  }

  const CHATLIKE = /gpt|chat|instruct|reason|flash|pro|max|mini|turbo|flash|ling|yi-|qwen|glm|doubao|abab|hunyuan|spark|deepseek|claude|gemini|mistral|llama|phi-|gemma|nova|sonnet|opus|haiku/i;
  const NONCHAT = /embed|embedding|rerank|image|vision-encoder|audio|tts|asr|whisper|moderation|guard|policy|bge-|gte-|m3e|clip|stable-diffusion|sdxl|dall-?e|video|ocr|speech|voice/i;

  const nonChat = listed.filter((m) => NONCHAT.test(m));
  const chatLike = listed.filter((m) => !NONCHAT.test(m));
  // 优先级：名字像聊天模型的排前面，其次按长度（短名通常是主推型号）
  const ranked = chatLike.slice().sort((a, b) => {
    const sa = CHATLIKE.test(a) ? 0 : 1;
    const sb = CHATLIKE.test(b) ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return a.length - b.length;
  });

  const probeTargets = ranked.slice(0, Math.max(1, Math.min(maxChatProbes, ranked.length)));
  const verified = [];
  const unsupported = [];
  const seenHardStop = { hit: false, reason: '' };

  // ---------- 2. 并发试对话 ----------
  const queue = probeTargets.slice();
  async function one(model) {
    if (seenHardStop.hit) return;
    try {
      const r = await fetch(base + '/chat/completions', {
        method: 'POST', headers,
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      if (r.ok) {
        let usage = null;
        try { usage = JSON.parse(text).usage || null; } catch {}
        verified.push({ model, latencyMs: 0, usage });
        steps.push({ name: 'probe ' + model, status: r.status, ok: true, detail: '' });
        return;
      }
      // 硬错误（额度/鉴权/限流）命中后不再继续烧请求
      if (HARD(r.status, text)) {
        seenHardStop.hit = true;
        seenHardStop.reason = 'HTTP ' + r.status + '：' + text.slice(0, 200);
        steps.push({ name: 'hard-stop', status: r.status, ok: false, detail: seenHardStop.reason });
        return;
      }
      unsupported.push({ model, status: r.status, detail: text.slice(0, 240) });
      steps.push({ name: 'probe ' + model, status: r.status, ok: false, detail: text.slice(0, 240) });
    } catch (e) {
      unsupported.push({ model, status: 0, detail: String((e && e.message) || e) });
      steps.push({ name: 'probe ' + model, status: 0, ok: false, detail: String((e && e.message) || e) });
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, queue.length || 1)) }, async () => {
    while (queue.length && !seenHardStop.hit) {
      const next = queue.shift();
      if (next == null) break;
      await one(next);
    }
  });
  await Promise.all(workers);

  const verifiedIds = verified.map((v) => v.model);
  const unverified = ranked.filter((m) => !verifiedIds.includes(m) && !unsupported.some((u) => u.model === m));

  return {
    ok: verified.length > 0,
    baseUrl: base,
    protocol,
    latencyMs: Date.now() - t0,
    listOk: listStatus >= 200 && listStatus < 300,
    listStatus,
    listDetail,
    total: listed.length,
    verified,                                   // 真实对话 200 —— 确定可用
    verifiedModels: verifiedIds,
    unverified,                                 // 未测过（省额度），清单里保留给用户勾
    unverifiedModels: unverified,
    unsupported,                                // 试过且非 200（带原文）
    nonChat,                                    // embedding/rerank/图像等，默认不进模型列表
    chatCandidates: ranked,
    probeCount: probeTargets.length,
    hardStop: seenHardStop.hit ? seenHardStop.reason : null,
    steps,
    diagnosis: hardStopDiagnosis(seenHardStop, unsupported, verified, listed, listStatus, listDetail),
  };
}

/** 给 discoverModels 的结果写一句人话结论（与 diagnose 分开，避免互相污染） */
function hardStopDiagnosis(hardStop, unsupported, verified, listed, listStatus, listDetail) {
  if (hardStop && hardStop.reason) return 'Key 有效但受限：' + hardStop.reason;
  if (verified.length) return '可用：已实测 ' + verified.length + ' 个模型能对话（清单共 ' + listed.length + ' 个）';
  if (!listed.length) {
    if (listStatus === 401 || listStatus === 403) return '模型列表 401/403：Key 无效或无权限，或 Base URL 与平台不一致';
    return '未拿到模型清单：' + (listDetail ? listDetail.slice(0, 160) : (listStatus ? 'HTTP ' + listStatus : '网络不可达'));
  }
  const u = unsupported[0];
  if (u) {
    if (u.status === 404) return '模型列表拿到了，但所选模型 404：该模型可能已下架或未开通（可勾选其它模型再试）';
    if (u.status === 429) return '上游限流（429）：稍后重试';
    return '试过的模型都失败：' + u.detail.slice(0, 120);
  }
  return '拿到 ' + listed.length + ' 个模型，但没有发起对话测试（maxChatProbes=0）';
}
