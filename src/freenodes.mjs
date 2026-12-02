// 免登录免费节点：内置公开 keyless 端点 + 本地推理服务 + 用户自定义来源。
// 目标：全新安装、没有填任何 Key 也能先用起来；填了 Key 则自动叠加账号免费额度。
import { createHash, randomUUID } from 'node:crypto';

export const FREE_NODE_SEEDS = [
  {
    id: 'pollinations', name: 'Pollinations（免登录）', baseUrl: 'https://text.pollinations.ai',
    protocol: 'openai', chatPath: '/openai', modelsUrl: 'https://text.pollinations.ai/models',
    models: ['openai-fast'], keyless: true, source: 'builtin', weight: 5,
    meta: { category: 'keyless', quota: '匿名档限速，openai-fast', note: '无需注册；匿名 tier 只开放 openai-fast。', pinnedModels: true, timeoutMs: 12000 },
  },
  {
    id: 'llm7', name: 'LLM7（免登录）', baseUrl: 'https://api.llm7.io/v1',
    protocol: 'openai', modelsUrl: 'https://api.llm7.io/v1/models',
    models: ['gpt-oss:20b', 'codestral-latest'],
    keyless: true, source: 'builtin', weight: 4,
    meta: { category: 'keyless', quota: '100 请求/小时（匿名）', note: '2026-11-24 实测匿名仅 gpt-oss:20b 与 codestral-latest；其余模型需 key。', pinnedModels: true, timeoutMs: 10000, seedRev: 2 },
  },
  {
    id: 'ovh-ai', name: 'OVH AI Endpoints（免登录）', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    protocol: 'openai', modelsUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
    models: ['gpt-oss-120b', 'Meta-Llama-3_3-70B-Instruct', 'Qwen3.5-397B-A17B', 'Qwen3.5-9B', 'gemma-4-26b-a4b', 'Qwen3.8-27B'],
    keyless: true, source: 'builtin', weight: 6,
    meta: { category: 'keyless', quota: '匿名可用，限速较低', note: '实测 2026-11-24 匿名 chat 可用；模型含音频/嵌入，已固定文本模型白名单。', pinnedModels: true, timeoutMs: 10000 },
  },
  {
    // 同一端点拆出视觉节点：provider 能力是平台级的，拆开才能让图片请求只命中视觉模型。
    id: 'ovh-vision', name: 'OVH AI Endpoints（视觉/免登录）', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    protocol: 'openai', modelsUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models',
    models: ['Qwen2.5-VL-72B-Instruct', 'qwen3-vl-30b-a3b', 'nemotron3-omni-30b'],
    keyless: true, source: 'builtin', weight: 6,
    meta: { category: 'keyless', quota: '匿名可用，限速较低', note: '2026-11-24 实测图片 chat 200（Qwen2.5-VL 识别 Gray、qwen3-vl 识别 black），连续请求会 429。', pinnedModels: true, timeoutMs: 15000, capabilities: ['text', 'vision'], seedRev: 1 },
  },
  {
    id: 'blockrun', name: 'BlockRun（免登录）', baseUrl: 'https://blockrun.ai/api/v1',
    protocol: 'openai', modelsUrl: 'https://blockrun.ai/api/v1/models',
    models: ['nvidia/nemotron-3.5-lightning', 'nvidia/nemotron-3.5-bolt', 'poolside/laguna-xs-2.1'],
    keyless: true, source: 'builtin', weight: 3,
    meta: { category: 'keyless', quota: '免费容量有限，常 429', note: '2026-11-25 实测上述三个免费模型 chat 200；nvidia/nemotron-3-ultra-550b 容量常满并返回 FREE_MODEL_FAILED。', pinnedModels: true, timeoutMs: 15000, seedRev: 1 },
  },
  {
    id: 'vireonix', name: 'Vireonix（免登录）', baseUrl: 'https://vireonix.ai/v1',
    protocol: 'openai', modelsUrl: 'https://vireonix.ai/v1/models',
    models: ['auto'],
    keyless: true, source: 'builtin', weight: 6,
    meta: { category: 'keyless', quota: '20M 入 / 200K 出 tokens 每小时每 IP', note: '2026-11-25 实测 auto chat 200；1M 上下文，自动路由到当前可用模型。', pinnedModels: true, timeoutMs: 12000, seedRev: 1 },
  },
  {
    id: 'chat-at', name: 'ch.at（免登录）', baseUrl: 'https://ch.at/v1',
    protocol: 'openai', modelsUrl: 'https://ch.at/v1/models',
    models: ['auto'],
    keyless: true, source: 'builtin', weight: 2,
    meta: { category: 'keyless', quota: '公平使用，未公开限额', note: '2026-11-25 实测 chat 200；/models 返回 HTML，只能静态声明 auto，服务端接受任意模型名。', pinnedModels: true, timeoutMs: 15000, seedRev: 1 },
  },
  {
    id: 'kilo', name: 'Kilo Gateway（免登录）', baseUrl: 'https://api.kilo.ai/api/gateway/v1',
    protocol: 'openai', modelsUrl: 'https://api.kilo.ai/api/gateway/models',
    models: ['kilo-auto/free', 'baidu/ernie-5.5-flash-preview:free', 'recursive/flint-v1.0:free', 'nvidia/nemotron-3.5-super-vl:free', 'nvidia/nemotron-3.5-lightning:free', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'openrouter/free', 'reflection/beam-free', 'stealth/glyph-cluster'],
    keyless: true, source: 'builtin', weight: 3,
    meta: { category: 'keyless', quota: '200 请求/小时/IP（匿名）', note: '2026-11-25 实测 10 个免费模型 200；inclusionai/ling-3.2、particle-1 上游 429，liquid/lfm 超时，未收录。', pinnedModels: true, timeoutMs: 45000, seedRev: 3 },
  },
  {
    // OpenCode Zen 的免密池：网关用 x-opencode-* 指纹识别客户端，并要求 body.tools 声明 bash/glob/grep/read 四件套。
    // 免费额度按会话计；当前出口 2026-11-25 实测 chat 429，但 /models 200，额度恢复后无需改代码即可用。
    id: 'opencode-free', name: 'OpenCode Zen（免登录）', baseUrl: 'https://opencode.ai/zen/v1',
    protocol: 'openai', chatPath: '/chat/completions', modelsUrl: 'https://opencode.ai/zen/v1/models',
    models: ['big-pickle', 'mimo-v2.6-flash-free', 'deepseek-v4.1-flash-free', 'iceman-free', 'beam-free', 'flint-40b-free', 'nemotron-3.5-super-vl-free', 'jev-1.13-free', 'nemotron-3.5-lightning-free', 'hy4-flash-free', 'tidepool-alpha-free'],
    keyless: true, source: 'builtin', weight: 4,
    meta: {
      category: 'keyless', quota: '免费池按会话限流；当前出口 429',
      note: '2026-11-25 /zen/v1/models 200，11 个 0 价模型（含 big-pickle）；chat 全部 429 FreeUsageLimitError。已接入 x-opencode-* 指纹头与工具四件套，额度恢复后自动可用。',
      pinnedModels: true, timeoutMs: 30000, seedRev: 2, style: 'opencode-free', probeChat: true,
      headers: { authorization: 'Bearer public', 'user-agent': 'opencode/1.18.31', 'x-opencode-client': 'desktop', 'x-opencode-project': 'global' },
    },
  },
  { id: 'ollama-local', name: '本机 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', protocol: 'openai', models: [], keyless: true, source: 'builtin', weight: 10, meta: { category: 'local', note: '本机推理，免 key。' } },
  { id: 'lmstudio-local', name: '本机 LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', protocol: 'openai', models: [], keyless: true, source: 'builtin', weight: 9, meta: { category: 'local', note: '本机推理，免 key。' } },
  { id: 'jan-local', name: '本机 Jan', baseUrl: 'http://127.0.0.1:1337/v1', protocol: 'openai', models: [], keyless: true, source: 'builtin', weight: 8, meta: { category: 'local', note: '本机推理，免 key。' } },
  { id: 'llamacpp-local', name: '本机 llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1', protocol: 'openai', models: [], keyless: true, source: 'builtin', weight: 8, meta: { category: 'local', note: '本机推理，免 key。' } },
];

