// OmniGate 服务入口：多协议入口 -> IR -> 路由 -> 上游 -> 协议回写
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, resolveApiKey, saveAliases, saveProviders, ROOT, deepMerge, DEFAULT_SETTINGS } from './config.mjs';
import {
  parseIngress, buildEgress, parseEgressResponse, encodeIngressResponse,
  parseStreamChunk, createStreamEncoder, inferRequirements,
} from './translate.mjs';
import { createSSEParser } from './sse.mjs';
import { Router } from './router.mjs';
import { Ledger } from './ledger.mjs';
import { Auth, httpError } from './auth.mjs';
import { Cache } from './cache.mjs';
import { RedisClient } from './redis.mjs';
import { Metrics } from './metrics.mjs';
import { probeProvider, diagnose, discoverModels } from './probe.mjs';
import { loadCatalog, mergeWithConfig, toProviderConfig, findProvider } from './catalog.mjs';
import { loadGuide, buildGuideView } from './guide.mjs';
import { buildFreePools, describeFreePools } from './freepool.mjs';
import { parseResetAt, quotaReason } from './quota.mjs';
import { analyzeRequest, rankSmart, describeDecision, contextLimit, isNonChat, supportsVisionModel, isCodingModel } from './smart.mjs';
import { buildClients, buildDiagnose, buildOnboarding, buildAdvice } from './onboarding.mjs';
import { Store } from './store.mjs';
import { KeyVault } from './keys.mjs';
import { Policy, STRATEGIES } from './policy.mjs';
import { Leaderboard } from './leaderboard.mjs';
import { FreeNodes, toProviderConfig as freeNodeToProvider, applyFreeNodeBody, applyFreeNodeHeaders } from './freenodes.mjs';
import { createAdminApi } from './adminapi.mjs';
import * as clientsync from './clientsync.mjs';

export const VERSION = '0.9.2';
import { getCompressionConfig, compressMessages } from './compression.mjs';
import { getGuardrails, inspectRequest, inspectResponse } from './guardrails.mjs';
import {
  estimateTokens, countTokensFor, buildModelCards, responsesToChat, chatToResponses, createResponsesStreamEncoder,
  completionToChat, chatToCompletion, ollamaTags, ollamaShow, ollamaChatToChat, chatToOllamaChat,
  ollamaGenerateToChat, chatToOllamaGenerate, ollamaEmbedToOpenAI, openAIToOllamaEmbed,
  mcpRespond, searchUpstream, rerankUpstream, usageReport, configuredEngines, MCP_PROTOCOL_VERSION,
} from './compat.mjs';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
  'access-control-allow-headers': 'authorization,content-type,x-api-key,anthropic-version,x-goog-api-key',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
};
const HTML_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  const cors = res._omnigateAdmin ? {} : CORS;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), ...SECURITY_HEADERS, ...cors });
  res.end(body);
}

// DNS 重绑定防护：只接受本机/显式白名单的 Host（原版的 R-01 就是缺这一步）
function hostAllowed(hostHeader, socketIp, extra = []) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(String(socketIp || ''));
  const host = raw.startsWith('[') ? raw.slice(0, raw.indexOf(']') + 1) : raw.split(':')[0];
  const bare = host.replace(/^\[|\]$/g, '');
  const allow = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0', ...extra.map((h) => String(h).toLowerCase())]);
  return allow.has(bare) || allow.has(host);
}

