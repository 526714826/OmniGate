// 智能路由 v0.3: 请求画像 -> 能力/上下文/意图/成本感知排序 + 可解释决策
// 设计目标: 1) 不让超长请求撞 400 context_length; 2) 图片/工具请求只走支持能力;
// 3) 代码类请求优先代码强模型; 4) 免费额度优先, 付费只作兜底; 5) 决策可解释可回放.

const NON_CHAT = /(embed|rerank|bge-|whisper|tts|asr|ocr|clip|moderation|safeguard|guardrail)/i;
const VISION_HINT = /(vl|vision|omni|llava|pixtral|internvl|gemini|gpt-4o|gpt-4\.1|gpt-5|claude-(3|4)|glm-4v|qwen[^ ]*vl|step-3\.7)/i;
const CODING_HINT = /(coder|deepseek-v4|glm-5|kimi-k2|minimax-m3|qwen3\.5|nemotron|mistral-large|gpt-oss-120b)/i;
const FAST_HINT = /(flash|lite|turbo|mini|air|small|tiny|nano|haiku)/i;

// 事实型元数据: 模型名 -> 上下文窗口 (token). 未命中时按家族推断.
const CONTEXT_EXACT = {
  'deepseek-v4-flash': 1048576, 'deepseek-v4-pro': 1048576,
  'deepseek-v4-flash-0731': 1048576, 'deepseek-v4-pro-0731': 1048576,
  'glm-5.2': 1048576, 'glm-5.1': 131072, 'kimi-k2.6': 262144,
  'minimax-m3': 1048576, 'minimax-m2.7': 204800,
  'sensenova-6.7-flash-lite': 131072, 'sensenova-u1-fast': 32768,
  'gemini-3.5-flash': 1048576, 'gpt-oss-120b': 131072,
  'qwen3.5-122b-a10b': 262144, 'qwen3.5-397b-a17b': 262144,
  'qwen3-vl-8b-instruct': 131072, 'qwen3-vl-235b-a22b-instruct': 131072,
  'nemotron-3-super-120b-a12b': 1048576, 'nemotron-3-ultra-550b-a55b': 1048576,
  'nemotron-3-nano-30b-a3b': 1048576, 'mistral-large-3-675b-instruct-2512': 262144,
  'mistral-small-4-119b-2603': 262144, 'mistral-medium-3.5-128b': 262144,
};
const FAMILY_CONTEXT = [
  [/gemini/i, 1048576],
  [/claude/i, 200000],
  [/(deepseek|glm|kimi|minimax|qwen|nemotron|mistral|sensenova|gpt-oss)/i, 131072],
  [/(gpt-4o|gpt-4\.1|gpt-5)/i, 128000],
  [/(gpt-3\.5|gpt-35)/i, 16384],
];
const DEFAULT_CONTEXT = 32768;

export function contextLimit(model) {
  const m = String(model || '');
  if (CONTEXT_EXACT[m] != null) return CONTEXT_EXACT[m];
  const base = m.split('/').pop();
  if (CONTEXT_EXACT[base] != null) return CONTEXT_EXACT[base];
  for (const [re, n] of FAMILY_CONTEXT) if (re.test(m)) return n;
  return DEFAULT_CONTEXT;
}

export function isNonChat(model) { return NON_CHAT.test(String(model || '')); }
export function supportsVisionModel(model) { return VISION_HINT.test(String(model || '')); }
export function isCodingModel(model) { return CODING_HINT.test(String(model || '')); }
export function isFastModel(model) { return FAST_HINT.test(String(model || '')); }

function textOf(part) {
  if (!part) return '';
  if (typeof part === 'string') return part;
  if (part.type === 'text') return String(part.text || '');
  if (part.type === 'tool_result') return String(part.content || part.text || '');
  return '';
}

export function estimateTokens(ir) {
  let cjk = 0, latin = 0, images = 0, calls = 0;
  const add = (s) => {
    for (const ch of String(s || '')) {
      const c = ch.codePointAt(0);
      if (c > 0x2e80) cjk++; else latin++;
    }
  };
  add(ir.system || '');
  for (const m of ir.messages || []) {
    for (const p of m.parts || []) {
      if (p && p.type === 'image') images++;
      else if (p && p.type === 'tool_call') { calls++; add(JSON.stringify(p.input || {})); }
      else add(textOf(p));
    }
  }
  for (const t of ir.tools || []) { calls++; add((t.name || '') + (t.description || '')); }
  const tokens = Math.ceil(cjk * 1.15 + latin / 3.4 + images * 900 + calls * 120) + 8;
  return tokens;
}

export function analyzeRequest(ir) {
  const hasImages = (ir.messages || []).some((m) => (m.parts || []).some((p) => p && p.type === 'image'));
  const hasTools = Array.isArray(ir.tools) && ir.tools.length > 0;
  const tokens = estimateTokens(ir);
  const maxOut = Number(ir.maxTokens || ir.max_tokens || 1024) || 1024;
  const last = [...(ir.messages || [])].reverse().find((m) => m.role === 'user');
  const lastText = (last?.parts || []).map(textOf).join(' ').slice(0, 4000);
  const codeish = /(代码|函数|报错|编译|重构|算法|正则|sql|bug|stack|traceback|typescript|python|rust|golang|java|api)/i.test(lastText + ' ' + String(ir.system || ''));
  const intent = hasImages ? 'vision' : codeish ? 'code' : 'chat';
  const needs = [];
  if (hasImages) needs.push('vision');
  if (hasTools) needs.push('tools');
  let complexity = 'standard';
  if (tokens > 16000 || (intent === 'code' && tokens > 2500) || (hasTools && tokens > 9000)) complexity = 'heavy';
  else if (tokens < 1200 && !hasTools && maxOut <= 1500) complexity = 'light';
  return { tokens, maxOut, needed: tokens + maxOut, hasImages, hasTools, intent, complexity, needs, lastText };
}

