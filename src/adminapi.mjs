// 管理 API v2：/api/* 与 /admin/api/* 双挂载（FreeLLMAPI 风格契约 + OmniGate 扩展）
// handler 只做参数校验与数据编排，副作用通过 ctx 注入。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildModelCards, usageReport, localRerank } from './compat.mjs';
import { BUILTIN_PROFILES, AUTO_MODELS, STRATEGIES } from './policy.mjs';
import { createBackup, listBackupFiles, resolveBackupFile, restoreBackup, backupSchedule, setBackupSchedule, BACKUP_TABLES } from './backup.mjs';
import { getCompressionConfig, setCompressionConfig, compressMessages } from './compression.mjs';
import { getGuardrails, setGuardrails, guardrailSummary } from './guardrails.mjs';
import { FREE_PROVIDER_PRESETS, getPreset, presetNode } from './freepresets.mjs';
import { discoverFreeNodes, discoveryDefaults } from './discovery.mjs';

const SETTING_KEYS = new Set(['compression','unify','fusion','enable-mcp','anthropic-map','gemini-map','agent-compatibility','output-limit','min-context-window','guardrails','unknown_model','headroom','task-weight-share','min-reliability-floor','provider-moment-attribution','routing','fallback','model_groups','search','rerank','backup','cache','proxy','smart','decision']);

function compile(pattern) {
  const keys = [];
  const src = pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; });
  return { re: new RegExp('^' + src + '$'), keys };
}
function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function bad(message, status = 400, code = 'BAD_ARGS') { return Object.assign(new Error(message), { status, code }); }