const BODY_LIMIT_BYTES = Math.max(1, Number(process.env.REQUEST_BODY_LIMIT_MB) || 25) * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT_BYTES) {
        const err = new Error('request body too large (limit ' + (BODY_LIMIT_BYTES / 1048576) + 'MB)');
        err.status = 413;
        err.code = 'request_too_large';
        try { req.destroy(); } catch {}
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function upstreamUrl(p, model, stream) {
  const b = p.baseUrl.replace(/\/+$/, '');
  if (p.protocol === 'anthropic') return b + '/messages';
  if (p.protocol === 'gemini') return `${b}/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
  if (p.chatPath) return b + (String(p.chatPath).startsWith('/') ? p.chatPath : '/' + p.chatPath);
  return b + '/chat/completions';
}

function upstreamHeaders(p, key, requestId) {
  const h = { 'content-type': 'application/json' };
  if (key && !p.keyless) {
    if (p.protocol === 'anthropic') {
      h['x-api-key'] = key;
      h['anthropic-version'] = p.anthropicVersion ?? '2023-06-01';
    } else if (p.protocol === 'gemini') {
      h['x-goog-api-key'] = key;
    } else {
      h.authorization = `Bearer ${key}`;
    }
  }
  return applyFreeNodeHeaders(p, { ...h, ...(p.headers ?? {}) }, requestId);
}

function costOf(provider, usage) {
  const pr = provider.pricing ?? { input: 0, output: 0 };
  return ((usage.input ?? 0) / 1e6) * (pr.input ?? 0) + ((usage.output ?? 0) / 1e6) * (pr.output ?? 0);
}

function mergeUsage(a, b) {
  return {
    input: Math.max(a.input ?? 0, b.input ?? 0),
    output: Math.max(a.output ?? 0, b.output ?? 0),
    cached: Math.max(a.cached ?? 0, b.cached ?? 0),
    reasoning: Math.max(a.reasoning ?? 0, b.reasoning ?? 0),
  };
}

// 行级 diff（LCS）：给「两条请求对比」用；行数已在上层截断，O(n*m) 可接受
function lineDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i++; }
    else { out.push({ type: 'add', text: b[j] }); j++; }
  }
  while (i < n) out.push({ type: 'del', text: a[i++] });
  while (j < m) out.push({ type: 'add', text: b[j++] });
  return out;
}
export function createApp(options = {}) {
  const cfg = options.config ?? loadConfig(options.configPath);
  const settings = deepMerge(DEFAULT_SETTINGS, cfg.settings ?? {});
  const providers = cfg.providers ?? {};
  const userAliases = cfg.aliases ?? {};
  // 免费池是合成别名：用户同名别名优先，且永远不会被写回配置文件
  let freePools = {};
  let catalog = null;
  try {
    catalog = loadCatalog();
    freePools = buildFreePools({ catalog, providers });
  } catch { freePools = {}; }
  const aliases = { ...freePools, ...userAliases };

  for (const [id, p] of Object.entries(providers)) {
    p.id ??= id;
    p.protocol ??= 'openai';
    p.models ??= [];
    p.capabilities ??= ['text'];
    p.priority ??= 100;
    p.pricing ??= null;
    p.timeoutMs ??= settings.router.timeoutMs;
  }

  const ledger = options.ledger ?? new Ledger(
    settings.ledger?.path && settings.ledger.path !== ':memory:'
      ? path.resolve(ROOT, settings.ledger.path)
      : ':memory:'
  );
  const auth = new Auth({ enabled: settings.auth?.enabled, ledger });
  const cache = new Cache(settings.cache ?? {});
  if (settings.cache?.redis?.enabled) {
    const rc = new RedisClient({
      host: settings.cache.redis.host ?? '127.0.0.1',
      port: settings.cache.redis.port ?? 6379,
      timeoutMs: settings.cache.redis.timeoutMs ?? 2000,
    });
    cache.attachRedis(rc, {
      prefix: settings.cache.redis.prefix ?? 'omnigate:',
      ttlSeconds: settings.cache.redis.ttlSeconds ?? null,
    });
  }
  const metrics = new Metrics();
  const router = new Router({ providers, aliases, settings });
  const store = new Store(ledger.db);
  const dataDir = path.resolve(ROOT, 'data');
  const vault = new KeyVault(store, { dataDir, providers });
  const policy = new Policy({ router, store, catalog, settings });
  const leaderboard = new Leaderboard(store);
  policy.setLeaderboard(leaderboard);
  const freeNodes = new FreeNodes(store, { intervalMin: settings.freeNodes?.probeIntervalMin ?? 15 });
  let freeProbeTimer = null;
  let freeProbeRunning = false;
  let freeProbeState = { running: false, lastAt: 0, lastResult: null, nextAt: 0, reason: null };
  let leaderboardTimer = null;
  let leaderboardBootTimer = null;
  let leaderboardInFlight = null;
  let leaderboardLastAttempt = 0;
  let leaderboardLastError = null;
  let leaderboardLastResult = null;
  let leaderboardNextCheck = 0;
  const handleAdminApi = createAdminApi({
    store, vault, policy, ledger, cache, router, settings, providers, aliases, leaderboard, freeNodes,
    syncFreeNodes: () => syncFreeNodes(),
    catalog: () => catalog, dataDir, sendJson, readBody,
    persistProviders: () => persistProvidersNow(), rebuild: () => { rebuildRuntimeConfig(); policy.setCatalog(catalog); policy.setSettings(settings); },
    freeProbeState: () => freeProbeState,
    rescheduleFreeProbes: () => scheduleFreeProbes(),
    refreshFreeNodes: (opts) => runFreeProbe({ reason: 'manual', force: true, ...opts }),
    refreshLeaderboard: (opts) => refreshLeaderboard(opts),
    leaderboardStatus: () => leaderboardStatus(),
    version: VERSION,
  });


  // ---------- 运行时可变配置：控制台可加/删 provider，无需重启 ----------
  const PROTOCOLS = ['openai', 'anthropic', 'gemini'];

  /** 把可用的免费节点并进 providers（只在 freeNodes.enabled=true 时生效） */
  function syncFreeProviders() {
    const on = store.getSetting('free_nodes_enabled', settings.freeNodes?.enabled === true) === true;
    if (!on) return [];
    const keep = new Set();
    for (const node of freeNodes.usable()) {
      keep.add(node.id);
      const conf = freeNodeToProvider(node);
      providers[node.id] = { ...(providers[node.id] ?? {}), ...conf, id: node.id, timeoutMs: settings.router.timeoutMs };
    }
    for (const [id, p] of Object.entries(providers)) if (p.freeNode && !keep.has(id)) delete providers[id];
    return [...keep];
  }

  /** 免费节点统一同步入口：并入 providers、重建运行时配置，并返回已启用节点 id。 */
  function syncFreeNodes() { syncFreeProviders(); rebuildRuntimeConfig(); return freeNodes.usable().map((n) => n.id); }

  // ---------- 免费节点周期探活 ----------
  const freeProbeEnabled = () => store.getSetting('free_nodes_enabled', settings.freeNodes?.enabled === true) === true;
  const freeProbeIntervalMs = () => Math.min(1440, Math.max(1, Number(store.getSetting('free_nodes_probe_interval_min', settings.freeNodes?.probeIntervalMin ?? 15)) || 15)) * 60_000;

  function scheduleFreeProbes() {
    if (freeProbeTimer) { clearInterval(freeProbeTimer); freeProbeTimer = null; }
    freeProbeState = { ...freeProbeState, nextAt: 0 };
    if (!freeProbeEnabled()) return false;
    const intervalMs = freeProbeIntervalMs();
    freeProbeTimer = setInterval(() => { runFreeProbe({ reason: 'timer' }).catch(() => {}); }, intervalMs);
    if (typeof freeProbeTimer.unref === 'function') freeProbeTimer.unref();
    freeProbeState = { ...freeProbeState, nextAt: Date.now() + intervalMs, reason: 'scheduled' };
    return true;
  }

  async function runFreeProbe({ reason = 'timer', force = false, sources = null } = {}) {
    if (freeProbeRunning) return { skipped: 'probe-in-flight', reason };
    if (!freeProbeEnabled() && reason !== 'startup') return { skipped: 'disabled', reason };
    freeProbeRunning = true;
    freeProbeState = { ...freeProbeState, running: true, reason };
    const started = Date.now();
    try {
      // 手动刷新/启动探活会全量检查；定时轮次只补测超过周期的节点
      const out = force
        ? await freeNodes.refresh({ sources: sources ?? undefined, probe: true })
        : await freeNodes.probeRound({ force: false });
      const merged = syncFreeProviders();
      rebuildRuntimeConfig();
      const result = {
        at: Date.now(), durationMs: Date.now() - started, reason,
        total: out.total ?? freeNodes.summary().total, ok: out.ok ?? 0,
        down: out.down ?? 0, empty: out.empty ?? 0, merged: merged.length,
      };
      freeProbeState = {
        running: false, lastAt: result.at, lastResult: result, reason,
        nextAt: freeProbeEnabled() ? result.at + freeProbeIntervalMs() : 0,
      };
      store.setSetting('free_nodes_last_probe', { at: result.at, total: result.total, ok: result.ok, down: result.down, empty: result.empty, merged: result.merged, durationMs: result.durationMs, reason });
      if (reason !== 'startup') console.log('[omnigate] 免费节点' + (reason === 'timer' ? '周期' : '手动') + '探活: ' + result.ok + '/' + result.total + ' 可用，已并入 ' + result.merged + ' 个');
      return { ...result, nodes: out.nodes ?? [], errors: out.errors ?? [] };
    } catch (e) {
      freeProbeState = { ...freeProbeState, running: false, lastAt: Date.now(), lastResult: { error: String(e.message || e).slice(0, 200) }, reason, nextAt: Date.now() + freeProbeIntervalMs() };
      throw e;
    } finally {
      freeProbeRunning = false;
    }
  }
  // ---------- 评测排行自动刷新：启动抓一次，之后每小时检查 TTL ----------
  const leaderboardAutoEnabled = () => store.getSetting('leaderboard_auto_refresh', settings.leaderboard?.autoRefresh !== false) !== false;
  const leaderboardTtlHours = () => Math.min(720, Math.max(1, Number(store.getSetting('leaderboard_ttl_hours', settings.leaderboard?.ttlHours ?? 24)) || 24));

  function leaderboardStatus() {
    return {
      enabled: leaderboardAutoEnabled(), ttlHours: leaderboardTtlHours(),
      lastAttempt: leaderboardLastAttempt, lastError: leaderboardLastError,
      lastResult: leaderboardLastResult, refreshing: !!leaderboardInFlight,
      nextCheck: leaderboardNextCheck,
    };
  }

  function refreshLeaderboard({ reason = 'manual', url = undefined, items = undefined } = {}) {
    if (leaderboardInFlight) return leaderboardInFlight;
    leaderboardLastAttempt = Date.now();
    const task = (async () => {
      const started = Date.now();
      const timeoutMs = Math.min(60000, Math.max(5000, Number(store.getSetting('leaderboard_timeout_ms', settings.leaderboard?.timeoutMs ?? 20000)) || 20000));
      try {
        const out = await leaderboard.refresh({ url, items, timeoutMs });
        leaderboardLastError = null;
        leaderboardLastResult = { ...out, reason, at: Date.now(), durationMs: Date.now() - started };
        if (reason !== 'timer') console.log('[omnigate] 评测排行: ' + (out.count ?? 0) + ' 条（' + reason + '）');
        return out;
      } catch (e) {
        leaderboardLastError = String(e?.message || e).slice(0, 300);
        leaderboardLastResult = { reason, at: Date.now(), durationMs: Date.now() - started, error: leaderboardLastError };
        if (reason !== 'timer') console.error('[omnigate] 评测排行刷新失败: ' + leaderboardLastError);
        throw e;
      } finally {
        leaderboardInFlight = null;
        leaderboardNextCheck = Date.now() + 60 * 60 * 1000;
      }
    })();
    leaderboardInFlight = task;
    return task;
  }

  async function ensureLeaderboardFresh({ reason = 'timer', force = false } = {}) {
    if (!force && !leaderboardAutoEnabled()) return { skipped: 'disabled' };
    const s = leaderboard.summary();
    const ttlMs = leaderboardTtlHours() * 60 * 60 * 1000;
    const fresh = s.cached > 0 && Number(s.updatedAt) > 0 && Date.now() - Number(s.updatedAt) < ttlMs;
    if (!force && fresh) return { skipped: 'fresh', cached: s.cached };
    return refreshLeaderboard({ reason });
  }

  function scheduleLeaderboard() {
    if (leaderboardTimer) { clearInterval(leaderboardTimer); leaderboardTimer = null; }
    if (leaderboardBootTimer) { clearTimeout(leaderboardBootTimer); leaderboardBootTimer = null; }
    leaderboardNextCheck = 0;
    if (!leaderboardAutoEnabled()) return false;
    leaderboardNextCheck = Date.now() + 60 * 60 * 1000;
    leaderboardTimer = setInterval(() => { ensureLeaderboardFresh({ reason: 'timer' }).catch(() => {}); }, 60 * 60 * 1000);
    if (typeof leaderboardTimer.unref === 'function') leaderboardTimer.unref();
    leaderboardBootTimer = setTimeout(() => { ensureLeaderboardFresh({ reason: 'startup' }).catch(() => {}); }, 500);
    if (typeof leaderboardBootTimer.unref === 'function') leaderboardBootTimer.unref();
    return true;
  }

  /** 重新合成免费池与别名表（原地修改 aliases，保持 router.aliases 引用不变） */
  function rebuildRuntimeConfig() {
    try {
      syncFreeProviders();
      catalog = loadCatalog();
      freePools = buildFreePools({ catalog, providers });
    } catch { freePools = {}; }
    const userOnly = {};
    for (const name of userAliasNames) {
      const def = aliases[name];
      if (def && !def.synthesized) userOnly[name] = def;
    }
    for (const k of Object.keys(aliases)) delete aliases[k];
    Object.assign(aliases, freePools, userOnly);
    return aliases;
  }

  function persistProvidersNow() {
    if (settings.admin?.persistProviders === false) return false;
    const base = path.basename(cfg.configPath || '');
    if (!cfg.configPath || /\.example\.json$/.test(base)) return false;
    const clean = Object.fromEntries(Object.entries(providers).filter(([, p]) => !p.freeNode));
    return saveProviders(cfg.configPath, clean);
  }

  /** 对外可见的 provider 视图：绝不返回明文 Key */
  function publicProvider(id, p) {
    const c = findProvider(catalog, p.catalogId || id);
    return {
      id, protocol: p.protocol, baseUrl: p.baseUrl, models: p.models,
      capabilities: p.capabilities, priority: p.priority, pricing: p.pricing ?? null,
      catalogId: p.catalogId || '', name: c?.name || id, category: c?.category || 'custom',
      hasKey: !!resolveApiKey(p), open: router.isOpen(id),
      cooldown: router.cooldownsView().filter((x) => x.provider === id),
    };
  }

  const providerList = () => Object.entries(providers).map(([id, p]) => publicProvider(id, p));

  function poolOf() {
    const out = {};
    for (const [name, def] of Object.entries(freePools)) {
      for (const c of def.candidates ?? []) (out[c.provider] ??= new Set()).add(name);
    }
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
  }

  function poolSizes() {
    return Object.fromEntries(Object.entries(freePools).map(([k, v]) => [k, v.candidates?.length ?? 0]));
  }

  /** 客户端接入用的实时地址：以实际监听端口为准（测试里 port=0） */
  function liveBaseUrl() {
    const host = settings.host === '0.0.0.0' ? '127.0.0.1' : (settings.host || '127.0.0.1');
    let port = settings.port;
    try { port = server.address()?.port || port; } catch {}
    return 'http://' + host + ':' + port;
  }

  /** 体检 / 上手 / 建议共用的事实快照：只读本地状态，不打网络 */
  function runtimeFacts() {
    const provs = providerList();
    const today = ledger.stats(startOfToday());
    const pools = describeFreePools(freePools, providers, catalog);
    let routeSample = null;
    const sampleModels = [...new Set(['free/auto', ...Object.keys(aliases).slice(0, 5), ...Object.values(providers).flatMap((p) => (p.models || []).slice(0, 3))])];
    for (const sample of sampleModels) {
      try {
        const ir = parseIngress('openai', { model: sample, messages: [{ role: 'user', content: 'ping' }], max_tokens: 64 });
        const d = rankSmart({ router, model: sample, ir }).decision;
        if (d && d.chosen) { routeSample = { ...d, probeModel: sample }; break; }
        routeSample = routeSample || { ...d, probeModel: sample };
      } catch (e) {
        routeSample = routeSample || { error: e.message, probeModel: sample };
      }
    }
    return {
      providers: provs,
      pools,
      providerList: provs,
      keyCount: ledger.listKeys().length,
      requestCount: today.n || 0,
      modelCount: new Set(provs.flatMap((p) => p.models || [])).size,
      authEnabled: !!settings.auth?.enabled,
      adminTokenSet: !!settings.admin?.token,
      loopback: settings.host === '127.0.0.1' || settings.host === 'localhost',
      ledgerOk: true,
      cacheEnabled: !!cache.enabled,
      catalogOk: !!catalog && !catalog.error,
      routeSample,
      stats: { n: today.n || 0, errors: today.errors || 0, cost: today.cost || 0 },
      cooldowns: router.cooldownsView(),
    };
  }

  function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** 把客户端/意图等扩展列补写到刚插入的请求行（失败静默，不影响主链路） */
  function annotateRequest(requestId, extra) {
    try {
      const cols = Object.keys(extra).filter((k) => extra[k] !== undefined);
      if (!cols.length) return;
      const sql = 'UPDATE requests SET ' + cols.map((k) => k + ' = ?').join(', ') + ' WHERE request_id = ?';
      store.db.prepare(sql).run(...cols.map((k) => extra[k]), requestId);
    } catch {}
  }

  function localView() {
    const host = settings.host === '0.0.0.0' ? '127.0.0.1' : settings.host;
    const port = settings.port;
    return {
      baseUrl: 'http://' + host + ':' + port,
      openai: 'http://' + host + ':' + port + '/v1',
      anthropic: 'http://' + host + ':' + port,
      gemini: 'http://' + host + ':' + port + '/v1beta',
      authEnabled: !!settings.auth?.enabled,
      host: settings.host, port,
      console: 'http://' + host + ':' + port + '/',
    };
  }

  // ---- 一键同步用的两个小助手（就近定义，避免动主流程）----
  async function syncModelList() {
    const stamp = Math.floor(Date.now() / 1000);
    const cards = [];
    for (const am of policy.autoModelList()) cards.push({ ...am, created: stamp });
    for (const c of buildModelCards({ providers, aliases, catalog, created: stamp })) cards.push(c);
    const groups = store.getSetting('model_groups', {});
    const custom = store.getSetting('custom_models', {});
    for (const [gid, def] of Object.entries(groups ?? {})) {
      if (cards.some((c) => c.id === gid)) continue;
      const list = Array.isArray(def) ? def : (def?.candidates ?? []);
      cards.push({ id: gid, object: 'model', created: stamp, owned_by: 'omnigate', meta: { group: true, candidates: list.length } });
    }
    for (const [cid, def] of Object.entries(custom ?? {})) {
      if (cards.some((c) => c.id === cid)) continue;
      cards.push({ id: cid, object: 'model', created: stamp, owned_by: def?.provider ?? 'custom', meta: { custom: true, context_length: def?.contextLength ?? null } });
    }
    for (const c of cards) {
      if (c.meta && (c.meta.alias === true || c.meta.group === true)) continue;
      c.meta = c.meta || {};
      c.meta.context_length = c.meta.context_length ?? contextLimit(c.id);
    }
    return cards;
  }
  // 同步用的访问 Key：优先复用已签发的那把（data/client-keys.json 里各客户端共用的第一把），没有就返回空
  function resolveSyncKey() {
    try {
      const f = path.resolve(ROOT, 'data', 'client-keys.json');
      const store = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const v of Object.values(store)) if (v && v.key) return v.key;
    } catch {}
    return '';
  }

  const uiDir = path.join(ROOT, 'ui');

  async function handleProxy(req, res, ingress, body, modelHint) {
    const started = Date.now();
    const requestId = 'req_' + Math.random().toString(36).slice(2, 12);
    // 客户端会随时断开（尤其是流式），这里兜住响应流上的异步 error，避免进程级 unhandled
    res.on('error', () => {});

    let keyCtx;
    try {
      keyCtx = auth.authenticate(req);
    } catch (e) {
      if (req._urlToken) keyCtx = { keyId: null, record: null };
      else {
        metrics.inc('omnigate_requests_total', { status: 'auth_error' });
        if (e.retryAfter) res.setHeader('retry-after', String(e.retryAfter));
        return sendJson(res, e.status ?? 401, { error: { message: e.message, code: e.code } });
      }
    }

    // 上下文压缩：仅 openai 入口、且管理面显式开启时生效
    if (ingress === 'openai' && Array.isArray(body?.messages)) {
      try {
        const ccfg = getCompressionConfig(store);
        if (ccfg.enabled) {
          const out = compressMessages(body.messages, ccfg);
          if (out.stats.compressed) {
            body = { ...body, messages: out.messages };
            try { res.setHeader('x-omnigate-compressed', String(out.stats.saved)); } catch {}
          }
        }
      } catch {}
    }
    let ir;
    try {
      ir = parseIngress(ingress, body);
    } catch (e) {
      return sendJson(res, 400, { error: { message: 'bad request: ' + e.message } });
    }
    if (modelHint) ir.model = modelHint;
    const requestedModel = ir.model;
    if (!requestedModel) return sendJson(res, 400, { error: { message: 'model is required' } });

    try {
      auth.checkModel(keyCtx.keyId, keyCtx.record, requestedModel);
    } catch (e) {
      return sendJson(res, e.status ?? 403, { error: { message: e.message, code: e.code } });
    }

    // 内容守卫：模型黑名单 / 规则拦截 / 长度上限 / PII 脱敏（默认关闭）
    const guardCfg = getGuardrails(store);
    if (guardCfg.enabled) {
      const guardIn = inspectRequest(ir, guardCfg);
      if (guardIn.blocked) {
        metrics.inc('omnigate_requests_total', { status: 'guardrail_blocked' });
        return sendJson(res, guardIn.status ?? 403, { error: { message: guardIn.message, code: guardIn.code } });
      }
      if (guardIn.redactions) {
        try { res.setHeader('x-omnigate-redactions', String(guardIn.redactions)); } catch {}
      }
    }

    // 未知模型兜底：WorkBuddy 等客户端可能把展示名（如「自己的」）当模型 ID 发来，
    // 默认回落到 auto 自动选路并在响应头标明；把 unknown_model 设为 reject 可恢复严格 404。
    let effectiveModel = requestedModel;
    if (!policy.isAutoModel(requestedModel) && router.cands(requestedModel).length === 0) {
      // 已知模型属于某个免费节点、但该节点当前不可用：明确失败，不要静默换成别的模型。
      // 否则客户端以为在用 OpenCode/Kilo，实际被 auto 回落到了另一家。
      const downFree = freeNodes.list().find((n) => n.enabled && n.keyless && (n.models ?? []).includes(requestedModel) && n.status !== 'ok');
      if (downFree) {
        metrics.inc('omnigate_requests_total', { status: 'free_node_unavailable' });
        try {
          res.setHeader('x-omnigate-free-node', downFree.id);
          res.setHeader('x-omnigate-free-node-status', String(downFree.status || 'unknown'));
          res.setHeader('access-control-expose-headers', 'x-omnigate-free-node,x-omnigate-free-node-status');
        } catch {}
        return sendJson(res, 503, { error: { message: 'free node ' + downFree.id + ' is ' + (downFree.status || 'unknown') + (downFree.detail ? ': ' + downFree.detail : ''), code: 'FREE_NODE_UNAVAILABLE', provider: downFree.id, status: downFree.status || 'unknown' } });
      }
      if (unknownModelPolicy() === 'reject') {
        metrics.inc('omnigate_requests_total', { status: 'model_not_found' });
        return sendJson(res, 404, { error: { message: 'no provider serves model: ' + requestedModel, code: 'MODEL_NOT_FOUND' } });
      }
      effectiveModel = 'auto';
      markAutoFallback(res, requestedModel);
    }

    const strategyOverride = String(req.headers['x-omnigate-strategy'] ?? '').trim();
    const sessionKey = String(req.headers['x-omnigate-session'] ?? req.headers['x-session-id'] ?? '').trim() || null;
    const clientTag = (String(req.headers['x-omnigate-client'] ?? '').trim() || String(keyCtx.keyId ?? '') || null);
    const activeProfileId = store.activeProfile();
    const profileOverride = String(req.headers['x-omnigate-profile'] ?? '').trim();
    const policyStrategies = new Set(STRATEGIES.map((s) => s.id));
    const usePolicyPlan = !!profileOverride || activeProfileId !== 'balanced' || policy.isAutoModel(effectiveModel)
      || (!!strategyOverride && strategyOverride !== 'quota');
    let candidates;
    let decision = null;
    let planMeta = null;
    const requirements = inferRequirements(ir);
    if (!usePolicyPlan && smartEnabled) {
      try {
        if (strategyOverride === 'quota' || (!strategyOverride && router.settings?.defaultStrategy === 'quota')) {
          router.setUsage(ledger.usageByProvider(Date.now() - 3600000));
        }
        const plan = rankSmart({ router, model: effectiveModel, ir, strategy: strategyOverride || undefined });
        candidates = plan.candidates;
        decision = plan.decision;
      } catch (e) {
        return sendJson(res, 404, { error: { message: e.message, code: e.code } });
      }
    } else {
      try {
        const plan = policy.plan({ model: effectiveModel, requirements, profileId: profileOverride || undefined, sessionKey, strategy: strategyOverride || undefined });
        candidates = plan.candidates;
        planMeta = plan.meta;
      } catch (e) {
        const status = e.code === 'NO_CANDIDATE' ? 422 : 404;
        return sendJson(res, status, { error: { message: e.message, code: e.code, detail: e.detail } });
      }
    }
    if (!candidates || !candidates.length) {
      return sendJson(res, 404, { error: { message: 'no candidates for model: ' + requestedModel, code: 'NO_CANDIDATES' } });
    }
    if (planMeta) {
      try {
        res.setHeader('x-omnigate-profile', String(planMeta.profile ?? ''));
        res.setHeader('x-omnigate-strategy', String(planMeta.strategy ?? ''));
        res.setHeader('x-omnigate-candidates', String(planMeta.total ?? candidates.length));
        res.setHeader('access-control-expose-headers', 'x-omnigate-profile,x-omnigate-strategy,x-omnigate-candidates,x-omnigate-provider,x-omnigate-upstream-model,x-omnigate-request-id');
      } catch {}
    }
    if (decision) {
      try {
        res.setHeader('x-omnigate-decision', describeDecision(decision));
        res.setHeader('x-omnigate-intent', decision.intent);
        res.setHeader('x-omnigate-tier', decision.complexity);
        res.setHeader('x-omnigate-tokens-est', String(decision.tokens));
        res.setHeader('access-control-expose-headers', 'x-omnigate-decision,x-omnigate-intent,x-omnigate-tier,x-omnigate-provider,x-omnigate-upstream-model,x-omnigate-request-id');
      } catch {}
    }

    const cacheKey = !ir.stream && cache.enabled
      ? Cache.key({ ingress, model: requestedModel, system: ir.system, messages: ir.messages, tools: ir.tools, toolChoice: ir.toolChoice, maxTokens: ir.maxTokens, temperature: ir.temperature, topP: ir.topP, stop: ir.stop })
      : null;
    const semanticEligible = !!cacheKey && cache.semantic.enabled && (ir.temperature == null || Number(ir.temperature) <= 0.3);
    const fp = semanticEligible ? Cache.fingerprint({ model: requestedModel, system: ir.system, messages: ir.messages, maxTokens: ir.maxTokens, temperature: ir.temperature, topP: ir.topP, tools: ir.tools }) : null;
    if (cacheKey) {
      const exact = cache.redis ? await cache.getAsync(cacheKey) : cache.get(cacheKey);
      const near = exact ? null : cache.getSimilar(fp);
      const hit = exact || (near && near.value);
      if (hit) {
        metrics.inc('omnigate_cache_hits_total');
        if (near) metrics.inc('omnigate_cache_semantic_hits_total');
        metrics.inc('omnigate_requests_total', { status: 'cache_hit' });
        res.setHeader('x-omnigate-cache', near ? 'semantic' : 'exact');
        ledger.insertRequest({
          requestId, keyId: keyCtx.keyId, model: requestedModel, provider: hit.provider, upstreamModel: hit.upstreamModel,
          protocolIn: ingress, protocolOut: hit.providerProtocol, stream: false, status: 'cache_hit', httpStatus: 200,
          latencyMs: Date.now() - started, inputTokens: hit.response.usage?.input ?? 0, outputTokens: hit.response.usage?.output ?? 0,
          costUsd: 0, requestJson: null,
          routeJson: decision ? JSON.stringify(decision) : null, strategy: decision?.strategy ?? null,
        });
        return sendJson(res, 200, encodeIngressResponse(ingress, hit.response, { model: requestedModel }));
      }
      metrics.inc('omnigate_cache_misses_total');
    }

    const attempts = [];
    const requestJson = settings.log?.requestBodies ? JSON.stringify(body).slice(0, 8000) : null;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const p = c.provider;
      const picked = vault.pick(c.providerId);
      const key = picked?.key || resolveApiKey(p);
      const pickedKeyId = picked?.id ?? null;
      const attemptStart = Date.now();
      try {
        if (!key && !p.keyless) throw new Error(`missing api key for provider "${c.providerId}"`);

        const upstreamBody = applyFreeNodeBody(p, buildEgress(p.protocol, ir, { model: c.upstreamModel, stream: ir.stream }));
        const url = upstreamUrl(p, c.upstreamModel, ir.stream);
        const resp = await fetch(url, {
          method: 'POST',
          headers: upstreamHeaders(p, key, requestId),
          body: JSON.stringify(upstreamBody),
          signal: AbortSignal.timeout(p.timeoutMs ?? 120000),
        });

        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw Object.assign(new Error(`upstream ${resp.status}: ${text.slice(0, 500)}`), { httpStatus: resp.status, body: text });
        }

        const latency = Date.now() - attemptStart;
        router.report(c.providerId, true, latency, { model: c.upstreamModel });
        metrics.observeLatency(c.providerId, latency);
        if (pickedKeyId) vault.report(pickedKeyId, true, {});
        store.insertAttempt({ requestId, provider: c.providerId, upstreamModel: c.upstreamModel, keyId: pickedKeyId, status: 'ok', httpStatus: resp.status, latencyMs: latency });
        if (sessionKey) policy.stickySet(sessionKey, c.providerId, c.upstreamModel);

        if (ir.stream) {
          await pipeStream(res, resp, {
            ingress, provider: p, requestedModel, upstreamModel: c.upstreamModel,
            requestId, keyCtx, started, attempts, requestJson, latency, decision,
          });
        } else {
          const json = await resp.json();
          const irResp = parseEgressResponse(p.protocol, json);
          if (guardCfg.enabled) {
            const guardOut = inspectResponse(irResp, guardCfg);
            if (guardOut.blocked) {
              metrics.inc('omnigate_requests_total', { status: 'guardrail_output_blocked' });
              return sendJson(res, guardOut.status ?? 403, { error: { message: guardOut.message, code: guardOut.code } });
            }
            if (guardOut.redactions) {
              try { res.setHeader('x-omnigate-redactions', String(guardOut.redactions)); } catch {}
            }
          }
          const clientResp = encodeIngressResponse(ingress, irResp, { model: requestedModel });
          const cost = costOf(p, irResp.usage);
          const totalMs = Date.now() - started;

          if (cacheKey) {
            const payload = { response: irResp, provider: c.providerId, providerProtocol: p.protocol, upstreamModel: c.upstreamModel };
            if (cache.redis) cache.setAsync(cacheKey, payload, fp).catch(() => {});
            else cache.set(cacheKey, payload, fp);
          }

          ledger.insertRequest({
            requestId, keyId: keyCtx.keyId, model: requestedModel, provider: c.providerId, upstreamModel: c.upstreamModel,
            protocolIn: ingress, protocolOut: p.protocol, stream: false, status: 'ok', httpStatus: 200, latencyMs: totalMs,
            inputTokens: irResp.usage.input, outputTokens: irResp.usage.output, cachedTokens: irResp.usage.cached ?? 0,
            costUsd: cost, requestJson,
            routeJson: decision ? JSON.stringify(decision) : null, strategy: decision?.strategy ?? null,
          });
          ledger.addSpend(keyCtx.keyId, cost);
          annotateRequest(requestId, { client: clientTag, intent: decision?.intent ?? null, task_type: decision?.taskType ?? null, strategy_hint: planMeta?.strategy ?? null });
          metrics.inc('omnigate_requests_total', { status: 'ok', provider: c.providerId });
          metrics.inc('omnigate_tokens_total', { direction: 'input' }, irResp.usage.input);
          metrics.inc('omnigate_tokens_total', { direction: 'output' }, irResp.usage.output);
          metrics.inc('omnigate_cost_usd_total', { provider: c.providerId }, cost);

          res.setHeader('x-omnigate-provider', c.providerId);
          res.setHeader('x-omnigate-upstream-model', c.upstreamModel ?? '');
          res.setHeader('x-omnigate-request-id', requestId);
          sendJson(res, 200, clientResp);
        }
        return;
      } catch (e) {
        const until = parseResetAt(e);
        const cooldownMs = until ? Math.max(0, until - Date.now()) : (e.httpStatus === 429 ? 60000 : 0);
        router.report(c.providerId, false, undefined, { model: c.upstreamModel, until, reason: quotaReason(e.httpStatus, e.message) });
        if (pickedKeyId) vault.report(pickedKeyId, false, { error: e.message, httpStatus: e.httpStatus, cooldownMs });
        store.insertAttempt({ requestId, provider: c.providerId, upstreamModel: c.upstreamModel, keyId: pickedKeyId, status: 'error', httpStatus: e.httpStatus ?? null, latencyMs: Date.now() - attemptStart, error: String(e.message).slice(0, 500), cooldownUntil: until ?? null });
        attempts.push({ provider: c.providerId, model: c.upstreamModel, error: e.message, httpStatus: e.httpStatus, cooldownSeconds: until ? Math.ceil((until - Date.now()) / 1000) : 0 });
        metrics.inc('omnigate_requests_total', { status: 'upstream_error', provider: c.providerId });
        if (res.headersSent) {
          try {
            if (!res.writableEnded && !res.destroyed) {
              res.write(`data: ${JSON.stringify({ error: { message: e.message } })}\n\n`);
              res.end();
            }
          } catch {}
          return;
        }
      }
    }

    const latencyMs = Date.now() - started;
    ledger.insertRequest({
      requestId, keyId: keyCtx.keyId, model: requestedModel, provider: null, upstreamModel: null,
      protocolIn: ingress, protocolOut: null, stream: !!ir.stream, status: 'error', httpStatus: 502,
      latencyMs, error: attempts.map((a) => a.provider + ': ' + a.error).join(' | ').slice(0, 1000), requestJson,
      routeJson: decision ? JSON.stringify(decision) : null, strategy: decision?.strategy ?? null,
    });
    annotateRequest(requestId, { client: clientTag, intent: decision?.intent ?? null, task_type: decision?.taskType ?? null, strategy_hint: planMeta?.strategy ?? null });
    sendJson(res, 502, { error: { message: 'all upstream attempts failed', attempts, code: 'UPSTREAM_FAILED' } });
  }

  const userAliasNames = new Set(Object.keys(userAliases));
  const persistAliases = () => {
    if (settings.admin?.persistAliases === false) return false;
    const userOnly = {};
    for (const name of userAliasNames) if (router.aliases[name]) userOnly[name] = router.aliases[name];
    return saveAliases(cfg.configPath, userOnly);
  };

  /**
   * /v1/embeddings 透传：只走 protocol=openai 的候选（OpenAI 兼容 embeddings 是事实标准）。
   * 不进入 IR —— 向量响应没有多协议差异，做翻译只会增加失真风险。
   */
  async function handleEmbeddings(req, res, body) {
    const started = Date.now();
    res.on('error', () => {});
    const requestId = 'req_' + Math.random().toString(36).slice(2, 12);
    let keyCtx;
    try {
      keyCtx = auth.authenticate(req);
    } catch (e) {
      if (e.retryAfter) res.setHeader('retry-after', String(e.retryAfter));
      return sendJson(res, e.status ?? 401, { error: { message: e.message, code: e.code } });
    }

    const requestedModel = body?.model;
    if (!requestedModel) return sendJson(res, 400, { error: { message: 'model is required' } });
    try {
      auth.checkModel(keyCtx.keyId, keyCtx.record, requestedModel);
    } catch (e) {
      return sendJson(res, e.status ?? 403, { error: { message: e.message, code: e.code } });
    }

    let candidates;
    try {
      candidates = router.plan(requestedModel, {}).filter((c) => c.provider.protocol === 'openai');
    } catch (e) {
      return sendJson(res, 404, { error: { message: e.message, code: e.code } });
    }
    if (!candidates.length) {
      return sendJson(res, 400, { error: { message: 'no openai-compatible provider for embeddings', code: 'NO_CAPABLE_PROVIDER' } });
    }

    const attempts = [];
    const requestJson = settings.log?.requestBodies ? JSON.stringify(body).slice(0, 8000) : null;

    for (const c of candidates) {
      const p = c.provider;
      const key = resolveApiKey(p);
      try {
        if (!key) throw new Error(`missing api key for provider "${c.providerId}"`);
        const url = p.baseUrl.replace(/\/$/, '') + '/embeddings';
        const resp = await fetch(url, {
          method: 'POST',
          headers: upstreamHeaders(p, key, requestId),
          body: JSON.stringify({ ...body, model: c.upstreamModel }),
          signal: AbortSignal.timeout(p.timeoutMs ?? 120000),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw Object.assign(new Error(`upstream ${resp.status}: ${text.slice(0, 500)}`), { httpStatus: resp.status });
        }
        const json = await resp.json();
        const usage = json.usage ?? {};
        const cost = ((usage.prompt_tokens ?? 0) / 1e6) * (p.pricing?.input ?? 0);
        ledger.insertRequest({
          requestId, keyId: keyCtx.keyId, model: requestedModel, provider: c.providerId, upstreamModel: c.upstreamModel,
          protocolIn: 'openai', protocolOut: p.protocol, stream: false, status: 'ok', httpStatus: 200,
          latencyMs: Date.now() - started, inputTokens: usage.prompt_tokens ?? 0, outputTokens: 0,
          costUsd: cost, requestJson,
          routeJson: null, strategy: null,
        });
        ledger.addSpend(keyCtx.keyId, cost);
        metrics.inc('omnigate_requests_total', { status: 'ok', provider: c.providerId });
        metrics.inc('omnigate_tokens_total', { direction: 'input' }, usage.prompt_tokens ?? 0);
        metrics.inc('omnigate_cost_usd_total', { provider: c.providerId }, cost);
        res.setHeader('x-omnigate-provider', c.providerId);
        res.setHeader('x-omnigate-request-id', requestId);
        return sendJson(res, 200, json);
      } catch (e) {
        attempts.push({ provider: c.providerId, error: e.message, httpStatus: e.httpStatus });
        metrics.inc('omnigate_requests_total', { status: 'upstream_error', provider: c.providerId });
      }
    }

    ledger.insertRequest({
      requestId, keyId: keyCtx.keyId, model: requestedModel, provider: null, upstreamModel: null,
      protocolIn: 'openai', protocolOut: null, stream: false, status: 'error', httpStatus: 502,
      latencyMs: Date.now() - started, error: attempts.map((a) => a.provider + ': ' + a.error).join(' | ').slice(0, 1000), requestJson,
    });
    return sendJson(res, 502, { error: { message: 'all upstream attempts failed', attempts, code: 'UPSTREAM_FAILED' } });
  }

  /** Ollama 原生 embedding 入口：/api/embeddings（单条）与 /api/embed（批量） */
  async function handleOllamaEmbed(req, res, body, single) {
    const started = Date.now();
    res.on('error', () => {});
    const requestId = 'req_' + Math.random().toString(36).slice(2, 12);
    let keyCtx;
    try { keyCtx = auth.authenticate(req); } catch (e) { return sendJson(res, e.status ?? 401, { error: { message: e.message, code: e.code } }); }
    const model = body?.model;
    if (!model) return sendJson(res, 400, { error: { message: 'model is required' } });
    try { auth.checkModel(keyCtx.keyId, keyCtx.record, model); } catch (e) { return sendJson(res, e.status ?? 403, { error: { message: e.message, code: e.code } }); }
    let candidates;
    try { candidates = router.plan(model, {}).filter((c) => c.provider.protocol === 'openai'); } catch (e) { return sendJson(res, 404, { error: { message: e.message, code: e.code } }); }
    if (!candidates.length) return sendJson(res, 400, { error: { message: 'no openai-compatible provider for embeddings', code: 'NO_CAPABLE_PROVIDER' } });
    const input = body.input ?? body.prompt ?? '';
    const attempts = [];
    for (const c of candidates) {
      const p = c.provider;
      const picked = vault.pick(c.providerId);
      const key = picked?.key || resolveApiKey(p);
      if (!key && !p.keyless) { attempts.push({ provider: c.providerId, error: 'missing key' }); continue; }
      try {
        const url = p.baseUrl.replace(/\/+$/, '') + '/embeddings';
        const resp = await fetch(url, {
          method: 'POST',
          headers: upstreamHeaders(p, key, requestId),
          body: JSON.stringify({ model: c.upstreamModel, input }),
          signal: AbortSignal.timeout(p.timeoutMs ?? 120000),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw Object.assign(new Error('upstream ' + resp.status + ': ' + text.slice(0, 300)), { httpStatus: resp.status });
        }
        const json = await resp.json();
        const usage = json.usage ?? {};
        const cost = ((usage.prompt_tokens ?? 0) / 1e6) * (p.pricing?.input ?? 0);
        ledger.insertRequest({
          requestId, keyId: keyCtx.keyId, model, provider: c.providerId, upstreamModel: c.upstreamModel,
          protocolIn: 'ollama', protocolOut: p.protocol, stream: false, status: 'ok', httpStatus: 200,
          latencyMs: Date.now() - started, inputTokens: usage.prompt_tokens ?? 0, outputTokens: 0, costUsd: cost,
        });
        ledger.addSpend(keyCtx.keyId, cost);
        res.setHeader('x-omnigate-provider', c.providerId);
        res.setHeader('x-omnigate-request-id', requestId);
        return sendJson(res, 200, openAIToOllamaEmbed(json, { single: !!single }));
      } catch (e) {
        attempts.push({ provider: c.providerId, error: e.message, httpStatus: e.httpStatus });
      }
    }
    return sendJson(res, 502, { error: { message: 'all upstream attempts failed', attempts, code: 'UPSTREAM_FAILED' } });
  }
  /** 未知模型的处置策略：优先运行时设置，其次配置文件，默认严格 404 */
  function unknownModelPolicy() {
    return String(store.getSetting('unknown_model') ?? cfg.settings?.unknownModel ?? 'auto');
  }
  /** 响应头只接受 Latin-1，中文模型名必须先 URI 编码 */
  function markAutoFallback(res, requestedModel) {
    try { res.setHeader('x-omnigate-model-fallback', 'auto'); } catch {}
    try { res.setHeader('x-omnigate-model-requested', encodeURIComponent(requestedModel)); } catch {}
  }
  /** 给非 handleProxy 入口（Responses/Completions/Ollama）复用同一套兜底规则 */
  function resolveUnknownModel(res, requestedModel) {
    if (policy.isAutoModel(requestedModel) || router.cands(requestedModel).length > 0) return requestedModel;
    if (unknownModelPolicy() === 'reject') {
      const e = new Error('no provider serves model: ' + requestedModel);
      e.status = 404; e.code = 'MODEL_NOT_FOUND';
      throw e;
    }
    markAutoFallback(res, requestedModel);
    return 'auto';
  }

  async function chatOnce(req, chatBody, opts = {}) {
    const started = Date.now();
    const requestId = 'req_' + Math.random().toString(36).slice(2, 12);
    const ir = parseIngress('openai', chatBody);
    const guardCfg = getGuardrails(store);
    if (guardCfg.enabled) {
      const guardIn = inspectRequest(ir, guardCfg);
      if (guardIn.blocked) { const e = new Error(guardIn.message); e.status = guardIn.status ?? 403; e.code = guardIn.code; throw e; }
    }
    if (!ir.model) { const e = new Error('model is required'); e.status = 400; throw e; }
    const effectiveModel = resolveUnknownModel(opts.res ?? null, ir.model);
    const sessionKey = String(req.headers['x-omnigate-session'] ?? '').trim() || null;
    const profileId = String(req.headers['x-omnigate-profile'] ?? '').trim() || undefined;
    const plan = policy.plan({ model: effectiveModel, requirements: inferRequirements(ir), sessionKey, profileId });
    const attempts = [];
    for (const c of plan.candidates) {
      const p = c.provider;
      const picked = vault.pick(c.providerId);
      const key = picked?.key || resolveApiKey(p);
      const attemptStart = Date.now();
      if (!key && !p.keyless) { attempts.push({ provider: c.providerId, error: 'missing key' }); continue; }
      try {
        const egress = applyFreeNodeBody(p, buildEgress(p.protocol, ir, { model: c.upstreamModel, stream: false }));
        const resp = await fetch(upstreamUrl(p, c.upstreamModel, false), {
          method: 'POST', headers: upstreamHeaders(p, key, requestId), body: JSON.stringify(egress),
          signal: AbortSignal.timeout(p.timeoutMs ?? 120000),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw Object.assign(new Error('upstream ' + resp.status + ': ' + text.slice(0, 300)), { httpStatus: resp.status });
        }
        const json = await resp.json();
        const irResp = parseEgressResponse(p.protocol, json);
        if (guardCfg.enabled) {
          const guardOut = inspectResponse(irResp, guardCfg);
          if (guardOut.blocked) { const e = new Error(guardOut.message); e.status = guardOut.status ?? 403; e.code = guardOut.code; throw e; }
        }
        const chatJson = encodeIngressResponse('openai', irResp, { model: ir.model });
        const usage = irResp.usage ?? { input: 0, output: 0 };
        ledger.insertRequest({
          requestId, keyId: null, model: ir.model, provider: c.providerId, upstreamModel: c.upstreamModel,
          protocolIn: opts.ingress ?? 'openai', protocolOut: p.protocol, stream: false, status: 'ok', httpStatus: 200,
          latencyMs: Date.now() - started, inputTokens: usage.input ?? 0, outputTokens: usage.output ?? 0,
          costUsd: costOf(p, usage), requestJson: null, routeJson: null, strategy: plan.meta?.strategy ?? null,
        });
        if (picked) vault.report(picked.id, true, {});
        store.insertAttempt({ requestId, provider: c.providerId, upstreamModel: c.upstreamModel, keyId: picked?.id ?? null, status: 'ok', httpStatus: resp.status, latencyMs: Date.now() - attemptStart });
        if (sessionKey) policy.stickySet(sessionKey, c.providerId, c.upstreamModel);
        return { chatJson, providerId: c.providerId, upstreamModel: c.upstreamModel, usage, requestId };
      } catch (e) {
        const until = parseResetAt(e);
        router.report(c.providerId, false, undefined, { model: c.upstreamModel, until, reason: quotaReason(e.httpStatus, e.message) });
        store.insertAttempt({ requestId, provider: c.providerId, upstreamModel: c.upstreamModel, keyId: picked?.id ?? null, status: 'error', httpStatus: e.httpStatus ?? null, latencyMs: Date.now() - attemptStart, error: String(e.message).slice(0, 300), cooldownUntil: until ?? null });
        if (picked) vault.report(picked.id, false, { error: e.message, httpStatus: e.httpStatus, cooldownMs: until ? Math.max(0, until - Date.now()) : 0 });
        attempts.push({ provider: c.providerId, error: String(e.message).slice(0, 200) });
      }
    }
    const err = new Error('all upstream attempts failed');
    err.status = 502; err.code = 'UPSTREAM_FAILED'; err.attempts = attempts;
    throw err;
  }

  async function handleResponses(req, res, body) {
    let chatBody;
    try { chatBody = responsesToChat(body ?? {}); } catch (e) { return sendJson(res, 400, { error: { message: 'bad request: ' + e.message } }); }
    if (!chatBody.model) return sendJson(res, 400, { error: { message: 'model is required' } });
    try {
      const out = await chatOnce(req, chatBody, { ingress: 'openai', res });
      const resp = chatToResponses(out.chatJson, { model: chatBody.model });
      if (!body?.stream) { res.setHeader('x-omnigate-provider', out.providerId); return sendJson(res, 200, resp); }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-omnigate-provider': out.providerId, ...CORS });
      const enc = createResponsesStreamEncoder({ id: resp.id, model: chatBody.model });
      res.write(enc.start());
      res.write(enc.delta(resp.output_text ?? ''));
      res.write(enc.finish({ text: resp.output_text ?? '', usage: resp.usage }));
      return res.end();
    } catch (e) {
      return sendJson(res, e.status ?? 500, { error: { message: e.message, code: e.code, attempts: e.attempts } });
    }
  }

  async function handleCompletions(req, res, body) {
    const chatBody = completionToChat(body ?? {});
    if (!chatBody.model) return sendJson(res, 400, { error: { message: 'model is required' } });
    try {
      const out = await chatOnce(req, chatBody, { ingress: 'openai', res });
      const cmpl = chatToCompletion(out.chatJson, chatBody.model);
      if (!body?.stream) return sendJson(res, 200, cmpl);
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', ...CORS });
      const text = cmpl.choices?.[0]?.text ?? '';
      const base = { id: cmpl.id, object: 'text_completion', created: cmpl.created, model: chatBody.model };
      res.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, text, finish_reason: null }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ ...base, choices: [{ index: 0, text: '', finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      return res.end();
    } catch (e) {
      return sendJson(res, e.status ?? 500, { error: { message: e.message, code: e.code, attempts: e.attempts } });
    }
  }

  async function handleOllamaChat(req, res, body, mode) {
    const chatBody = mode === 'generate' ? ollamaGenerateToChat(body ?? {}) : ollamaChatToChat(body ?? {});
    if (!chatBody.model) return sendJson(res, 400, { error: 'model is required' });
    try {
      const out = await chatOnce(req, chatBody, { ingress: 'openai', res });
      const payload = mode === 'generate' ? chatToOllamaGenerate(out.chatJson, chatBody.model) : chatToOllamaChat(out.chatJson, chatBody.model);
      if (!body?.stream) return sendJson(res, 200, payload);
      res.writeHead(200, { 'content-type': 'application/x-ndjson', ...CORS });
      res.write(JSON.stringify(payload) + '\n');
      return res.end();
    } catch (e) {
      return sendJson(res, e.status ?? 500, { error: e.message });
    }
  }

  async function handleMcp(req, res) {
    if (req.method === 'GET') return sendJson(res, 200, { name: 'omnigate', protocolVersion: MCP_PROTOCOL_VERSION, transport: 'streamable-http', tools: ['list_models', 'search'] });
    if (req.method === 'DELETE') return sendJson(res, 200, { ok: true });
    let msg;
    try { msg = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    const tools = [
      { name: 'list_models', description: 'List models available through OmniGate', inputSchema: { type: 'object', properties: {} } },
      { name: 'search', description: 'Web search through configured engines', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    ];
    const out = await mcpRespond(msg, {
      tools,
      callTool: async (name, args) => {
        if (name === 'list_models') return buildModelCards({ providers, aliases, catalog }).map((c) => c.id);
        if (name === 'search') return await searchUpstream({ settings, body: args ?? {} });
        throw new Error('unknown tool: ' + name);
      },
    });
    if (!out) return sendJson(res, 202, { accepted: true });
    return sendJson(res, 200, out);
  }

  async function handleSearch(req, res, body) {
    try {
      return sendJson(res, 200, await searchUpstream({ settings, body: body ?? {} }));
    } catch (e) {
      return sendJson(res, e.status ?? 502, { error: { message: e.message, code: e.code } });
    }
  }

  async function handleRerank(req, res, body) {
    try {
      return sendJson(res, 200, await rerankUpstream({ settings, body: body ?? {} }));
    } catch (e) {
      return sendJson(res, e.status ?? 502, { error: { message: e.message, code: e.code } });
    }
  }

  async function pipeStream(res, upstream, ctx) {
    const { ingress, provider, requestedModel, requestId, keyCtx, started, attempts, requestJson, latency, decision } = ctx;
    // 响应头只能是 Latin-1；非 ASCII 模型名（如「自己的」）必须编码，否则 writeHead 抛 ERR_INVALID_CHAR
    const modelHeader = /^[\x20-\x7E]*$/.test(String(requestedModel)) ? String(requestedModel) : encodeURIComponent(String(requestedModel));
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-omnigate-provider': provider.id,
      'x-omnigate-model': modelHeader,
      'x-omnigate-upstream-model': /^[\x20-\x7E]*$/.test(String(ctx.upstreamModel ?? '')) ? String(ctx.upstreamModel ?? '') : encodeURIComponent(String(ctx.upstreamModel ?? '')),
      'x-omnigate-request-id': requestId,
      ...CORS,
    });

    // 客户端提前断开时取消上游读取，避免继续消耗 token
    let clientGone = false;
    let readerRef = null;
    res.on('close', () => {
      if (res.writableEnded) return;
      clientGone = true;
      try { readerRef?.cancel().catch(() => {}); } catch {}
    });

    const encoder = createStreamEncoder(ingress, { model: requestedModel });
    const encoderKey = createStreamEncoder; // eslint-disable-line
    const parser = createSSEParser();
    const decoder = new TextDecoder();
    let usage = { input: 0, output: 0, cached: 0, reasoning: 0 };
    let streamError = null;

    const handleData = (data) => {
      if (data === '[DONE]') return;
      let obj;
      try { obj = JSON.parse(data); } catch { return; }
      for (const ev of parseStreamChunk(provider.protocol, obj)) {
        if (ev.type === 'usage') { usage = mergeUsage(usage, ev.usage); continue; }
        if (ev.type === 'error') streamError = ev.message;
        const out = encoder.encode(ev);
        if (out && !clientGone && !res.writableEnded) res.write(out);
      }
    };

    try {
      readerRef = upstream.body.getReader();
      for (;;) {
        const { done, value } = await readerRef.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        for (const data of parser.push(chunk)) handleData(data);
      }
      for (const data of parser.end()) handleData(data);
    } catch (e) {
      streamError = e.message;
    }

    if (!clientGone && !res.writableEnded && !res.destroyed) {
      try {
        const tail = encoder.close?.();
        if (tail) res.write(tail);
        const done = encoder.done?.();
        if (done) res.write(done);
      } catch {}
      res.end();
    }

    const totalMs = Date.now() - started;
    const cost = costOf(provider, usage);
    ledger.insertRequest({
      requestId, keyId: keyCtx.keyId, model: requestedModel, provider: provider.id, upstreamModel: ctx.upstreamModel,
      protocolIn: ingress, protocolOut: provider.protocol, stream: true,
      status: clientGone ? 'client_aborted' : streamError ? 'stream_error' : 'ok',
      httpStatus: 200, latencyMs: totalMs, inputTokens: usage.input, outputTokens: usage.output, cachedTokens: usage.cached,
      costUsd: cost, error: streamError, requestJson,
      routeJson: decision ? JSON.stringify(decision) : null, strategy: decision?.strategy ?? null,
    });
    ledger.addSpend(keyCtx.keyId, cost);
    metrics.inc('omnigate_requests_total', { status: 'ok', provider: provider.id });
    metrics.inc('omnigate_tokens_total', { direction: 'input' }, usage.input);
    metrics.inc('omnigate_tokens_total', { direction: 'output' }, usage.output);
    metrics.inc('omnigate_cost_usd_total', { provider: provider.id }, cost);
  }

  function sinceMs(v) {
    if (!v) return 0;
    const m = /^(\d+)([smhd])$/.exec(String(v));
    if (!m) return 0;
    const n = Number(m[1]);
    const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
    return Date.now() - n * mult;
  }

  const security = { hostCheck: true, allowedHosts: [], ...(settings.security || {}) };
  // 灰度回滚开关：OMNIGATE_ROUTE_LEGACY=1 时退回 v0.2 的 inferRequirements 路由
  const smartEnabled = settings.smart?.enabled !== false && process.env.OMNIGATE_ROUTE_LEGACY !== '1';
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let pathname = url.pathname;

    if (security.hostCheck !== false && !hostAllowed(req.headers.host, req.socket?.remoteAddress, security.allowedHosts)) {
      return sendJson(res, 403, { error: { message: 'host not allowed (DNS rebinding guard): ' + (req.headers.host || '(empty)'), code: 'HOST_NOT_ALLOWED' } });
    }

    // URL 令牌入口：/v1/t/<token>/... 等价于 /v1/...（令牌免 header 鉴权）
    const tokenHit = /^\/v1\/t\/([^/]+)(\/.*)?$/.exec(pathname);
    if (tokenHit) {
      const hash = crypto.createHash('sha256').update(decodeURIComponent(tokenHit[1])).digest('hex');
      const row = store.findUrlTokenByHash(hash);
      if (!row || row.disabled) return sendJson(res, 401, { error: { message: 'invalid url token', code: 'URL_TOKEN_INVALID' } });
      if (row.expires && Number(row.expires) < Date.now()) return sendJson(res, 401, { error: { message: 'url token expired', code: 'URL_TOKEN_EXPIRED' } });
      store.touchUrlToken(row.id);
      req._urlToken = row;
      pathname = '/v1' + (tokenHit[2] && tokenHit[2] !== '/' ? tokenHit[2] : '/chat/completions');
    }

    if (req.method === 'OPTIONS') {
      const adminPath = pathname.startsWith('/admin/api/');
      res.writeHead(204, adminPath ? { ...SECURITY_HEADERS } : { ...SECURITY_HEADERS, ...CORS });
      return res.end();
    }

    try {
      if (pathname === '/livez') {
        return sendJson(res, 200, { ok: true, uptime: Math.floor(process.uptime()), version: VERSION });
      }

      if (pathname === '/healthz') {
        let dbOk = true;
        try { store.db.prepare('SELECT 1').get(); } catch { dbOk = false; }
        const ok = dbOk;
        return sendJson(res, ok ? 200 : 503, {
          ok, version: VERSION, uptime: Math.floor(process.uptime()),
          providers: Object.keys(providers).length, freeNodes: freeNodes.usable().length,
          db: dbOk ? 'ok' : 'error',
        });
      }

      if (pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          providers: Object.keys(providers).length,
          uptime: Math.floor(process.uptime()),
          cache: cache.stats(),
        });
      }

      if (pathname === '/metrics') {
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4', ...CORS });
        return res.end(metrics.render());
      }

      if (pathname === '/v1/models' && req.method === 'GET') {
        const stamp = Math.floor(Date.now() / 1000);
        const cards = [];
        for (const am of policy.autoModelList()) cards.push({ ...am, created: stamp });
        for (const c of buildModelCards({ providers, aliases, catalog, created: stamp })) cards.push(c);
        const groups = store.getSetting('model_groups', {});
        const custom = store.getSetting('custom_models', {});
        for (const [gid, def] of Object.entries(groups ?? {})) {
          if (cards.some((c) => c.id === gid)) continue;
          const list = Array.isArray(def) ? def : (def?.candidates ?? []);
          cards.push({ id: gid, object: 'model', created: stamp, owned_by: 'omnigate', meta: { group: true, candidates: list.length } });
        }
        for (const [cid, def] of Object.entries(custom ?? {})) {
          if (cards.some((c) => c.id === cid)) continue;
          cards.push({ id: cid, object: 'model', created: stamp, owned_by: def?.provider ?? 'custom', meta: { custom: true, context_length: def?.contextLength ?? null } });
        }
        for (const c of cards) {
          if (!c.meta || c.meta.alias === true || c.meta.group === true) continue;
          c.meta.context_length = c.meta.context_length ?? contextLimit(c.id);
          c.meta.vision = c.meta.vision ?? supportsVisionModel(c.id);
          c.meta.coding = isCodingModel(c.id);
          c.meta.non_chat = isNonChat(c.id);
        }
        return sendJson(res, 200, { object: 'list', data: cards });
      }

      const modelOne = /^\/v1\/models\/([^/]+)$/.exec(pathname);
      if (modelOne && req.method === 'GET') {
        const id = decodeURIComponent(modelOne[1]);
        const autoCard = policy.autoModelList().find((c) => c.id === id);
        if (autoCard) return sendJson(res, 200, autoCard);
        const cards = buildModelCards({ providers, aliases, catalog });
        const card = cards.find((c) => c.id === id);
        if (!card) return sendJson(res, 404, { error: { message: 'model not found: ' + id, code: 'MODEL_NOT_FOUND' } });
        return sendJson(res, 200, card);
      }

      if (pathname === '/v1/chat/completions' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleProxy(req, res, 'openai', body);
      }
      if (pathname === '/v1/completions' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleCompletions(req, res, body);
      }
      if (pathname === '/v1/responses' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleResponses(req, res, body);
      }
      if (pathname === '/v1/embeddings' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleEmbeddings(req, res, body);
      }
      if (pathname === '/v1/messages' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleProxy(req, res, 'anthropic', body);
      }
      const gm = /^\/v1beta\/models\/([^:]+):(generateContent|streamGenerateContent|countTokens)$/.exec(pathname);
      if (gm && req.method === 'POST') {
        const model = decodeURIComponent(gm[1]);
        const body = JSON.parse((await readBody(req)) || '{}');
        if (gm[2] === 'countTokens') {
          const prompt = JSON.stringify(body.contents ?? body.messages ?? '');
          return sendJson(res, 200, { totalTokens: estimateTokens(prompt), total_tokens: estimateTokens(prompt) });
        }
        body.stream = gm[2] === 'streamGenerateContent';
        return await handleProxy(req, res, 'gemini', body, model);
      }
      if (pathname === '/v1/usage' && req.method === 'GET') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 30), 1), 365);
        return sendJson(res, 200, usageReport({ ledger, days }));
      }
      if (pathname === '/v1/search/engines' && req.method === 'GET') {
        return sendJson(res, 200, { engines: configuredEngines(settings).map((e) => ({ id: e.id, name: e.name ?? e.id, type: e.type ?? 'custom', keyless: !!e.keyless })) });
      }
      if (pathname === '/v1/search' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleSearch(req, res, body);
      }
      if (pathname === '/v1/rerank' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleRerank(req, res, body);
      }
      if (pathname === '/mcp' ) {
        return await handleMcp(req, res);
      }

      // ---------- Ollama 原生入口 ----------
      if (pathname === '/api/version' && req.method === 'GET') {
        return sendJson(res, 200, { version: VERSION });
      }
      if (pathname === '/api/tags' && req.method === 'GET') {
        return sendJson(res, 200, ollamaTags(buildModelCards({ providers, aliases, catalog })));
      }
      if (pathname === '/api/show' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const cards = buildModelCards({ providers, aliases, catalog });
        const card = cards.find((c) => c.id === body.name || c.id === body.model);
        if (!card) return sendJson(res, 404, { error: 'model not found: ' + (body.name ?? '') });
        return sendJson(res, 200, ollamaShow(card));
      }
      if (pathname === '/api/chat' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleOllamaChat(req, res, body, 'chat');
      }
      if (pathname === '/api/generate' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        return await handleOllamaChat(req, res, body, 'generate');
      }
      if ((pathname === '/api/embeddings' || pathname === '/api/embed') && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const openaiBody = { model: body.model, input: body.input ?? body.prompt ?? '' };
        return await handleOllamaEmbed(req, res, openaiBody, pathname === '/api/embeddings');
      }

      // ---------- 管理 API 安全闸 ----------
      const isAdminPath = pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/admin/api/');
      if (isAdminPath) {
        res._omnigateAdmin = true;
        const origin = String(req.headers.origin || '');
        if (origin) {
          let oh = '';
          try { oh = new URL(origin).hostname; } catch { oh = ''; }
          if (!/^(127\.0\.0\.1|localhost|::1)$/i.test(oh)) {
            return sendJson(res, 403, { error: { message: 'admin API is loopback-only (cross-origin request rejected)', code: 'ADMIN_ORIGIN_FORBIDDEN' } });
          }
        }
        const remote = String(req.socket?.remoteAddress || '');
        const loopback = /^(127\.|::1$|::ffff:127\.)/.test(remote);
        if (!loopback && !settings.admin?.token) {
          return sendJson(res, 403, { error: { message: 'admin API requires loopback access or an admin token', code: 'ADMIN_LOOPBACK_ONLY' } });
        }
        if (settings.admin?.token) {
          const got = String(req.headers['x-admin-token'] ?? url.searchParams.get('token') ?? '');
          if (got !== settings.admin.token) return sendJson(res, 401, { error: { message: 'admin token required', code: 'ADMIN_UNAUTHORIZED' } });
        }
      }
      // ---------- 旧版管理端点（/admin/api，保持 v0.3 语义） ----------
      if (pathname === '/admin/api/stats') {
        return sendJson(res, 200, { stats: ledger.stats(sinceMs(url.searchParams.get('since'))), cache: cache.stats() });
      }
      if (pathname === '/admin/api/logs') {
        const limit = Math.min(Number(url.searchParams.get('limit') ?? 50), 500);
        return sendJson(res, 200, { logs: ledger.recent(limit, url.searchParams.get('keyId')) });
      }
      const logOne = /^\/admin\/api\/logs\/(\d+)$/.exec(pathname);
      if (logOne) {
        const row = ledger.getRequest(Number(logOne[1]));
        return row ? sendJson(res, 200, { log: row }) : sendJson(res, 404, { error: { message: 'not found' } });
      }
      if (pathname === '/admin/api/diff') {
        const aId = Number(url.searchParams.get('a'));
        const bId = Number(url.searchParams.get('b'));
        if (!aId || !bId) return sendJson(res, 400, { error: { message: 'need ?a=<id>&b=<id>', code: 'BAD_ARGS' } });
        const ra = ledger.getRequest(aId);
        const rb = ledger.getRequest(bId);
        if (!ra || !rb) return sendJson(res, 404, { error: { message: 'request not found', code: 'NOT_FOUND' } });
        const view = (r) => {
          let body = r.body_preview;
          try { body = JSON.stringify(JSON.parse(r.body_preview), null, 2); } catch {}
          return { id: r.id, model: r.model, provider: r.provider, protocol_in: r.protocol_in, ts: r.ts, body: body || '' };
        };
        const va = view(ra), vb = view(rb);
        const diff = lineDiff(String(va.body || '').split('\n').slice(0, 800), String(vb.body || '').split('\n').slice(0, 800));
        const stats = { same: 0, add: 0, del: 0 };
        for (const d of diff) stats[d.type === 'same' ? 'same' : d.type]++;
        return sendJson(res, 200, { a: va, b: vb, diff, stats });
      }
      const replay = /^\/admin\/api\/replay\/(\d+)$/.exec(pathname);
      if (replay && req.method === 'POST') {
        const row = ledger.getRequest(Number(replay[1]));
        if (!row || !row.body_preview) return sendJson(res, 400, { error: { message: 'no stored request body for replay' } });
        let body;
        try { body = JSON.parse(row.body_preview); } catch { return sendJson(res, 400, { error: { message: 'stored body invalid' } }); }
        return await handleProxy(req, res, row.protocol_in ?? 'openai', body);
      }
      if (pathname === '/admin/api/keys' && req.method === 'GET') {
        return sendJson(res, 200, { keys: ledger.listKeys() });
      }
      if (pathname === '/admin/api/keys' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const created = auth.createKey({
          name: body.name ?? 'key', budgetUsd: body.budgetUsd ?? null,
          allowedModels: body.allowedModels ?? null, rpm: body.rpm ?? null,
        });
        return sendJson(res, 200, { key: created });
      }
      const delKey = /^\/admin\/api\/keys\/([^/]+)$/.exec(pathname);
      if (delKey && req.method === 'DELETE') {
        ledger.disableKey(delKey[1]);
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/admin/api/aliases' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const name = body.alias;
        if (!name) return sendJson(res, 400, { error: { message: 'alias is required' } });
        const def = body.candidates ? { candidates: body.candidates } : { provider: body.provider, model: body.model };
        if (!def.candidates && !def.provider) return sendJson(res, 400, { error: { message: 'provider or candidates is required' } });
        if (body.strategy) def.strategy = body.strategy;
        if (name.startsWith('free/')) return sendJson(res, 400, { error: { message: 'free/* aliases are synthesized from the catalog; configure providers instead', code: 'RESERVED_ALIAS' } });
        router.aliases[name] = def;
        userAliasNames.add(name);
        const persisted = persistAliases();
        return sendJson(res, 200, { ok: true, alias: name, def, persisted });
      }
      {
        const delAlias = /^\/admin\/api\/aliases\/(.+)$/.exec(pathname);
        if (delAlias && req.method === 'DELETE') {
          const name = decodeURIComponent(delAlias[1]);
          if (!router.aliases[name]) return sendJson(res, 404, { error: { message: 'alias not found' } });
          if (!userAliasNames.has(name)) return sendJson(res, 403, { error: { message: 'free/* aliases are synthesized and cannot be deleted', code: 'RESERVED_ALIAS' } });
          delete router.aliases[name];
          userAliasNames.delete(name);
          const persisted = persistAliases();
          return sendJson(res, 200, { ok: true, persisted });
        }
      }
      // ---- 单 Key 自动发现：拿这个 Key 去问平台「我能用哪些模型」----
      // 只探测、绝不写盘（save 恒为 false），所以可以放心在 UI 上点「自动搜索模型」。
      if (pathname === '/admin/api/providers/discover' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const rawId = String(body.id || body.catalogId || '').trim().toLowerCase();
        const existing = rawId ? providers[rawId] : null;
        const catEntry = (body.catalogId || (existing && existing.catalogId)) ? findProvider(catalog, String(body.catalogId || existing.catalogId)) : null;
        const base = catEntry ? toProviderConfig(catEntry, '') : {};
        const baseUrl = String(body.baseUrl || existing?.baseUrl || base.baseUrl || '').trim().replace(/\/+$/, '');
        const protocol = String(body.protocol || existing?.protocol || base.protocol || 'openai');
        // Key 三选一：本次填的 → 存量（编辑已有平台时不重填） → 目录里 apiKeyEnv 指向的环境变量
        // ⚠ 合并顺序必须是 {...base, ...existing}：toProviderConfig(catEntry,'') 的 apiKey 恒为空串，
        //   反过来写会把已存的 Key 覆盖成空，导致「明明配过却报没 Key」。
        const provided = body.apiKey == null ? null : String(body.apiKey).trim();
        const merged = { ...base, ...(existing || {}) };
        if (provided) merged.apiKey = provided;
        const key = resolveApiKey(merged);
        if (!key) return sendJson(res, 400, { error: { message: '先填 API Key 再自动搜索', code: 'NO_API_KEY' } });
        if (!/^https?:\/\//i.test(baseUrl)) return sendJson(res, 400, { error: { message: 'Base URL 必须以 http:// 或 https:// 开头', code: 'BAD_URL' } });
        if (!PROTOCOLS.includes(protocol)) return sendJson(res, 400, { error: { message: 'protocol 只能是 openai / anthropic / gemini', code: 'BAD_PROTOCOL' } });
        if (protocol !== 'openai') {
          // anthropic/gemini 的模型发现走各自的 /v1/models 鉴权头不一致，这里先只支持 OpenAI 兼容平台，避免给出假结论
          return sendJson(res, 400, { error: { message: '自动搜索目前只支持 OpenAI 兼容协议（anthropic / gemini 请手动填模型）', code: 'DISCOVER_UNSUPPORTED_PROTOCOL' } });
        }
        const maxChatProbes = Math.min(Math.max(Number(body.maxChatProbes ?? 6), 0), 20);
        const result = await discoverModels({ baseUrl, apiKey: key, protocol, timeoutMs: existing?.timeoutMs ?? settings.router.timeoutMs, maxChatProbes });
        // 目录里登记的 preferred 名单也并进去：平台禁 /models 时这是唯一线索
        const hints = (base.preferred || catEntry?.preferred || existing?.models || []).filter(Boolean);
        const all = [...new Set([...result.verifiedModels, ...result.unverifiedModels, ...hints])];
        return sendJson(res, 200, { ...result, providerId: rawId || '', baseUrl, protocol, hintModels: hints, allModels: all });
      }
      // ---- 一键同步：把本网关写进客户端框架，让框架里直接能选 OmniGate 的模型 ----
      if (pathname === '/admin/api/sync/clients' && req.method === 'GET') {
        const gk = resolveSyncKey();
        return sendJson(res, 200, { clients: clientsync.listClients(), gateway: { ...localView(), keyConfigured: !!gk, keyHint: gk ? ('og-…' + gk.slice(-4)) : null } });
      }
      if (pathname === '/admin/api/sync/clients' && req.method === 'POST') {
        let body = {};
        try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return sendJson(res, 400, { error: { message: '请求体不是合法 JSON', code: 'BAD_JSON' } }); }
        const client = String(body.client || '').trim();
        const doApply = body.apply === true;
        try {
          // 拿网关自己的模型清单注册进客户端（只取前 16 个，避免下拉被刷爆）
          const models = clientsync.buildModels(await syncModelList(), Number(body.limit || 8));
          if (!models.length) return sendJson(res, 409, { error: { message: '网关当前没有可用模型，先在「提供商」页接一个平台', code: 'NO_MODELS' } });
          const key = body.apiKey ? String(body.apiKey) : resolveSyncKey();
          const base = localView().openai;
          if (doApply) {
            if (!key) return sendJson(res, 400, { error: { message: '还没有访问密钥，先签一把再同步', code: 'NO_ACCESS_KEY' } });
            const out = clientsync.apply({ client, key, base, models });
            return sendJson(res, 200, { ok: true, applied: true, ...out, models });
          }
          const out = clientsync.preview({ client, key: key || '(尚未生成)', base, models });
          return sendJson(res, 200, { ok: true, applied: false, ...out, models });
        } catch (e) {
          return sendJson(res, 400, { error: { message: e.message, code: 'SYNC_FAILED' } });
        }
      }
      if (pathname === '/admin/api/sync/revert' && req.method === 'POST') {
        let body = {};
        try { body = JSON.parse((await readBody(req)) || '{}'); } catch {}
        const client = String(body.client || '').trim();
        try { return sendJson(res, 200, { ok: true, ...clientsync.revert(client) }); }
        catch (e) { return sendJson(res, 400, { error: { message: e.message, code: 'REVERT_FAILED' } }); }
      }
      const provTest = /^\/admin\/api\/providers\/([^/]+)\/test$/.exec(pathname);
      if (provTest && req.method === 'POST') {
        const id = decodeURIComponent(provTest[1]);
        const p = providers[id];
        if (!p) return sendJson(res, 404, { error: { message: 'unknown provider: ' + id, code: 'UNKNOWN_PROVIDER' } });
        const key = resolveApiKey(p);
        if (!key && !p.keyless) return sendJson(res, 400, { error: { message: 'provider ' + id + ' has no api key configured (run: npm run setup)', code: 'NO_API_KEY' } });
        const result = await probeProvider(p, { apiKey: key, timeoutMs: p.timeoutMs });
        return sendJson(res, 200, { provider: id, ...result, models: (result.models || []).slice(0, 50), diagnosis: diagnose(result) });
      }
      if (pathname === '/admin/api/catalog') {
        const cat = loadCatalog();
        const merged = mergeWithConfig(cat, { providers });
        const configIds = new Set(Object.keys(providers));
        return sendJson(res, 200, { version: cat.version, updated: cat.updated, note: cat.note, error: cat.error ?? null, count: merged.length, configured: merged.filter((p) => configIds.has(p.id)).length, providers: merged });
      }
      if (pathname === '/admin/api/free-pool') {
        return sendJson(res, 200, { pools: describeFreePools(freePools, providers, catalog), note: '只聚合 catalog 里 category=free 且已配 Key 的平台；trial/paid 默认不进池，避免意外扣费。' });
      }
      if (pathname === '/admin/api/cooldowns') return sendJson(res, 200, { cooldowns: router.cooldownsView() });
      if (pathname === '/admin/api/providers' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const id = String(body.id || body.catalogId || '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9._-]{1,40}$/.test(id)) return sendJson(res, 400, { error: { message: '平台标识需为 2-41 位小写字母/数字/点/横线，例如 my-gateway', code: 'BAD_ID' } });
        const existing = providers[id];
        const catEntry = body.catalogId ? findProvider(catalog, String(body.catalogId)) : null;
        const base = catEntry ? toProviderConfig(catEntry, '') : {};
        const protocol = String(body.protocol || existing?.protocol || base.protocol || 'openai');
        if (!PROTOCOLS.includes(protocol)) return sendJson(res, 400, { error: { message: 'protocol 只能是 openai / anthropic / gemini', code: 'BAD_PROTOCOL' } });
        const baseUrl = String(body.baseUrl || existing?.baseUrl || base.baseUrl || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(baseUrl)) return sendJson(res, 400, { error: { message: 'Base URL 必须以 http:// 或 https:// 开头', code: 'BAD_URL' } });
        const rawModels = body.models ?? existing?.models ?? base.models ?? [];
        const models = (Array.isArray(rawModels) ? rawModels : String(rawModels).split(',')).map((m) => String(m).trim()).filter(Boolean).slice(0, 60);
        const providedKey = body.apiKey == null ? null : String(body.apiKey).trim();
        const apiKey = providedKey == null || (providedKey === '' && existing) ? (existing?.apiKey || base.apiKey || '') : providedKey;
        const apiKeyEnv = String(body.apiKeyEnv ?? existing?.apiKeyEnv ?? base.apiKeyEnv ?? '').trim();
        if (!apiKey && !apiKeyEnv && body.keyless !== true) return sendJson(res, 400, { error: { message: '先填 API Key（或指定已有的环境变量名）', code: 'NO_API_KEY' } });
        const p = {
          ...(existing || {}), ...base, id, baseUrl, protocol, apiKey, apiKeyEnv, models,
          capabilities: Array.isArray(body.capabilities) && body.capabilities.length ? body.capabilities : (existing?.capabilities || base.capabilities || ['text']),
          priority: Number(body.priority ?? existing?.priority ?? base.priority ?? 100),
          catalogId: String(body.catalogId || existing?.catalogId || base.catalogId || ''),
          signup: body.signup || existing?.signup || base.signup || '',
          pricing: body.pricing ?? existing?.pricing ?? base.pricing ?? null,
          timeoutMs: existing?.timeoutMs ?? base.timeoutMs ?? settings.router.timeoutMs,
        };
        let probe = null;
        if (body.test !== false) {
          try { probe = await probeProvider(p, { apiKey: resolveApiKey(p), timeoutMs: p.timeoutMs }); } catch (e) { probe = { ok: false, error: String(e.message || e) }; }
          const probeOk = !!probe && (probe.ok === true || (Array.isArray(probe.models) && probe.models.length > 0));
          if (!probeOk && body.force !== true) return sendJson(res, 200, { ok: false, saved: false, probe, diagnosis: diagnose(probe || {}), provider: { ...publicProvider(id, p), apiKey: undefined } });
          if (probeOk && Array.isArray(probe.models) && probe.models.length && !models.length) p.models = probe.models.slice(0, 30);
        }
        if (body.save === false) return sendJson(res, 200, { ok: true, saved: false, probe, provider: publicProvider(id, p) });
        providers[id] = p;
        const persisted = persistProvidersNow();
        rebuildRuntimeConfig();
        return sendJson(res, 200, { ok: true, saved: true, created: !existing, persisted, probe, provider: publicProvider(id, p), pools: poolSizes(), aliases: Object.keys(aliases).length });
      }
      if (pathname === '/admin/api/providers' && req.method === 'GET') {
        const since = startOfToday();
        const usage = new Map(ledger.usageByProvider(since).map((u) => [u.provider, u]));
        return sendJson(res, 200, { providers: providerList(), aliases, local: localView(), pools: poolSizes(), summary: { total: Object.keys(providers).length, withKey: providerList().filter((p) => p.hasKey).length, aliases: Object.keys(aliases).length }, today: Object.fromEntries([...usage.entries()]) });
      }
      const provOne = /^\/admin\/api\/providers\/([^/]+)$/.exec(pathname);
      if (provOne && req.method === 'DELETE') {
        const id = decodeURIComponent(provOne[1]);
        if (!providers[id]) return sendJson(res, 404, { error: { message: 'unknown provider: ' + id, code: 'UNKNOWN_PROVIDER' } });
        delete providers[id];
        const persisted = persistProvidersNow();
        rebuildRuntimeConfig();
        return sendJson(res, 200, { ok: true, deleted: id, persisted, remaining: Object.keys(providers).length, pools: poolSizes() });
      }
      if (pathname === '/admin/api/overview') {
        const since = startOfToday();
        const s = ledger.stats(since);
        return sendJson(res, 200, { local: localView(), summary: { providers: Object.keys(providers).length, withKey: providerList().filter((p) => p.hasKey).length, aliases: Object.keys(aliases).length, keys: ledger.listKeys().length }, today: { requests: s.n, input: s.inp, output: s.out, cost: s.cost, errors: s.errors, avgLatency: Math.round(s.avg_latency || 0) }, pools: describeFreePools(freePools, providers, catalog), cooldowns: router.cooldownsView(), recent: ledger.recent(8), models: ledger.modelUsage(since, 6) });
      }
      if (pathname === '/admin/api/quota') {
        const since = startOfToday();
        const usage = new Map(ledger.usageByProvider(since).map((u) => [u.provider, u]));
        const pools = poolOf();
        const cd = router.cooldownsView();
        const rows = Object.entries(providers).map(([id, p]) => {
          const c = findProvider(catalog, p.catalogId || id);
          const u = usage.get(id) || { n: 0, inp: 0, out: 0, cost: 0, errors: 0, avg_latency: 0 };
          return { id, name: c?.name || id, category: c?.category || 'custom', protocol: p.protocol, models: (p.models || []).length, freeQuota: c?.freeQuota || null, needsVpn: !!c?.needsVpn, hasKey: !!resolveApiKey(p), open: router.isOpen(id), pools: pools[id] || [], cooldown: cd.filter((x) => x.provider === id), today: { requests: u.n || 0, input: u.inp || 0, output: u.out || 0, cost: u.cost || 0, errors: u.errors || 0, avgLatency: Math.round(u.avg_latency || 0) } };
        }).sort((a, b) => b.today.requests - a.today.requests || a.id.localeCompare(b.id));
        const total = rows.reduce((acc, r) => { acc.requests += r.today.requests; acc.input += r.today.input; acc.output += r.today.output; acc.cost += r.today.cost; acc.errors += r.today.errors; return acc; }, { requests: 0, input: 0, output: 0, cost: 0, errors: 0 });
        return sendJson(res, 200, { generatedAt: Date.now(), window: 'today', since, providers: rows, totals: total, pools: describeFreePools(freePools, providers, catalog), activeCooldowns: cd.length });
      }
      if (pathname === '/admin/api/usage') {
        const days = Math.min(Math.max(Number(url.searchParams.get('days') ?? 7), 1), 60);
        const since = Date.now() - days * 86400000;
        const daily = ledger.dailyUsage(days);
        const byDay = {};
        for (const r of daily) {
          const d = (byDay[r.day] ??= { day: r.day, requests: 0, input: 0, output: 0, cost: 0, byProvider: {} });
          d.requests += r.n; d.input += r.inp; d.output += r.out; d.cost += r.cost;
          d.byProvider[r.provider] = (d.byProvider[r.provider] || 0) + r.n;
        }
        return sendJson(res, 200, { days, since, series: Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day)), byProvider: ledger.usageByProvider(since), models: ledger.modelUsage(since, 12) });
      }
      if (pathname === '/admin/api/guide') return sendJson(res, 200, buildGuideView(loadGuide(), catalog, providers));
      if (pathname === '/admin/api/explain') {
        const model = url.searchParams.get('model') || 'free/auto';
        const prompt = url.searchParams.get('prompt') || '你好，用一句话介绍你自己';
        const maxTokens = Number(url.searchParams.get('maxTokens') || 1024);
        let ir;
        try { ir = parseIngress('openai', { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens }); } catch (e) { return sendJson(res, 400, { error: { message: e.message, code: 'BAD_ARGS' } }); }
        try {
          const plan = rankSmart({ router, model, ir, strategy: url.searchParams.get('strategy') || undefined });
          return sendJson(res, 200, { model, prompt, analysis: plan.analysis, decision: plan.decision });
        } catch (e) { return sendJson(res, 404, { error: { message: e.message, code: e.code } }); }
      }
      if (pathname === '/admin/api/clients') {
        const baseUrl = liveBaseUrl();
        const keyHint = settings.auth?.enabled ? 'PASTE-YOUR-KEY' : 'sk-local-anything';
        return sendJson(res, 200, { baseUrl, model: 'free/auto', authEnabled: !!settings.auth?.enabled, note: settings.auth?.enabled ? '鉴权已开启：Key 用「虚拟 Key」页签发的那把' : '鉴权未开启：Key 可以随便填', clients: buildClients({ baseUrl, apiKey: keyHint, model: 'free/auto' }) });
      }
      if (pathname === '/admin/api/onboarding') {
        const facts = runtimeFacts();
        const diag = buildDiagnose(facts);
        return sendJson(res, 200, { ...buildOnboarding({ ...facts, diagnoseOk: diag.ok }), baseUrl: liveBaseUrl(), diagnose: { ok: diag.ok, summary: diag.summary } });
      }
      if (pathname === '/admin/api/diagnose') {
        const facts = runtimeFacts();
        return sendJson(res, 200, { ...buildDiagnose(facts), facts: { providers: facts.providers.length, withKey: facts.providers.filter((p) => p.hasKey).length, models: facts.modelCount, requests: facts.requestCount } });
      }
      if (pathname === '/admin/api/advice') return sendJson(res, 200, { advice: buildAdvice(runtimeFacts()) });

      // ---------- 管理 API v2：/api/* 与 /admin/api/v2/* ----------
      if (pathname.startsWith('/admin/api/v2') || pathname === '/api' || pathname.startsWith('/api/')) {
        const handled = await handleAdminApi(req, res, url);
        if (handled) return;
      }
      // 旧前缀回落：/admin/api/xyz -> /api/xyz，只对 v2 已实现的路由生效
      if (pathname.startsWith('/admin/api/')) {
        const rest = pathname.slice('/admin/api'.length) || '/';
        const mapped = new URL(url.href);
        mapped.pathname = '/api' + rest;
        const handled = await handleAdminApi(req, res, mapped);
        if (handled) return;
      }

      // ---------- 静态控制台 ----------
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const file = path.join(uiDir, 'index.html');
        if (fs.existsSync(file)) {
          const html = fs.readFileSync(file);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': HTML_CSP, 'cache-control': 'no-store', ...SECURITY_HEADERS });
          return res.end(html);
        }
        return sendJson(res, 200, { ok: true, hint: 'ui/index.html missing' });
      }
      sendJson(res, 404, { error: { message: 'not found: ' + pathname } });
    } catch (e) {
      if (!res.headersSent) {
        const status = e.status ?? 500;
        const code = e.code ?? (status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL');
        sendJson(res, status, { error: { message: e.message, code } });
      } else { try { res.end(); } catch {} }
    }
  });

  // HTTP 稳定性：慢连接、恶意头、超长请求都要有确定边界
  const numEnv = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : fallback; };
  server.keepAliveTimeout = numEnv('OMNIGATE_KEEPALIVE_TIMEOUT_MS', 65000);
  server.headersTimeout = numEnv('OMNIGATE_HEADERS_TIMEOUT_MS', 66000);
  server.requestTimeout = numEnv('OMNIGATE_REQUEST_TIMEOUT_MS', 300000);
  server.on('clientError', (err, socket) => {
    if (!err || err.code === 'ECONNRESET') return;
    console.warn('[clientError] ' + (err.code || err.message));
    if (!socket || socket.destroyed) return;
    try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); } catch {}
  });

  return { server, ledger, auth, cache, metrics, router, config: cfg, smartEnabled, store, vault, policy, leaderboard, freeNodes, syncFreeNodes, providers, aliases };
}

export async function listenWithFallback(server, port, host, attempts = 10) {
  let p = Number(port) || 0;
  const fixed = Number(port) > 0;
  for (let i = 0; i < (fixed ? attempts : 1); i++) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (e) => { server.off('listening', onOk); reject(e); };
        const onOk = () => { server.off('error', onError); resolve(); };
        server.once('error', onError);
        server.once('listening', onOk);
        server.listen(p, host);
      });
      return server.address().port;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || i === (fixed ? attempts - 1 : 0)) throw e;
      console.warn('port ' + p + ' is busy, trying ' + (p + 1));
      p += 1;
    }
  }
  return server.address().port;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const { settings } = app.config;
  const port = Number(process.env.PORT ?? settings.port ?? 8787);
  const host = settings.host ?? '127.0.0.1';
  listenWithFallback(app.server, port, host).then((actual) => {
    console.log('OmniGate listening on http://' + host + ':' + actual + '  (providers: ' + Object.keys(app.providers).length + ')');
    console.log('  控制台: http://' + host + ':' + actual + '/  指标: /metrics  管理API: /admin/api/*');
    const autoProbe = app.store.getSetting('free_nodes_auto_probe', settings.freeNodes?.probeOnStartup !== false);
    if (autoProbe && settings.freeNodes?.enabled !== false) {
      // 启动探活完成后必须并入 providers；漏掉这一步时免费节点要等 15 分钟周期探活才可见，
      // 期间 openai-fast 等已知模型会静默走 unknown_model=auto 回落（表现为 200 但换了模型）。
      app.freeNodes.refresh().then((r) => {
        const merged = app.syncFreeNodes ? app.syncFreeNodes() : [];
        console.log('免费节点探活: ' + r.ok + '/' + r.total + ' 可用，已并入 ' + merged.length + ' 个');
        app.policy.setCatalog?.(null);
      }).catch((e) => console.warn('免费节点探活失败: ' + e.message));
    }
  }).catch((e) => { console.error('启动失败: ' + (e.message || e)); process.exitCode = 1; });
  let shuttingDown = false;
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n shut down…');
    app.server.close(() => { try { app.ledger.close(); } catch {} process.exit(code); });
    setTimeout(() => process.exit(code), 1500).unref();
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('uncaughtException', (e) => { console.error('[fatal] uncaughtException', e); shutdown(1); });
  process.on('unhandledRejection', (reason) => { console.error('[warn] unhandledRejection', reason); });
}