function whyFor(a, c, ctx) {
  const w = [];
  if (a.complexity === 'light' && isFastModel(c.upstreamModel)) w.push('轻量请求优先快模型');
  if (a.complexity === 'heavy' && !isFastModel(c.upstreamModel)) w.push('重请求优先强模型');
  if (a.intent === 'code') w.push(isCodingModel(c.upstreamModel) ? '代码意图命中代码强模型' : '代码意图但非专精模型');
  if (a.hasImages) w.push('需要视觉能力');
  if (a.hasTools) w.push('需要工具调用');
  if (ctx >= a.needed * 4) w.push('上下文余量充足');
  const price = c.provider?.pricing || {};
  if (c.provider?.free === true || (c.provider?.catalogId != null && !price.input && !price.output)) w.push('免费额度');
  return w;
}

/**
 * rank: 先按能力/上下文过滤, 再按意图与成本重排
 * 返回 { analysis, candidates, decision }
 */
export function rankSmart({ router, model, ir, strategy: strategyOverride } = {}) {
  const a = analyzeRequest(ir || { messages: [] });
  const strategy = strategyOverride || (a.complexity === 'light' ? 'latency' : 'priority');
  const list = router.plan(model, { caps: a.needs, strategy });
  const excluded = [];
  const overflow = [];
  const rows = [];
  for (const c of list) {
    const upstream = c.upstreamModel;
    if (isNonChat(upstream)) { excluded.push({ provider: c.providerId, model: upstream, reason: '非对话模型' }); continue; }
    if (a.hasImages && !supportsVisionModel(upstream)) { excluded.push({ provider: c.providerId, model: upstream, reason: '不支持图片输入' }); continue; }
    const ctx = contextLimit(upstream);
    if (ctx < a.needed) {
      excluded.push({ provider: c.providerId, model: upstream, reason: '上下文不足: 需要 ' + a.needed + ' > ' + ctx });
      overflow.push({ ...c, ctx });
      continue;
    }
    let score = Number(c.score) || 0;
    const price = c.provider?.pricing || {};
    const isFree = c.provider?.free === true || (c.provider?.catalogId != null && !price.input && !price.output);
    if (isFree) score -= 6;
    if (a.complexity === 'light' && isFastModel(upstream)) score -= 5;
    if (a.complexity === 'heavy' && isFastModel(upstream)) score += 4;
    if (a.intent === 'code') score += isCodingModel(upstream) ? -9 : 3;
    const lat = router.latency?.get?.(c.providerId);
    if (lat != null) score += Math.min(6, lat / 400);
    if (ctx < a.needed * 1.5) score += 2;
    rows.push({ ...c, ctx, ctxLimit: ctx, score, why: whyFor(a, c, ctx) });
  }
  if (!rows.length && overflow.length) {
    for (const c of overflow) rows.push({ ...c, ctxLimit: c.ctx, score: Number(c.score) || 0, why: ['上下文可能超限, 但别无选择'], risk: 'context-overflow' });
  }
  if (!rows.length && !overflow.length) {
    // 能力过滤后为空: 回落 router 原始候选, 明确标记风险
    for (const c of list) {
      rows.push({ ...c, ctxLimit: contextLimit(c.upstreamModel), score: Number(c.score) || 0, why: ['能力不匹配但强制回退'], risk: 'capability' });
    }
  }
  rows.sort((x, y) => x.score - y.score || String(x.providerId).localeCompare(String(y.providerId)) || String(x.upstreamModel).localeCompare(String(y.upstreamModel)));
  const chosen = rows[0];
  const decision = {
    model: String(model || ''), strategy, tokens: a.tokens, maxOut: a.maxOut, needed: a.needed,
    needs: a.needs, intent: a.intent, complexity: a.complexity,
    chosen: chosen ? { provider: chosen.providerId, model: chosen.upstreamModel, contextLimit: chosen.ctxLimit, free: chosen.provider?.free === true || (chosen.provider?.catalogId != null && !(chosen.provider?.pricing?.input || chosen.provider?.pricing?.output)), risk: chosen.risk || null } : null,
    why: chosen?.why || [], excluded: excluded.slice(0, 10), candidates: rows.map((r) => ({ provider: r.providerId, model: r.upstreamModel, contextLimit: r.ctxLimit, score: Number(r.score.toFixed(2)), why: r.why, risk: r.risk || null })),
  };
  return { analysis: a, candidates: rows, decision };
}

export function describeDecision(d) {
  if (!d || !d.chosen) return '';
  const s = d.chosen.provider + '/' + d.chosen.model + ' intent=' + d.intent + ' tier=' + d.complexity + ' tokens~' + d.tokens + ' ctx=' + d.chosen.contextLimit + ' why=' + d.why.join(',');
  return encodeURIComponent(s);
}