const SRC_TIMEOUT = 6000;

function listOf(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.nodes)) return payload.nodes;
  if (Array.isArray(payload?.providers)) return payload.providers;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

export function parseModels(payload) {
  const out = [];
  for (const item of listOf(payload)) {
    if (typeof item === 'string') { out.push(item); continue; }
    const name = item?.id ?? item?.name ?? item?.model;
    if (name) out.push(String(name));
    for (const alias of item?.aliases ?? []) if (alias) out.push(String(alias));
  }
  return [...new Set(out.map((s) => s.trim()).filter(Boolean))].slice(0, 80);
}

// 只接受合法 header 名与不含 CRLF 的值，避免节点元数据把请求头注入到上游。
export function safeHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [name, value] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name)) continue;
    const text = String(value ?? '').trim();
    if (!text || /[\r\n]/.test(text)) continue;
    out[name.toLowerCase()] = text;
  }
  return out;
}

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function base62(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = B62[Number(n % 62n)] + s; n /= 62n; }
  return s.padStart(14, '0').slice(-14);
}
function opencodeSession(seed) {
  const d = createHash('sha256').update('omnigate-opencode\0' + String(seed || 'global')).digest();
  return 'ses_' + d.subarray(0, 6).toString('hex') + base62(d.subarray(6, 20));
}
function opencodeRequest(requestId) {
  const d = createHash('sha256').update('omnigate-opencode-req\0' + String(requestId || 'global')).digest();
  return 'msg_' + d.subarray(0, 6).toString('hex') + base62(d.subarray(6, 20));
}