export function createAdminApi(ctx) {
  const routes = [];
  const add = (method, pattern, fn) => { const { re, keys } = compile(pattern); routes.push({ method, re, keys, fn, source: pattern }); };
  const { store, vault, policy, ledger, cache, router, settings, providers, aliases, catalog, dataDir, leaderboard } = ctx;
  const send = ctx.sendJson;
  const ok = (res, data, status = 200) => send(res, status, data);
  const activeProfile = () => store.activeProfile?.() ?? 'balanced';

  add('GET', '/overview', ({ res }) => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const stats = ledger.stats(today.getTime());
    const keys = vault.list();
    return ok(res, {
      stats, attempts: store.attemptsSummary(today.getTime(), 20), cache: cache.stats(),
      providers: Object.keys(providers).length,
      keys: { total: keys.length, cooling: keys.filter((k) => k.cooldownSeconds > 0).length, disabled: keys.filter((k) => !k.enabled).length },
      profile: activeProfile(), caps: Object.fromEntries(Object.keys(providers).map((p) => [p, policy.capState(p)])),
      uptime: Math.floor(process.uptime()), version: ctx.version ?? '0.4.0',
    });
  });
  add('GET', '/stats', ({ res, url }) => ok(res, { stats: ledger.stats(Number(url.searchParams.get('since') ?? 0)), cache: cache.stats() }));

  // ---- Key 池 ----
  add('GET', '/keys', ({ res, url }) => ok(res, { keys: vault.list(url.searchParams.get('provider')), summary: vault.summary() }));
  add('POST', '/keys', ({ res, body }) => {
    const list = Array.isArray(body?.keys) ? body.keys : [body];
    const added = [];
    for (const k of list) {
      if (!k?.provider) throw bad('provider is required');
      added.push(vault.add({ provider: k.provider, label: k.label ?? '', key: k.key, weight: k.weight, priority: k.priority, keyless: !!k.keyless }));
    }
    return ok(res, { added, count: added.length }, 201);
  });
  add('GET', '/keys/providers', ({ res }) => {
    const sum = vault.summary();
    return ok(res, {
      providers: Object.entries(providers).map(([id, p]) => ({
        id, name: p.name ?? id, protocol: p.protocol ?? 'openai', enabled: p.enabled !== false,
        keyless: !!p.keyless, models: (p.models ?? []).length, hasConfigKey: !!p.apiKey || !!(p.apiKeyEnv && process.env[p.apiKeyEnv]),
        keys: sum[id] ?? { total: 0, enabled: 0, cooling: 0 }, limits: p.limits ?? {},
      })),
      keyless: Object.entries(providers).filter(([, p]) => p.keyless).map(([id]) => id),
    });
  });
  add('GET', '/keys/export', ({ res }) => ok(res, {
    exportedAt: Date.now(), format: 'masked',
    keys: vault.list().map((k) => ({ provider: k.provider, label: k.label, hint: k.hint, keyless: k.keyless, enabled: k.enabled, weight: k.weight, priority: k.priority })),
  }));
  add('POST', '/keys/import', ({ res, body }) => {
    const list = Array.isArray(body) ? body : (body?.keys ?? []);
    const added = [];
    for (const k of list) {
      if (!k?.provider || !k?.key) continue;
      added.push(vault.add({ provider: k.provider, label: k.label ?? 'imported', key: k.key, weight: k.weight, priority: k.priority }));
    }
    return ok(res, { added, count: added.length }, 201);
  });
  add('GET', '/keys/:id/reveal', ({ res, params }) => {
    const r = vault.reveal(params.id);
    return r ? ok(res, r) : ok(res, { error: { message: 'key not found', code: 'NOT_FOUND' } }, 404);
  });
  const updateKey = ({ res, params, body }) => {
    const r = vault.update(params.id, body ?? {});
    return r ? ok(res, { key: r }) : ok(res, { error: { message: 'key not found', code: 'NOT_FOUND' } }, 404);
  };
  add('PATCH', '/keys/:id', updateKey);
  add('PUT', '/keys/:id', updateKey);
  add('DELETE', '/keys/:id', ({ res, params }) => ok(res, { deleted: vault.remove(params.id) }));
  add('POST', '/keys/:id/checkin', ({ res, params }) => {
    const r = vault.update(params.id, { resetCooldown: true });
    return r ? ok(res, { key: r }) : ok(res, { error: { message: 'key not found', code: 'NOT_FOUND' } }, 404);
  });
  add('GET', '/keys/:id/cooldowns', ({ res, params }) => {
    const r = vault.get(params.id);
    return r ? ok(res, { cooldowns: [{ until: r.cooldownUntil, seconds: r.cooldownSeconds, lastError: r.lastError }] }) : ok(res, { error: { message: 'key not found' } }, 404);
  });

  // ---- 路由档案 ----
  add('GET', '/profiles', ({ res }) => ok(res, { profiles: policy.profiles(), active: activeProfile(), builtin: BUILTIN_PROFILES.map((p) => p.id) }));
  add('POST', '/profiles', ({ res, body }) => {
    if (!body?.id && !body?.name) throw bad('id or name is required');
    const id = String(body.id ?? body.name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    return ok(res, { profile: store.saveProfile({ id, name: body.name ?? id, strategy: body.strategy ?? 'priority', config: body.config ?? {}, builtin: false }) }, 201);
  });
  add('PUT', '/profiles/:id', ({ res, params, body }) => ok(res, { profile: store.saveProfile({ id: params.id, ...body }) }));
  add('DELETE', '/profiles/:id', ({ res, params }) => {
    if (BUILTIN_PROFILES.some((p) => p.id === params.id)) throw bad('builtin profile cannot be deleted', 400, 'BUILTIN');
    return ok(res, { deleted: store.deleteProfile(params.id) });
  });
  add('GET', '/profiles/active', ({ res }) => ok(res, { active: activeProfile(), profile: policy.profile(activeProfile()) }));
  add('POST', '/profiles/active', ({ res, body }) => {
    const id = body?.id ?? body?.profile;
    if (!id) throw bad('id is required');
    store.setActiveProfile(id);
    return ok(res, { active: id, profile: policy.profile(id) });
  });

  // ---- 路由 / 回退 / 配额 ----
  add('GET', '/routing', ({ res }) => ok(res, {
    active: activeProfile(), strategy: policy.profile(activeProfile()).strategy,
    stickyTtlMs: store.getSetting('routing.stickyTtlMs', 1800000), stickySessions: policy.stickyMap.size,
    fallback: store.getSetting('fallback.chain', []), fallbackEnabled: store.getSetting('fallback.enabled', true),
    modelGroups: store.getSetting('model_groups', {}),
    autoModels: Object.entries(AUTO_MODELS).map(([id, v]) => ({ id, strategy: v.strategy, name: v.name, desc: v.desc })),
    strategies: STRATEGIES,
    preferences: policy.preferences ? policy.preferences() : [],
    leaderboard: leaderboard ? leaderboard.summary() : null,
    unknownModel: store.getSetting('unknown_model', settings.unknownModel ?? 'auto'),
  }));
  add('GET', '/model-preferences', ({ res }) => {
    const preferences = store.getSetting('model_preferences', []);
    const local = [];
    for (const [pid, p] of Object.entries(providers)) for (const m of p.models ?? []) local.push({ provider: pid, model: m });
    const resolved = preferences.map((item) => {
      const pattern = typeof item === 'string' ? item : item.pattern;
      const norm = String(pattern ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const hits = local.filter((x) => x.model.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(norm) || x.provider.includes(norm));
      return { pattern, note: typeof item === 'object' ? item.note ?? '' : '', hits: hits.slice(0, 8) };
    });
    return ok(res, { preferences, resolved });
  });
  add('PUT', '/model-preferences', ({ res, body }) => {
    const raw = Array.isArray(body?.preferences) ? body.preferences : Array.isArray(body) ? body : null;
    if (!raw) throw bad('preferences must be an array');
    if (raw.length > 50) throw bad('too many preferences (max 50)');
    const cleaned = [];
    for (const item of raw) {
      const pattern = typeof item === 'string' ? item : item?.pattern;
      if (!pattern || !String(pattern).trim()) continue;
      cleaned.push({ pattern: String(pattern).trim().slice(0, 120), note: String(item?.note ?? '').slice(0, 120) });
    }
    store.setSetting('model_preferences', cleaned);
    return ok(res, { preferences: cleaned, activeStrategy: policy.profile(activeProfile()).strategy });
  });
  add('GET', '/leaderboard', ({ res, url }) => {
    if (!leaderboard) throw bad('leaderboard unavailable', 503, 'LEADERBOARD_DISABLED');
    const rows = leaderboard.list({ limit: Number(url.searchParams.get('limit') ?? 100) });
    const matched = [];
    for (const [pid, p] of Object.entries(providers)) {
      for (const m of p.models ?? []) {
        const hit = leaderboard.detailFor(m);
        if (hit) matched.push({ provider: pid, model: m, score: hit.score, leaderboard: hit.id });
      }
    }
    matched.sort((a, b) => b.score - a.score);
    return ok(res, { ...leaderboard.summary(), status: ctx.leaderboardStatus ? ctx.leaderboardStatus() : null, rows, matched: matched.slice(0, 50) });
  });
  add('POST', '/leaderboard/refresh', async ({ res, body }) => {
    if (!leaderboard) throw bad('leaderboard unavailable', 503, 'LEADERBOARD_DISABLED');
    try {
      const out = ctx.refreshLeaderboard
        ? await ctx.refreshLeaderboard({ reason: 'manual', url: body?.url, items: body?.items })
        : await leaderboard.refresh({ url: body?.url, items: body?.items });
      return ok(res, { ...out, status: ctx.leaderboardStatus ? ctx.leaderboardStatus() : null, rows: leaderboard.list({ limit: 20 }) });
    } catch (e) {
      throw bad(e.message, 502, 'LEADERBOARD_FAILED');
    }
  });
  add('DELETE', '/leaderboard', ({ res }) => {
    if (!leaderboard) throw bad('leaderboard unavailable', 503, 'LEADERBOARD_DISABLED');
    store.replaceModelScores([]);
    store.setSetting('leaderboard_meta', null);
    leaderboard.load();
    return ok(res, { cleared: true });
  });
  add('PUT', '/routing', ({ res, body }) => {
    if (body.profile) store.setActiveProfile(body.profile);
    if (body.strategy) store.setSetting('routing.strategy', body.strategy);
    if (body.stickyTtlMs != null) store.setSetting('routing.stickyTtlMs', Math.max(0, num(body.stickyTtlMs, 1800000)));
    if (body.fallback != null) store.setSetting('fallback.chain', Array.isArray(body.fallback) ? body.fallback : []);
    if (body.fallbackEnabled != null) store.setSetting('fallback.enabled', !!body.fallbackEnabled);
    if (body.modelGroups != null) store.setSetting('model_groups', body.modelGroups);
    if (body.unknownModel === 'reject' || body.unknownModel === 'auto') store.setSetting('unknown_model', body.unknownModel);
    return ok(res, { routing: { active: activeProfile(), fallback: store.getSetting('fallback.chain', []), modelGroups: store.getSetting('model_groups', {}), unknownModel: store.getSetting('unknown_model', settings.unknownModel ?? 'auto') } });
  });
  add('GET', '/fallback', ({ res }) => ok(res, { chain: store.getSetting('fallback.chain', []), enabled: store.getSetting('fallback.enabled', true) }));
  add('PUT', '/fallback', ({ res, body }) => {
    if (Array.isArray(body?.chain)) store.setSetting('fallback.chain', body.chain);
    if (body?.enabled != null) store.setSetting('fallback.enabled', !!body.enabled);
    return ok(res, { chain: store.getSetting('fallback.chain', []), enabled: store.getSetting('fallback.enabled', true) });
  });
  add('GET', '/quota-forecast', ({ res }) => ok(res, { providers: policy.quotaForecast(), generatedAt: Date.now() }));
  add('GET', '/penalty-inspector', ({ res }) => ok(res, {
    cooldowns: router.cooldownsView?.() ?? [], attempts: store.attemptsSummary(Date.now() - 3600000, 50),
    keys: vault.list().filter((k) => k.cooldownSeconds > 0),
  }));
  add('DELETE', '/penalty-inspector', ({ res, url }) => {
    const pid = url.searchParams.get('provider');
    if (pid) { if (router.cooldowns?.delete) router.cooldowns.delete(pid); else router.setCooldown?.(pid, 0); }
    else { router.cooldowns?.clear?.(); policy.clearSticky(); }
    for (const k of vault.list(pid || null)) vault.update(k.id, { resetCooldown: true });
    return ok(res, { cleared: true, provider: pid ?? 'all' });
  });
  add('GET', '/token-usage', ({ res, url }) => {
    const since = Number(url.searchParams.get('since') ?? new Date().setHours(0, 0, 0, 0));
    return ok(res, { providers: ledger.usageByProvider(since), models: ledger.modelUsage(since, 30) });
  });
  add('GET', '/rate-limit-usage', ({ res }) => ok(res, {
    providers: store.attemptsSummary(Date.now() - 60000, 100),
    caps: Object.fromEntries(Object.keys(providers).map((p) => [p, policy.capState(p)])),
  }));
  add('GET', '/model-groups', ({ res }) => ok(res, { groups: store.getSetting('model_groups', {}) }));
  add('PUT', '/model-groups', ({ res, body }) => {
    if (!body || typeof body !== 'object') throw bad('groups object is required');
    store.setSetting('model_groups', body.groups ?? body);
    return ok(res, { groups: store.getSetting('model_groups', {}) });
  });

  // ---- 分析 ----
  const sinceOf = (url, defDays = 7) => Number(url.searchParams.get('since') ?? (Date.now() - defDays * 86400000));
  add('GET', '/analytics/summary', ({ res, url }) => {
    const since = sinceOf(url);
    return ok(res, { since, stats: ledger.stats(since), cache: cache.stats(), attempts: store.attemptsSummary(since, 100), daily: ledger.dailyUsage(Number(url.searchParams.get('days') ?? 7)) });
  });
  add('GET', '/analytics/by-model', ({ res, url }) => ok(res, { models: ledger.modelUsage(sinceOf(url), 50) }));
  add('GET', '/analytics/by-platform', ({ res, url }) => ok(res, { providers: ledger.usageByProvider(sinceOf(url)) }));
  add('GET', '/analytics/by-client', ({ res, url }) => ok(res, { clients: store.groupBy(sinceOf(url), 'client') }));
  add('GET', '/analytics/by-key', ({ res, url }) => ok(res, { keys: store.groupBy(sinceOf(url), 'key_id_ext') }));
  add('GET', '/analytics/timeline', ({ res, url }) => ok(res, { timeline: store.timeline(sinceOf(url), 'hour') }));
  add('GET', '/analytics/error-distribution', ({ res, url }) => ok(res, { errors: store.errorDistribution(sinceOf(url)) }));
  add('GET', '/analytics/errors', ({ res, url }) => ok(res, { errors: store.recentErrors(sinceOf(url), Number(url.searchParams.get('limit') ?? 50)) }));
  add('GET', '/analytics/requests', ({ res, url }) => ok(res, { requests: store.searchRequests({ q: url.searchParams.get('q') ?? '', since: sinceOf(url), limit: Number(url.searchParams.get('limit') ?? 100) }) }));
  add('GET', '/analytics/requests/:id', ({ res, params }) => {
    const row = ledger.getRequest(Number(params.id));
    return row ? ok(res, { request: row, attempts: store.attemptsFor(row.request_id) }) : ok(res, { error: { message: 'not found' } }, 404);
  });

  // ---- 日志 ----
  add('GET', '/logs', ({ res, url }) => ok(res, { logs: ledger.recent(Math.min(num(url.searchParams.get('limit'), 50), 500), url.searchParams.get('keyId')) }));
  add('POST', '/logs/clear', ({ res }) => { ledger.db.exec('DELETE FROM requests'); return ok(res, { cleared: true }); });
  add('GET', '/logs/:id/trace', ({ res, params }) => {
    const row = ledger.getRequest(Number(params.id));
    if (!row) return ok(res, { error: { message: 'request not found', code: 'NOT_FOUND' } }, 404);
    const attempts = store.attemptsFor(row.request_id);
    const providers = [...new Set(attempts.map((a) => a.provider).filter(Boolean))];
    return ok(res, { request: row, attempts, summary: { attempts: attempts.length, providers, keys: [...new Set(attempts.map((a) => a.key_id).filter(Boolean))] } });
  });

  // ---- 缓存 / 压缩 ----
  add('GET', '/cache/stats', ({ res }) => ok(res, { stats: cache.stats(), config: store.getSetting('cache.config', null) }));
  add('PUT', '/cache/config', ({ res, body }) => { store.setSetting('cache.config', body ?? {}); return ok(res, { config: store.getSetting('cache.config', {}) }); });
  add('DELETE', '/cache', ({ res }) => ok(res, { cleared: cache.clear?.() ?? 0 }));
  add('GET', '/compression/stats', ({ res }) => ok(res, { config: getCompressionConfig(store), requests: ledger.stats(0).n }));
  add('PUT', '/compression/config', ({ res, body }) => ok(res, { config: setCompressionConfig(store, body ?? {}) }));
  add('POST', '/compression/preview', ({ res, body }) => {
    const cfg = { ...getCompressionConfig(store), ...(body?.config ?? {}), enabled: true };
    const out = compressMessages(body?.messages ?? [], cfg);
    return ok(res, { stats: out.stats, messages: body?.preview === false ? undefined : out.messages });
  });

  // ---- 备份 ----
  add('GET', '/backups/tables', ({ res }) => ok(res, { tables: BACKUP_TABLES }));
  add('GET', '/backups/schedule', ({ res }) => ok(res, { schedule: backupSchedule(store) }));
  add('PUT', '/backups/schedule', ({ res, body }) => ok(res, { schedule: setBackupSchedule(store, body ?? {}) }));
  add('GET', '/backups', ({ res }) => ok(res, { backups: listBackupFiles(dataDir), rows: store.listBackups() }));
  add('POST', '/backups', ({ res, body }) => {
    const meta = createBackup(ledger.db, { dataDir, label: body?.label ?? 'manual', keep: backupSchedule(store).keep, store });
    store.setSetting('backup.last', meta);
    return ok(res, { backup: meta }, 201);
  });
  add('GET', '/backups/:id/download', ({ res, params }) => {
    const file = resolveBackupFile(dataDir, params.id);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="' + path.basename(file) + '"' });
    res.end(fs.readFileSync(file));
    return true;
  });
  add('POST', '/backups/:id/restore', ({ res, params }) => ok(res, { result: restoreBackup(ledger.db, resolveBackupFile(dataDir, params.id)) }));
  add('DELETE', '/backups/:id', ({ res, params }) => {
    const file = resolveBackupFile(dataDir, params.id);
    fs.unlinkSync(file);
    try { fs.unlinkSync(file.replace(/\.db$/, '.json')); } catch {}
    store.db.prepare('DELETE FROM backups WHERE file = ?').run(path.basename(file));
    return ok(res, { deleted: true });
  });

  // ---- URL 令牌 ----
  add('GET', '/url-tokens', ({ res }) => ok(res, { tokens: store.listUrlTokens() }));
  add('POST', '/url-tokens', ({ res, body }) => {
    const token = 'ut_' + crypto.randomBytes(18).toString('base64url');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const id = 'ut_' + crypto.randomBytes(6).toString('hex');
    const row = store.insertUrlToken({ id, name: body?.name ?? 'token', hash, expires: body?.expires ?? null });
    return ok(res, { token, id, name: body?.name ?? 'token', expires: body?.expires ?? null, row }, 201);
  });
  add('DELETE', '/url-tokens/:id', ({ res, params }) => ok(res, { deleted: store.deleteUrlToken(params.id) }));

  // ---- 客户端档案 ----
  add('GET', '/client-profiles', ({ res }) => ok(res, { clients: store.listClients() }));
  add('POST', '/client-profiles', ({ res, body }) => ok(res, { client: store.saveClient(body ?? {}) }, 201));
  add('PATCH', '/client-profiles/:id', ({ res, params, body }) => ok(res, { client: store.saveClient({ ...body, id: params.id }) }));
  add('POST', '/client-profiles/:id/rotate', ({ res, params }) => {
    const c = store.listClients().find((x) => x.id === params.id);
    if (!c) throw bad('client not found', 404, 'NOT_FOUND');
    return ok(res, { client: store.saveClient({ ...c, token: 'cp_' + crypto.randomBytes(16).toString('base64url') }) });
  });
  add('DELETE', '/client-profiles/:id', ({ res, params }) => ok(res, { deleted: store.deleteClient(params.id) }));

  // ---- 会话 ----
  add('GET', '/conversations', ({ res, url }) => ok(res, { conversations: store.listConversations(num(url.searchParams.get('limit'), 50)) }));
  add('GET', '/conversations/:id', ({ res, params }) => { const c = store.getConversation(params.id); return c ? ok(res, { conversation: c }) : ok(res, { error: { message: 'not found' } }, 404); });
  add('POST', '/conversations', ({ res, body }) => ok(res, { conversation: store.saveConversation(body ?? {}) }, 201));
  add('PUT', '/conversations/:id', ({ res, params, body }) => ok(res, { conversation: store.saveConversation({ ...body, id: params.id }) }));
  add('DELETE', '/conversations/:id', ({ res, params }) => ok(res, { deleted: store.deleteConversation(params.id) }));

  // ---- 设置 ----
  add('GET', '/settings', ({ res }) => ok(res, { settings: store.allSettings(), compression: getCompressionConfig(store), backup: backupSchedule(store) }));
  add('GET', '/settings/:key', ({ res, params }) => {
    if (!SETTING_KEYS.has(params.key)) throw bad('unknown setting', 404, 'NOT_FOUND');
    return ok(res, { key: params.key, value: store.getSetting(params.key, null) });
  });
  add('PUT', '/settings/:key', ({ res, params, body }) => {
    if (!SETTING_KEYS.has(params.key)) throw bad('unknown setting', 404, 'NOT_FOUND');
    const value = body?.value !== undefined ? body.value : body;
    store.setSetting(params.key, value);
    return ok(res, { key: params.key, value: store.getSetting(params.key, null) });
  });

  add('GET', '/guardrails', ({ res }) => ok(res, { config: getGuardrails(store), summary: guardrailSummary(getGuardrails(store)) }));
  add('PUT', '/guardrails', ({ res, body }) => {
    const cfg = setGuardrails(store, body ?? {});
    return ok(res, { config: cfg, summary: guardrailSummary(cfg) });
  });

  // ---- 模型目录 ----
  add('GET', '/models', ({ res }) => ok(res, {
    object: 'list',
    data: [
      ...Object.entries(AUTO_MODELS).map(([id, v]) => ({ id, object: 'model', owned_by: 'omnigate', meta: { auto: true, strategy: v.strategy, label: v.name, description: v.desc } })),
      ...buildModelCards({ providers, aliases, catalog }),
    ],
    custom: store.getSetting('custom_models', {}),
  }));
  add('POST', '/models', ({ res, body }) => {
    if (!body?.id) throw bad('id is required');
    const custom = store.getSetting('custom_models', {});
    custom[body.id] = { provider: body.provider ?? null, upstream: body.upstream ?? body.id, contextLength: body.contextLength ?? null, note: body.note ?? '' };
    store.setSetting('custom_models', custom);
    return ok(res, { model: { id: body.id, ...custom[body.id] } }, 201);
  });
  add('PATCH', '/models/:id', ({ res, params, body }) => {
    const custom = store.getSetting('custom_models', {});
    custom[params.id] = { ...(custom[params.id] ?? {}), ...(body ?? {}) };
    store.setSetting('custom_models', custom);
    return ok(res, { model: { id: params.id, ...custom[params.id] } });
  });
  add('DELETE', '/models/:id', ({ res, params }) => {
    const custom = store.getSetting('custom_models', {});
    const existed = !!custom[params.id];
    delete custom[params.id];
    store.setSetting('custom_models', custom);
    return ok(res, { deleted: existed });
  });

  // ---- 平台 ----
  add('GET', '/providers', ({ res }) => ok(res, {
    providers: Object.entries(providers).map(([id, p]) => ({
      id, name: p.name ?? id, protocol: p.protocol ?? 'openai', enabled: p.enabled !== false, keyless: !!p.keyless,
      models: p.models ?? [], limits: p.limits ?? {}, state: policy.capState(id), keys: vault.summary()[id] ?? null,
    })),
  }));
  add('PUT', '/providers/:id/limits', ({ res, params, body }) => {
    const p = providers[params.id];
    if (!p) throw bad('provider not found', 404, 'NOT_FOUND');
    p.limits = { ...(p.limits ?? {}), ...(body ?? {}) };
    for (const k of Object.keys(p.limits)) if (p.limits[k] == null || p.limits[k] === '') delete p.limits[k];
    if (ctx.persistProviders) ctx.persistProviders();
    return ok(res, { provider: { id: params.id, limits: p.limits } });
  });
  add('PUT', '/providers/:id', ({ res, params, body }) => {
    const p = providers[params.id];
    if (!p) throw bad('provider not found', 404, 'NOT_FOUND');
    for (const k of ['enabled', 'priority', 'weight', 'baseUrl', 'timeoutMs', 'keyless', 'protocol']) if (body?.[k] !== undefined) p[k] = body[k];
    if (body?.limits) p.limits = body.limits;
    if (ctx.persistProviders) ctx.persistProviders();
    if (ctx.rebuild) ctx.rebuild();
    return ok(res, { provider: { id: params.id, enabled: p.enabled, priority: p.priority, limits: p.limits ?? {} } });
  });

  // ---- 免费节点（免登录直连） ----
  const fnApi = () => { if (!ctx.freeNodes) throw bad('free nodes not available', 501, 'NOT_IMPLEMENTED'); return ctx.freeNodes; };
  // 免费节点对外一律脱敏：apiKey 只写不读，只回传 hasKey。
  const publicFreeNode = (n) => { if (!n) return n; const { apiKey, ...rest } = n; return { ...rest, hasKey: !!apiKey }; };
  const publicNodes = (list) => (Array.isArray(list) ? list.map(publicFreeNode) : list);
  const freeEnabled = () => store.getSetting('free_nodes_enabled', settings.freeNodes?.enabled === true) === true;
  const freeSources = () => store.getSetting('free_node_sources', settings.freeNodes?.sources ?? []);
  const probeInterval = () => Math.min(1440, Math.max(1, Number(store.getSetting('free_nodes_probe_interval_min', settings.freeNodes?.probeIntervalMin ?? 15)) || 15));
  const probeMeta = () => {
    const lastProbe = store.getSetting('free_nodes_last_probe', null);
    const intervalMin = probeInterval();
    const lastAt = Number(lastProbe?.at) || 0;
    return {
      intervalMin,
      lastProbe,
      nextProbe: lastAt ? lastAt + intervalMin * 60_000 : 0,
      scheduler: ctx.freeProbeState?.() ?? null,
    };
  };
  add('GET', '/free-nodes', ({ res }) => {
    const fn = fnApi();
    return ok(res, {
      ...fn.summary(), ...probeMeta(), enabled: freeEnabled(), sources: freeSources(),
      autoProbe: store.getSetting('free_nodes_auto_probe', true), nodes: publicNodes(fn.list()),
      presets: FREE_PROVIDER_PRESETS.map((p) => ({ id: p.id, name: p.name, category: p.category, baseUrl: p.baseUrl, quota: p.quota, signup: p.signup, models: (p.models ?? []).length, requiresAccountId: !!p.requiresAccountId })),
      discovery: { lastRun: store.getSetting('free_nodes_discovery_last', null), ...discoveryDefaults() },
    });
  });
  add('GET', '/free-nodes/discovery', ({ res }) => ok(res, {
    ...discoveryDefaults(),
    lastRun: store.getSetting('free_nodes_discovery_last', null),
    existing: fnApi().list().length,
  }));
  add('POST', '/free-nodes/discover', async ({ res, body }) => {
    const fn = fnApi();
    const out = await discoverFreeNodes({
      freeNodes: fn,
      sources: Array.isArray(body?.sources) && body.sources.length ? body.sources : null,
      query: typeof body?.query === 'string' ? body.query : '',
      maxProbe: body?.maxProbe,
      concurrency: body?.concurrency,
      autoAdd: body?.autoAdd !== false,
      includeNeedsKey: body?.includeNeedsKey !== false,
      allowPrivate: body?.allowPrivate === true,
      includeCatalog: body?.includeCatalog !== false,
      search: body?.search !== false,
    });
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { ...out, nodes: publicNodes(out?.nodes), merged, enabled: freeEnabled(), ...probeMeta() });
  });
  add('GET', '/free-nodes/presets', ({ res }) => ok(res, { presets: FREE_PROVIDER_PRESETS, updatedAt: '2026-11-24' }));
  add('GET', '/free-nodes/settings', ({ res }) => ok(res, { enabled: freeEnabled(), sources: freeSources(), autoProbe: store.getSetting('free_nodes_auto_probe', true), ...probeMeta() }));
  add('PUT', '/free-nodes/settings', ({ res, body }) => {
    if (body?.enabled !== undefined) store.setSetting('free_nodes_enabled', !!body.enabled);
    if (body?.autoProbe !== undefined) store.setSetting('free_nodes_auto_probe', !!body.autoProbe);
    if (body?.sources !== undefined) store.setSetting('free_node_sources', Array.isArray(body.sources) ? body.sources : []);
    if (body?.intervalMin !== undefined) {
      const raw = Number(body.intervalMin);
      const min = Number.isFinite(raw) ? Math.min(1440, Math.max(1, raw)) : 15;
      store.setSetting('free_nodes_probe_interval_min', min);
    }
    ctx.rescheduleFreeProbes?.();
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { enabled: freeEnabled(), sources: freeSources(), autoProbe: store.getSetting('free_nodes_auto_probe', true), ...probeMeta(), merged });
  });
  add('POST', '/free-nodes/refresh', async ({ res, body }) => {
    const fn = fnApi();
    const out = ctx.refreshFreeNodes
      ? await ctx.refreshFreeNodes({ sources: body?.sources ?? freeSources(), force: true })
      : await fn.refresh({ sources: body?.sources ?? freeSources(), probe: body?.probe !== false });
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { ...out, nodes: publicNodes(out?.nodes), ...probeMeta(), enabled: freeEnabled(), merged });
  });
  add('POST', '/free-nodes', async ({ res, body }) => {
    const fn = fnApi();
    let payload = body ?? {};
    if (payload.presetId) {
      const preset = getPreset(payload.presetId);
      if (!preset) throw bad('preset not found', 404, 'PRESET_NOT_FOUND');
      payload = { ...presetNode(preset, { apiKey: payload.apiKey, accountId: payload.accountId }), ...(payload.overrides ?? {}) };
    }
    const node = fn.add(payload);
    if (body?.probe !== false) { try { await fn.probeNode(node); } catch {} }
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { node: publicFreeNode(fn.list().find((n) => n.id === node.id) ?? node), merged }, 201);
  });
  add('POST', '/free-nodes/:id/probe', async ({ res, params }) => {
    const fn = fnApi();
    const node = await fn.probeNode(params.id);
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { node: publicFreeNode(node), merged });
  });
  add('PUT', '/free-nodes/:id', ({ res, params, body }) => {
    const fn = fnApi();
    const existing = fn.list().find((n) => n.id === params.id);
    if (!existing) throw bad('free node not found', 404, 'NOT_FOUND');
    if (body?.enabled !== undefined) fn.setEnabled(params.id, !!body.enabled);
    const patch = {};
    for (const k of ['name', 'baseUrl', 'protocol', 'chatPath', 'modelsUrl', 'keyless', 'apiKey']) if (body?.[k] !== undefined) patch[k] = body[k];
    if (body?.weight !== undefined) patch.weight = Math.min(10, Math.max(1, Number(body.weight) || 1));
    if (body?.meta !== undefined) patch.meta = body.meta && typeof body.meta === 'object' ? body.meta : {};
    if (body?.models !== undefined) patch.models = Array.isArray(body.models) ? body.models : String(body.models).split(',').map((s) => s.trim()).filter(Boolean);
    if (Object.keys(patch).length) fn.update(params.id, patch);
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { node: publicFreeNode(fn.list().find((n) => n.id === params.id)), merged });
  });
  add('DELETE', '/free-nodes/:id', ({ res, params }) => {
    const fn = fnApi();
    if (!fn.remove(params.id)) throw bad('free node not found', 404, 'NOT_FOUND');
    const merged = ctx.syncFreeNodes?.() ?? [];
    return ok(res, { removed: params.id, merged });
  });
  // ---- 健康 / 用量 ----
  add('GET', '/health', ({ res }) => ok(res, {
    ok: true, uptime: Math.floor(process.uptime()), providers: Object.keys(providers).length,
    profiles: policy.profiles().length, keys: vault.list().length,
    cooldowns: (router.cooldownsView?.() ?? []).length, db: store.dbStats?.() ?? null,
  }));
  add('POST', '/health/check-all', ({ res }) => {
    const rows = Object.entries(providers).map(([id, p]) => ({ provider: id, enabled: p.enabled !== false, models: (p.models ?? []).length, state: policy.capState(id), keys: vault.summary()[id] ?? null }));
    return ok(res, { checkedAt: Date.now(), providers: rows });
  });
  add('POST', '/health/probe-models', ({ res }) => ok(res, { models: Object.values(providers).flatMap((p) => p.models ?? []).length, providers: Object.keys(providers).length }));
  add('GET', '/usage', ({ res, url }) => ok(res, usageReport({ ledger, days: num(url.searchParams.get('days'), 30) })));

  add('GET', '/decisions/models', ({ res }) => ok(res, { models: store.getSetting('decision.models', []), enabled: store.getSetting('decision.enabled', false) }));
  add('POST', '/decisions/try', ({ res, body }) => ok(res, { preview: localRerank({ query: String(body?.query ?? ''), documents: (body?.candidates ?? []).map((c) => ({ text: String(c) })) }) }));

  const handleAdmin = async function handleAdmin(req, res, url) {
    let p = url.pathname;
    if (p.startsWith('/admin/api/v2')) p = p.slice('/admin/api/v2'.length) || '/';
    else if (p === '/api' || p.startsWith('/api/')) p = p.slice('/api'.length) || '/';
    else return false;
    p = p.replace(/\/$/, '') || '/';
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    let body = null;
    if (method !== 'GET' && method !== 'DELETE') {
      const raw = await ctx.readBody(req);
      if (raw) { try { body = JSON.parse(raw); } catch { throw bad('invalid JSON body'); } }
    }
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(p);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      await r.fn({ req, res, url, body, params });
      return true;
    }
    return false;
  };
  handleAdmin.routes = routes.map((r) => ({ method: r.method, pattern: r.source, params: r.keys }));
  return handleAdmin;
}