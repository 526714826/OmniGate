// 全网免费节点发现：从公开清单、搜索引擎结果与内置目录提取候选端点，
// 匿名探测 /models + chat，只有真正免 Key 可用的节点才自动加入。
// 安全：默认拒绝 localhost / 内网 / 链路本地地址，并做 DNS 复核，避免被当成 SSRF 跳板。
import dns from 'node:dns/promises';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { parseModels } from './freenodes.mjs';

export const DISCOVERY_CATALOG = [
  // 已知 keyless / 社区免费网关（FreeLLMAPI 注册表与 cool-ai-stuff 清单交叉核对）
  { name: 'LLM7', baseUrl: 'https://api.llm7.io/v1', source: 'catalog:freellmapi' },
  { name: 'Kilo Gateway', baseUrl: 'https://api.kilo.ai/api/gateway/v1', source: 'catalog:freellmapi' },
  { name: 'OVH AI Endpoints', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1', source: 'catalog:freellmapi' },
  { name: 'BlockRun', baseUrl: 'https://blockrun.ai/api/v1', source: 'catalog:github-keyless' },
  { name: 'Vireonix', baseUrl: 'https://vireonix.ai/v1', source: 'catalog:github-keyless' },
  { name: 'ch.at', baseUrl: 'https://ch.at/v1', source: 'catalog:github-keyless' },
  { name: 'VoidAI', baseUrl: 'https://api.voidai.app/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'NagaAI', baseUrl: 'https://api.naga.ac/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'Zanity', baseUrl: 'https://api.zanity.xyz/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'Kimetsu', baseUrl: 'https://api.kimetsu.ai/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'Navy', baseUrl: 'https://api.navy/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'MNNAI', baseUrl: 'https://api.mnnai.ru/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'WeBraft', baseUrl: 'https://api.webraft.in/freeapi', source: 'catalog:cool-ai-stuff' },
  { name: 'VoltAI', baseUrl: 'https://voltaisite.onrender.com/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'HCAP', baseUrl: 'https://hcap.ai/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'NexeonAI', baseUrl: 'https://nexeonai.com/v1', source: 'catalog:cool-ai-stuff' },
  { name: 'B.AI', baseUrl: 'https://api.b.ai/v1', source: 'catalog:freellmapi' },
  { name: 'AnyAPI', baseUrl: 'https://api.anyapi.ai/v1', source: 'catalog:freellmapi' },
  { name: 'PowerTokens', baseUrl: 'https://api.powertokens.ai/v1', source: 'catalog:freellmapi' },
  { name: 'CheapLLM', baseUrl: 'https://cheapllm.shop/v1', source: 'catalog:freellmapi' },
  { name: 'Routeway', baseUrl: 'https://api.routeway.ai/v1', source: 'catalog:freellmapi' },
  { name: 'BazaarLink', baseUrl: 'https://bazaarlink.ai/api/v1', source: 'catalog:freellmapi' },
  { name: 'AINative', baseUrl: 'https://api.ainative.studio/api/v1', source: 'catalog:freellmapi' },
  { name: 'AionLabs', baseUrl: 'https://api.aionlabs.ai/v1', source: 'catalog:freellmapi' },
  { name: 'Requesty', baseUrl: 'https://router.requesty.ai/v1', source: 'catalog:freellmapi' },
  { name: 'Nara Router', baseUrl: 'https://router.bynara.id/v1', source: 'catalog:freellmapi' },
  { name: 'Sea Lion', baseUrl: 'https://api.sea-lion.ai/v1', source: 'catalog:freellmapi' },
  { name: 'OrcaRouter', baseUrl: 'https://api.orcarouter.ai/v1', source: 'catalog:freellmapi' },
  { name: 'UnoRouter', baseUrl: 'https://api.unorouter.com/v1', source: 'catalog:freellmapi' },
  { name: 'XKiro', baseUrl: 'https://api.xkiro.com/v1', source: 'catalog:freellmapi' },
  { name: 'LongCat', baseUrl: 'https://api.longcat.chat/openai/v1', source: 'catalog:freellmapi' },
  { name: '讯飞星火', baseUrl: 'https://spark-api-open.xf-yun.com/v1', source: 'catalog:freellmapi' },
  { name: 'Reka', baseUrl: 'https://api.reka.ai/v1', source: 'catalog:freellmapi' },
  { name: 'SiliconFlow 国际', baseUrl: 'https://api.siliconflow.com/v1', source: 'catalog:freellmapi' },
  { name: 'Agnes AI', baseUrl: 'https://apihub.agnes-ai.com/v1', source: 'catalog:freellmapi' },
  { name: 'OpenCode Zen', baseUrl: 'https://opencode.ai/zen/v1', source: 'catalog:freellmapi' },
  { name: 'Hugging Face Router', baseUrl: 'https://router.huggingface.co/v1', source: 'catalog:freellmapi' },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', source: 'catalog:freellmapi' },
  { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', source: 'catalog:freellmapi' },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', source: 'catalog:freellmapi' },
  { name: 'NVIDIA NIM', baseUrl: 'https://integrate.api.nvidia.com/v1', source: 'catalog:freellmapi' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', source: 'catalog:freellmapi' },
  { name: 'Pollinations', baseUrl: 'https://text.pollinations.ai/openai', source: 'catalog:community' },
  { name: 'AirForce', baseUrl: 'https://api.airforce/v1', source: 'catalog:community' },
  { name: 'VoltAPI', baseUrl: 'https://api.voltapi.online/v1', source: 'catalog:community' },
  { name: 'Paxsenix', baseUrl: 'https://api.paxsenix.biz.id/v1', source: 'catalog:community' },
];

export const DISCOVERY_SOURCES = [
  'https://raw.githubusercontent.com/zukixa/cool-ai-stuff/main/README.md',
  'https://cdn.jsdelivr.net/gh/zukixa/cool-ai-stuff@main/README.md',
];

export const DISCOVERY_QUERIES = [
  '"free LLM API" "v1/models" no key',
  '"OpenAI compatible" free API keyless endpoint',
  '"v1/chat/completions" free "no api key"',
  '"baseUrl" "api key" free OpenAI compatible proxy',
];

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36 OmniGateDiscovery/1.0';
const MAX_TEXT = 1_800_000;
const MAX_CANDIDATES = 90;
const BLOCK_HOSTS = [
  'localhost', 'localhost.localdomain', 'metadata.google.internal', 'instance-data',
  'github.com', 'raw.githubusercontent.com', 'githubusercontent.com', 'gist.github.com',
  'bing.com', 'microsoft.com', 'duckduckgo.com', 'google.com', 'youtube.com', 'reddit.com',
  'twitter.com', 'x.com', 'discord.com', 'npmjs.com', 'pypi.org', 'openai.com', 'anthropic.com',
  'cloudflare.com', 'vercel.com', 'netlify.com', 'wikipedia.org', 'medium.com',
];

const NON_CHAT = /(^|[/:_-])(embed|embedding|rerank|reranker|moderation|whisper|tts|speech|transcrib|audio|image|images|video|sdxl|flux|diffusion)([/:_-]|$)/i;

function isPrivateIp(ip) {
  if (!net.isIP(ip)) return false;
  let s = String(ip).toLowerCase();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (net.isIPv4(s)) {
    const p = s.split('.').map(Number);
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80');
}

function isBlockedHost(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return true;
  if (BLOCK_HOSTS.includes(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return true;
  return isPrivateIp(h);
}

function cleanUrl(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/&amp;/g, '&').replace(/\\\//g, '/');
  s = s.replace(/[),.;!?]+$/, '').replace(/["'<>\]]+$/, '');
  return s;
}

/** 把任意 /models、/chat/completions、/completions 链接归一成 OpenAI base。 */
export function normalizeCandidate(raw, { allowPrivate = false } = {}) {
  let u;
  try { u = new URL(cleanUrl(raw)); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (!host || (!allowPrivate && isBlockedHost(host))) return null;
  let p = u.pathname.replace(/\/+$/, '');
  p = p.replace(/\/(chat\/completions|completions|models)$/i, '');
  p = p.replace(/\/models$/i, '');
  if (!p || p === '/') p = '/v1';
  // 只接受看起来像 API 的路径，避免把官网/文档页当端点。
  if (!/\/v1$|\/api\/v1$|\/openai$|\/freeapi$|\/zen\/v1$/i.test(p) && !/^\/v1\//.test(p)) return null;
  u.pathname = p;
  u.search = '';
  u.hash = '';
  const baseUrl = u.toString().replace(/\/+$/, '');
  return {
    name: host,
    baseUrl,
    modelsUrl: baseUrl + '/models',
    chatUrl: baseUrl + '/chat/completions',
    source: 'web',
  };
}

function candidateKey(c) {
  try { const u = new URL(c.baseUrl); return (u.host + u.pathname).toLowerCase(); } catch { return c.baseUrl; }
}

function decodeBing(u) {
  const s0 = String(u || '').replace(/&amp;/g, '&');
  const m = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(s0);
  if (!m) return null;
  try {
    const s = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    return /^https?:\/\//i.test(s) ? s : null;
  } catch { return null; }
}

function extractUrls(text) {
  const out = [];
  const re = /https?:\/\/[^\s"'<>\]\)]+/g;
  let m;
  while ((m = re.exec(text)) && out.length < 600) out.push(m[0]);
  const bing = /[?&]u=a1([A-Za-z0-9_-]+)/g;
  while ((m = bing.exec(text)) && out.length < 800) {
    const d = decodeBing(m[0]);
    if (d) out.push(d);
  }
  return out;
}

async function assertPublicHost(host, allowPrivate) {
  if (allowPrivate) return;
  if (isBlockedHost(host)) throw Object.assign(new Error('private or blocked host'), { code: 'BLOCKED_HOST' });
  let rows;
  try { rows = await dns.lookup(host, { all: true, verbatim: true }); } catch (e) {
    throw Object.assign(new Error('dns: ' + e.message), { code: 'DNS_FAILED' });
  }
  if (!rows.length || rows.some((r) => isPrivateIp(r.address))) {
    throw Object.assign(new Error('host resolves to private address'), { code: 'BLOCKED_HOST' });
  }
}

async function fetchText(url, { timeoutMs = 8000, follow = false } = {}) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9' },
    redirect: follow ? 'follow' : 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!follow && res.status >= 300 && res.status < 400) throw new Error('redirect not followed (HTTP ' + res.status + ')');
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  return text.slice(0, MAX_TEXT);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const idx = i++;
      if (idx >= items.length) return;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

function pickChatModel(models) {
  for (const m of models) if (!NON_CHAT.test(m)) return m;
  return models[0] || null;
}

async function probe(c, { allowPrivate = false, timeoutMs = 5000, chatTimeoutMs = 7000 } = {}) {
  const started = Date.now();
  const base = { baseUrl: c.baseUrl, name: c.name, source: c.source, suggestedId: slugOf(c) };
  try { await assertPublicHost(new URL(c.baseUrl).hostname, allowPrivate); }
  catch (e) { return { ...base, status: e.code === 'BLOCKED_HOST' ? 'blocked' : 'down', detail: e.message, latencyMs: Date.now() - started }; }

  let models = [];
  try {
    const res = await fetch(c.modelsUrl, { headers: { accept: 'application/json', 'user-agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 || res.status === 403) return { ...base, status: 'needsKey', statusCode: res.status, models: [], detail: 'models HTTP ' + res.status, latencyMs: Date.now() - started };
    if (res.status === 429) return { ...base, status: 'rateLimited', detail: 'models HTTP 429', latencyMs: Date.now() - started };
    if (!res.ok) return { ...base, status: 'down', detail: 'models HTTP ' + res.status, latencyMs: Date.now() - started };
    const text = await res.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch {}
    models = parseModels(payload).filter((m) => !NON_CHAT.test(m)).slice(0, 16);
    if (!models.length && Array.isArray(payload?.data)) models = parseModels(payload).slice(0, 16);
    if (!models.length) return { ...base, status: 'modelOnly', detail: 'models 200 but empty list', latencyMs: Date.now() - started };
  } catch (e) {
    return { ...base, status: 'down', detail: e.name === 'TimeoutError' ? 'models timeout' : String(e.message || e).slice(0, 120), latencyMs: Date.now() - started };
  }

  const chatModel = pickChatModel(models);
  if (!chatModel) return { ...base, status: 'modelOnly', detail: 'no chat model', models: models.slice(0, 6), latencyMs: Date.now() - started };
  try {
    const res = await fetch(c.chatUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': UA },
      body: JSON.stringify({ model: chatModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 4, stream: false }),
      redirect: 'manual',
      signal: AbortSignal.timeout(chatTimeoutMs),
    });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) return { ...base, status: 'needsKey', statusCode: res.status, detail: 'chat HTTP ' + res.status, models: models.slice(0, 6), latencyMs: Date.now() - started };
    if (res.status === 429) return { ...base, status: 'rateLimited', detail: 'chat HTTP 429', models: models.slice(0, 6), latencyMs: Date.now() - started };
    if (!res.ok) return { ...base, status: 'down', detail: 'chat HTTP ' + res.status, models: models.slice(0, 6), latencyMs: Date.now() - started };
    let payload = null;
    try { payload = JSON.parse(text); } catch {}
    const ok = Array.isArray(payload?.choices) || Array.isArray(payload?.data) || /^data:/m.test(text);
    if (!ok) return { ...base, status: 'down', detail: 'chat 200 but not OpenAI JSON', models: models.slice(0, 6), latencyMs: Date.now() - started };
    return { ...base, status: 'ok', chatModel, models: models.slice(0, 12), latencyMs: Date.now() - started, detail: 'anonymous chat 200' };
  } catch (e) {
    return { ...base, status: 'down', detail: e.name === 'TimeoutError' ? 'chat timeout' : String(e.message || e).slice(0, 120), models: models.slice(0, 6), latencyMs: Date.now() - started };
  }
}

function slugOf(c) {
  const u = new URL(c.baseUrl);
  const raw = (u.host + u.pathname).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  const h = createHash('sha1').update(c.baseUrl).digest('hex').slice(0, 4);
  return 'web-' + (raw || 'node') + '-' + h;
}

function weightFor(latencyMs) {
  if (latencyMs <= 1500) return 5;
  if (latencyMs <= 3000) return 4;
  if (latencyMs <= 6000) return 3;
  return 2;
}

/** 发现主流程。sources/search/includeCatalog 三者可组合；autoAdd 自动加入匿名可用节点；includeNeedsKey 把需 Key 端点以禁用状态收录，补 Key 后探活启用。 */
export async function discoverFreeNodes({ freeNodes, sources = null, query = '', maxProbe = 18, concurrency = 6, autoAdd = true, allowPrivate = false, includeCatalog = true, search = true, includeNeedsKey = true } = {}) {
  if (!freeNodes) throw new Error('freeNodes required');
  const started = Date.now();
  const limit = Math.min(60, Math.max(1, Number(maxProbe) || 18));
  const sourceRows = [];
  const candidates = [];
  const existing = new Set(freeNodes.list().map((n) => candidateKey({ baseUrl: n.baseUrl })));

  const push = (raw, src) => {
    const c = normalizeCandidate(raw, { allowPrivate });
    if (!c) return false;
    c.source = src;
    candidates.push(c);
    return true;
  };

  if (includeCatalog && !Array.isArray(sources)) {
    let n = 0;
    for (const item of DISCOVERY_CATALOG) if (push(item.baseUrl, item.source)) n++;
    sourceRows.push({ kind: 'catalog', url: 'builtin:catalog', ok: true, candidates: n });
  }

  const urls = Array.isArray(sources) && sources.length ? sources : (Array.isArray(sources) ? [] : DISCOVERY_SOURCES);
  // 清单与搜索并行抓取；单个来源超时/302 不影响其它来源。
  const listRows = await Promise.all(urls.map(async (url) => {
    try {
      const text = await fetchText(url, { timeoutMs: 15000, follow: true });
      const found = extractUrls(text);
      let n = 0;
      for (const raw of found) if (push(raw, 'source:' + url)) n++;
      return { kind: 'list', url, ok: true, candidates: n };
    } catch (e) {
      return { kind: 'list', url, ok: false, candidates: 0, error: String(e.message || e).slice(0, 160) };
    }
  }));
  sourceRows.push(...listRows);

  if (search && !Array.isArray(sources)) {
    const queries = (query ? [String(query)] : DISCOVERY_QUERIES).slice(0, 4);
    const searchRows = await Promise.all(queries.map(async (q) => {
      const searchUrl = 'https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&count=30&ensearch=1';
      try {
        const text = await fetchText(searchUrl, { timeoutMs: 12000, follow: true });
        const found = extractUrls(text);
        let n = 0;
        for (const raw of found) if (push(raw, 'search:bing')) n++;
        return { kind: 'search', url: searchUrl, ok: true, candidates: n };
      } catch (e) {
        return { kind: 'search', url: searchUrl, ok: false, candidates: 0, error: String(e.message || e).slice(0, 160) };
      }
    }));
    sourceRows.push(...searchRows);
  }

  // 按 host+path 去重，并优先保留内置目录/清单里排在前面的候选。
  const seen = new Set();
  const unique = [];
  for (const c of candidates) {
    const key = candidateKey(c);
    if (seen.has(key) || existing.has(key)) continue;
    seen.add(key);
    unique.push(c);
    if (unique.length >= MAX_CANDIDATES) break;
  }

  const toProbe = unique.slice(0, limit);
  const results = await mapLimit(toProbe, Math.min(10, Math.max(1, Number(concurrency) || 6)), (c) => probe(c, { allowPrivate }));
  const counts = { candidates: unique.length, probed: results.length, ok: 0, added: 0, exists: 0, needsKey: 0, needsKeyAdded: 0, rateLimited: 0, down: 0, blocked: 0, invalid: 0, modelOnly: 0 };
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  counts.ok = results.filter((r) => r.status === 'ok').length;

  const added = [];
  const existsNode = (baseUrl) => freeNodes.list().some((n) => candidateKey({ baseUrl: n.baseUrl }) === candidateKey({ baseUrl }));
  if (autoAdd) {
    for (const r of results) {
      if (r.status !== 'ok') continue;
      try {
        if (existsNode(r.baseUrl)) { counts.exists++; continue; }
        const id = slugOf(r);
        const node = freeNodes.add({
          id, name: (r.name || 'Web') + '（自动发现）', baseUrl: r.baseUrl,
          modelsUrl: r.baseUrl + '/models', models: r.models, keyless: true,
          protocol: 'openai', source: 'discovery:' + r.source, weight: weightFor(r.latencyMs),
          meta: { category: 'discovered', discoveredAt: Date.now(), discoveredFrom: r.source, latencyMs: r.latencyMs, chatModel: r.chatModel, note: '全网发现，匿名 chat 探活通过' },
        });
        freeNodes.markOk(node.id, { models: r.models, latencyMs: r.latencyMs, detail: 'discovery anonymous chat ok' });
        added.push({ id: node.id, baseUrl: node.baseUrl, models: r.models, weight: weightFor(r.latencyMs), latencyMs: r.latencyMs, source: r.source, needsKey: false, enabled: true });
      } catch (e) {
        r.addError = String(e.message || e).slice(0, 120);
      }
    }
    if (includeNeedsKey) {
      for (const r of results) {
        if (r.status !== 'needsKey') continue;
        try {
          if (existsNode(r.baseUrl)) { counts.exists++; continue; }
          const node = freeNodes.add({
            id: slugOf(r), name: (r.name || 'Web') + '（需 Key）', baseUrl: r.baseUrl,
            modelsUrl: r.baseUrl + '/models', models: r.models ?? [], keyless: false,
            protocol: 'openai', source: 'discovery:' + r.source, weight: 2,
            meta: {
              category: 'discovered-needs-key', needsKey: true, discoveredAt: Date.now(), discoveredFrom: r.source,
              latencyMs: r.latencyMs, statusCode: r.statusCode, note: '全网发现：需要 API Key，补 Key 后探活启用',
            },
          }, { enabled: false, status: 'needsKey', detail: r.detail || 'models HTTP 401/403' });
          counts.needsKeyAdded += 1;
          added.push({ id: node.id, baseUrl: node.baseUrl, models: node.models, weight: node.weight, latencyMs: r.latencyMs, source: r.source, needsKey: true, enabled: false });
        } catch (e) {
          r.addError = String(e.message || e).slice(0, 120);
        }
      }
    }
  }
  counts.added = added.length;

  const summary = {
    at: Date.now(), durationMs: Date.now() - started, counts, added,
    sources: sourceRows,
    candidates: results.map((r) => ({
      baseUrl: r.baseUrl, name: r.name, source: r.source, status: r.status, statusCode: r.statusCode ?? null, suggestedId: r.suggestedId ?? slugOf(r),
      latencyMs: r.latencyMs, models: (r.models ?? []).slice(0, 8), chatModel: r.chatModel ?? null, detail: r.detail ?? '',
    })),
  };
  freeNodes.store.setSetting('free_nodes_discovery_last', {
    at: summary.at, durationMs: summary.durationMs, counts,
    added: added.map((a) => a.id),
    sources: sourceRows.map((s) => ({ kind: s.kind, url: s.url, ok: s.ok, candidates: s.candidates, error: s.error })),
  });
  return summary;
}

export function discoveryDefaults() {
  return {
    sources: DISCOVERY_SOURCES,
    queries: DISCOVERY_QUERIES,
    catalog: DISCOVERY_CATALOG.length,
    maxProbe: 18,
    concurrency: 6,
    autoAdd: true,
    includeNeedsKey: true,
    search: true,
    includeCatalog: true,
    allowPrivate: false,
  };
}