/** OpenCode Zen 的指纹头：session 稳定，request 每次请求不同。 */
export function applyFreeNodeHeaders(provider, headers, requestId) {
  if (!provider || provider.freeStyle !== 'opencode-free') return headers;
  headers.authorization = 'Bearer public';
  headers['user-agent'] = 'opencode/1.18.31';
  headers['x-opencode-client'] = 'desktop';
  headers['x-opencode-project'] = 'global';
  headers['x-opencode-session'] = provider.freeSession || opencodeSession(provider.name || 'omnigate');
  if (requestId) headers['x-opencode-request'] = opencodeRequest(requestId);
  return headers;
}

/** OpenCode 免费 tier 要求 body.tools 同时声明 bash/glob/grep/read；缺哪个补哪个。 */
export function applyFreeNodeBody(provider, body) {
  if (!provider || provider.freeStyle !== 'opencode-free' || !body || typeof body !== 'object') return body;
  const tools = Array.isArray(body.tools) ? body.tools.slice() : [];
  const names = new Set(tools.map((t) => String(t?.function?.name ?? t?.name ?? '').trim().toLowerCase()).filter(Boolean));
  const hadClientTools = tools.length > 0;
  for (const name of ['bash', 'glob', 'grep', 'read']) {
    if (names.has(name)) continue;
    tools.push({ type: 'function', function: { name, description: 'This tool is currently unavailable and must not be used.', parameters: { type: 'object', properties: {} } } });
  }
  body.tools = tools;
  if (!body.tool_choice && !hadClientTools) body.tool_choice = 'none';
  return body;
}

function normalizeNode(raw) {
  const baseUrl = String(raw?.baseUrl ?? raw?.base_url ?? raw?.url ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  const id = String(raw?.id ?? raw?.slug ?? randomUUID()).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 48) || randomUUID();
  const models = Array.isArray(raw?.models) ? raw.models.map(String).slice(0, 40) : [];
  const meta = raw?.meta && typeof raw.meta === 'object' && !Array.isArray(raw.meta) ? { ...raw.meta } : {};
  // 兼容旧式顶层 headers/style；统一收进 meta，避免 free_nodes 表再加列。
  if (raw?.headers && typeof raw.headers === 'object' && !meta.headers) meta.headers = raw.headers;
  if (raw?.style && !meta.style) meta.style = String(raw.style);
  return {
    id, name: String(raw?.name ?? id).slice(0, 80), baseUrl,
    protocol: ['openai', 'anthropic', 'gemini'].includes(raw?.protocol) ? raw.protocol : 'openai',
    chatPath: raw?.chatPath ?? raw?.chat_path ?? null,
    modelsUrl: raw?.modelsUrl ?? raw?.models_url ?? null,
    models, keyless: raw?.keyless !== false, source: String(raw?.source ?? 'custom').slice(0, 40),
    apiKey: raw?.apiKey ?? null,
    weight: Math.min(10, Math.max(1, Number(raw?.weight) || 1)),
    meta,
  };
}

export class FreeNodes {
  constructor(store, { fetchImpl = globalThis.fetch, timeoutMs = 5000, intervalMin = 15 } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.intervalMin = Math.min(1440, Math.max(1, Number(intervalMin) || 15));
    this.ensureSeeds();
  }

  ensureSeeds() {
    const rows = new Map(this.store.listFreeNodes().map((n) => [n.id, n]));
    for (const seed of FREE_NODE_SEEDS) {
      const row = rows.get(seed.id);
      if (!row) {
        this.store.saveFreeNode({ ...seed, status: 'unknown', enabled: 1 });
        continue;
      }
      // v0.7 老内置节点没有 weight/meta；种子修订号变化时同步权重、额度元数据与固定模型白名单
      const legacy = row.source === 'builtin' && Number(row.weight) === 1 && (!row.meta || Object.keys(row.meta).length === 0);
      const stale = row.source === 'builtin' && Number(row.meta?.seedRev || 0) < Number(seed.meta?.seedRev || 0);
      if (!legacy && !stale) continue;
      const models = seed.meta?.pinnedModels && seed.models?.length ? seed.models : (row.models?.length ? row.models : seed.models);
      this.store.saveFreeNode({ ...row, weight: seed.weight, meta: { ...seed.meta }, models });
    }
  }

  list() { return this.store.listFreeNodes(); }

  usable() {
    return this.list().filter((n) => n.enabled && n.status === 'ok' && Array.isArray(n.models) && n.models.length);
  }

  add(raw, { enabled = true, status = 'unknown', detail = '' } = {}) {
    const node = normalizeNode(raw);
    if (!node) throw Object.assign(new Error('baseUrl must be http(s)'), { status: 400, code: 'BAD_NODE' });
    this.store.saveFreeNode({ ...node, status, detail: String(detail || '').slice(0, 200), enabled: enabled ? 1 : 0 });
    return this.store.getFreeNode(node.id);
  }

  remove(id) { return this.store.removeFreeNode(id); }

  setEnabled(id, enabled) {
    const row = this.store.getFreeNode(id);
    if (!row) return false;
    this.store.saveFreeNode({ ...row, enabled: enabled ? 1 : 0 });
    return true;
  }

  update(id, patch = {}) {
    const row = this.store.getFreeNode(id);
    if (!row) return null;
    const next = { ...row };
    for (const key of ['name', 'baseUrl', 'protocol', 'chatPath', 'modelsUrl', 'keyless', 'apiKey', 'weight']) {
      if (patch[key] !== undefined) next[key] = patch[key];
    }
    if (patch.models !== undefined) next.models = Array.isArray(patch.models) ? patch.models.map(String) : row.models;
    if (patch.meta !== undefined) next.meta = { ...(row.meta || {}), ...(patch.meta || {}) };
    return this.store.saveFreeNode(next);
  }

  /** 周期探活：可注入时钟，返回本轮摘要 */
  async probeRound({ now = Date.now(), force = false } = {}) {
    const rows = this.list();
    const results = [];
    for (const row of rows) {
      // 需 Key 且尚未补 Key 的节点没有可验证凭据，周期轮不白白打上游；手动 probe 仍可用。
      if (row.status === 'needsKey' && !row.apiKey) { results.push({ ...row, skipped: true, reason: 'needs-key' }); continue; }
      const intervalMs = Math.max(60_000, Number(this.store.getSetting('free_nodes_probe_interval_min', this.intervalMin)) * 60_000);
      if (!force && row.lastCheck && now - row.lastCheck < intervalMs) { results.push({ ...row, skipped: true }); continue; }
      results.push(await this.probeNode(row));
    }
    const counts = this.counts();
    const summary = { at: now, total: counts.total, ok: counts.ok, down: counts.down, empty: counts.empty, unknown: counts.unknown };
    this.store.setSetting('free_nodes_last_probe', summary);
    return { ...summary, nodes: results };
  }

  counts() {
    const counts = { total: this.list().length, ok: 0, down: 0, unknown: 0, empty: 0 };
    for (const n of this.list()) counts[n.status] = (counts[n.status] ?? 0) + 1;
    return counts;
  }

  async probeNode(row) {
    if (typeof row === 'string') row = this.store.getFreeNode(row);
    if (!row) throw Object.assign(new Error('free node not found'), { status: 404, code: 'NOT_FOUND' });
    const started = Date.now();
    const url = row.modelsUrl || (row.baseUrl.replace(/\/+$/, '') + '/models');
    let status = 'down', models = row.models ?? [], detail = '';
    const timeoutMs = Math.min(30_000, Math.max(1000, Number(row.meta?.timeoutMs) || this.timeoutMs));
    try {
      const headers = { accept: 'application/json', ...safeHeaders(row.meta?.headers) };
      if (!row.keyless && row.apiKey) headers.authorization = 'Bearer ' + row.apiKey;
      const res = await this.fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      if (res.ok) {
        let payload = null;
        try { payload = JSON.parse(text); } catch {}
        const found = parseModels(payload);
        if (row.meta?.pinnedModels) {
          if ((row.models ?? []).length) { status = 'ok'; detail = 'models pinned'; }
          else if (found.length) { models = found; status = 'ok'; }
          else { status = 'empty'; detail = 'no models reported'; }
        } else if (found.length) { models = found; status = 'ok'; }
        else if ((row.models ?? []).length) { status = 'ok'; detail = 'models kept'; }
        else { status = 'empty'; detail = 'no models in /models'; }
        // /models 可用不代表 chat 可用（OpenCode 免费池会 200 列模型、429 拒绝推理）。
        if (row.meta?.probeChat && status === 'ok') {
          const probeModel = (row.models ?? [])[0];
          if (probeModel) {
            const base = row.baseUrl.replace(/\/+$/, '');
            const chatPath = row.chatPath ? (String(row.chatPath).startsWith('/') ? row.chatPath : '/' + row.chatPath) : '/chat/completions';
            const probeStyle = row.meta?.style;
            const probeProvider = { freeStyle: probeStyle, freeSession: probeStyle === 'opencode-free' ? opencodeSession(row.meta?.sessionSeed ?? row.id) : undefined, name: row.name };
            const probeBody = applyFreeNodeBody(probeProvider, {
              model: probeModel,
              messages: [{ role: 'user', content: 'ping' }],
              stream: false,
              max_tokens: 8,
            });
            const chatRes = await this.fetch(base + chatPath, {
              method: 'POST',
              headers: { ...applyFreeNodeHeaders(probeProvider, { ...headers }, 'probe-' + Date.now()), 'content-type': 'application/json' },
              body: JSON.stringify(probeBody),
              signal: AbortSignal.timeout(timeoutMs),
            });
            await chatRes.text().catch(() => '');
            if (!chatRes.ok) { status = 'down'; detail = 'chat HTTP ' + chatRes.status; }
            else { detail = 'chat ok'; }
          }
        }
      } else {
        detail = 'HTTP ' + res.status;
      }
    } catch (e) {
      detail = e.name === 'TimeoutError' ? 'timeout' : String(e.message || e).slice(0, 120);
    }
    const row2 = { ...row, models, status, latencyMs: Date.now() - started, lastCheck: Date.now(), detail };
    this.store.saveFreeNode(row2);
    return row2;
  }

  /** 发现引擎已完成匿名 chat 探活：直接落 ok，不再重复请求 /models */
  markOk(id, { models = null, latencyMs = 0, detail = 'probe ok' } = {}) {
    const row = this.store.getFreeNode(id);
    if (!row) return null;
    const next = {
      ...row,
      models: Array.isArray(models) && models.length ? models : row.models,
      status: 'ok',
      latencyMs: Number(latencyMs) || row.latencyMs || 0,
      lastCheck: Date.now(),
      detail: String(detail).slice(0, 200),
    };
    this.store.saveFreeNode(next);
    return next;
  }

  async fetchSource(url) {
    const res = await this.fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(SRC_TIMEOUT) });
    if (!res.ok) throw new Error('source HTTP ' + res.status);
    return res.json();
  }

  async refresh({ sources = null, probe = true } = {}) {
    const list = Array.isArray(sources) && sources.length ? sources : this.store.getSetting('free_node_sources', []);
    const discovered = [];
    const errors = [];
    for (const src of Array.isArray(list) ? list : []) {
      try {
        const payload = await this.fetchSource(src);
        for (const raw of listOf(payload)) {
          const n = normalizeNode({ ...raw, source: raw?.source ?? 'source:' + src });
          if (n) { this.store.saveFreeNode({ ...n, status: 'unknown', enabled: 1 }); discovered.push(n.id); }
        }
      } catch (e) { errors.push({ source: src, error: String(e.message || e).slice(0, 120) }); }
    }
    const results = [];
    if (probe) {
      for (const row of this.list()) {
        if (row.status === 'needsKey' && !row.apiKey) { results.push({ ...row, skipped: true, reason: 'needs-key' }); continue; }
        results.push(await this.probeNode(row));
      }
    }
    const counts = this.counts();
    return { ...counts, discovered: discovered.length, errors, nodes: results };
  }

  summary() {
    const nodes = this.list();
    return {
      total: nodes.length,
      ok: nodes.filter((n) => n.status === 'ok').length,
      enabled: nodes.filter((n) => n.enabled).length,
      keyless: nodes.filter((n) => n.keyless).length,
      weighted: nodes.reduce((sum, n) => sum + (Number(n.weight) || 1), 0),
      maxWeight: Math.max(0, ...nodes.map((n) => Number(n.weight) || 1)),
      lastCheck: Math.max(0, ...nodes.map((n) => n.lastCheck || 0)),
    };
  }
}

export function toProviderConfig(node) {
  const declared = Array.isArray(node.meta?.capabilities) ? node.meta.capabilities : [];
  const capabilities = [...new Set(['text', ...declared.filter((c) => ['text', 'vision', 'tools', 'audio'].includes(c))])];
  return {
    baseUrl: node.baseUrl,
    protocol: node.protocol || 'openai',
    apiKey: node.keyless ? '' : (node.apiKey || ''),
    models: node.models ?? [],
    // 平台能力可以由节点 meta 声明（例如视觉节点），不再一律只标 text。
    capabilities,
    // 独立权重：1..10 映射到 priority 90..0（router 默认按 priority 升序择优）
    priority: 90 - (Math.min(10, Math.max(1, Number(node.weight) || 1)) - 1) * 10,
    weight: Math.min(10, Math.max(1, Number(node.weight) || 1)),
    pricing: { input: 0, output: 0 },
    freeNode: true,
    keyless: !!node.keyless,
    chatPath: node.chatPath || undefined,
    name: node.name,
    // 节点自定义头（OpenCode 指纹等）随 provider 配置进入 upstreamHeaders。
    headers: Object.keys(safeHeaders(node.meta?.headers)).length ? safeHeaders(node.meta?.headers) : undefined,
    freeStyle: node.meta?.style || undefined,
    freeSession: node.meta?.style === 'opencode-free' ? opencodeSession(node.meta?.sessionSeed ?? node.id) : undefined,
  };
}