// v0.4 数据层：多 Key 池、尝试流水、路由档案、URL 令牌、设置 KV、客户端档案、会话、备份
// 复用 Ledger 的 DatabaseSync 连接（同一个 WAL 库，避免多连接写冲突）
import crypto from 'node:crypto';

const MONTH = () => new Date().toISOString().slice(0, 7);

const DDL = [
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS provider_keys (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT,
    secret TEXT NOT NULL,
    hint TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    weight INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 100,
    keyless INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    last_used INTEGER,
    last_ok INTEGER,
    fail_count INTEGER NOT NULL DEFAULT 0,
    cooldown_until INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    quota_json TEXT,
    month TEXT,
    monthly_requests INTEGER NOT NULL DEFAULT 0,
    monthly_tokens INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pk_provider ON provider_keys(provider, enabled)`,
  `CREATE TABLE IF NOT EXISTS request_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT,
    ts INTEGER NOT NULL,
    provider TEXT,
    upstream_model TEXT,
    key_id TEXT,
    status TEXT,
    http_status INTEGER,
    latency_ms INTEGER,
    error TEXT,
    cooldown_until INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attempt_req ON request_attempts(request_id)`,
  `CREATE INDEX IF NOT EXISTS idx_attempt_ts ON request_attempts(ts)`,
  `CREATE TABLE IF NOT EXISTS routing_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    strategy TEXT,
    config_json TEXT NOT NULL,
    builtin INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS url_tokens (
    id TEXT PRIMARY KEY,
    name TEXT,
    hash TEXT UNIQUE NOT NULL,
    created INTEGER NOT NULL,
    last_used INTEGER,
    uses INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    expires INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS client_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT,
    model TEXT,
    messages TEXT NOT NULL,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS backups (
    id TEXT PRIMARY KEY,
    label TEXT,
    file TEXT NOT NULL,
    bytes INTEGER NOT NULL DEFAULT 0,
    meta TEXT,
    created INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS model_scores (
    id TEXT PRIMARY KEY,
    name TEXT,
    hf TEXT,
    score REAL NOT NULL,
    intelligence REAL,
    coding REAL,
    agentic REAL,
    context INTEGER,
    created INTEGER,
    source TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS free_nodes (
    id TEXT PRIMARY KEY,
    name TEXT,
    base_url TEXT NOT NULL,
    protocol TEXT NOT NULL DEFAULT 'openai',
    chat_path TEXT,
    models_url TEXT,
    models TEXT NOT NULL DEFAULT '[]',
    keyless INTEGER NOT NULL DEFAULT 1,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'unknown',
    latency_ms INTEGER,
    last_check INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    api_key TEXT,
    detail TEXT,
    created INTEGER NOT NULL
  )`,
];

function nowMs() { return Date.now(); }
function mapFreeNode(row) {
  return {
    id: row.id, name: row.name, baseUrl: row.base_url, protocol: row.protocol,
    chatPath: row.chat_path, modelsUrl: row.models_url,
    models: parseJson(row.models, []), keyless: !!row.keyless, source: row.source,
    status: row.status, latencyMs: row.latency_ms, lastCheck: row.last_check,
    enabled: !!row.enabled, apiKey: row.api_key, detail: row.detail, created: row.created,
    weight: Number(row.weight) || 1, meta: parseJson(row.meta, {}),
  };
}

function parseJson(text, fallback) {
  if (text == null) return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
}

export class Store {
  constructor(db) {
    this.db = db;
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    for (const sql of DDL) this.db.exec(sql);
    // requests 增列：客户端标识 / 任务类型 / 融合标记
    let cols = null;
    try { cols = new Set(this.db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name)); } catch { cols = null; }
    if (cols && cols.size) {
    for (const [name, type] of [['client', 'TEXT'], ['intent', 'TEXT'], ['task_type', 'TEXT'], ['fusion', 'INTEGER DEFAULT 0'], ['key_id_ext', 'TEXT']]) {
      if (!cols.has(name)) this.db.exec(`ALTER TABLE requests ADD COLUMN ${name} ${type}`);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_requests_client ON requests(client)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_requests_model ON requests(model)');
    }
    // free_nodes 增列：独立权重 / 扩展元数据（预设、额度、注册地址）
    let fcols = null;
    try { fcols = new Set(this.db.prepare('PRAGMA table_info(free_nodes)').all().map((c) => c.name)); } catch { fcols = null; }
    if (fcols && fcols.size) {
      for (const [name, type] of [['weight', 'INTEGER NOT NULL DEFAULT 1'], ['meta', 'TEXT']]) {
        if (!fcols.has(name)) this.db.exec(`ALTER TABLE free_nodes ADD COLUMN ${name} ${type}`);
      }
    }
    this.db.exec("INSERT OR IGNORE INTO schema_meta(key,value) VALUES('schema','3')");
    this._settingsCache = new Map();
  }

  // ---------- 设置 KV ----------
  getSetting(key, fallback = null) {
    if (this._settingsCache.has(key)) return this._settingsCache.get(key);
    const row = this.db.prepare('SELECT value FROM settings_kv WHERE key = ?').get(key);
    const val = row ? parseJson(row.value, fallback) : fallback;
    this._settingsCache.set(key, val);
    return val;
  }

  setSetting(key, value) {
    const text = JSON.stringify(value ?? null);
    this.db.prepare('INSERT INTO settings_kv(key,value,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated')
      .run(key, text, nowMs());
    this._settingsCache.set(key, value ?? null);
    return value;
  }

  allSettings() {
    const out = {};
    for (const row of this.db.prepare('SELECT key,value FROM settings_kv ORDER BY key').all()) out[row.key] = parseJson(row.value, null);
    return out;
  }

  // ---------- 尝试流水 ----------
  insertAttempt(a) {
    this.db.prepare(`INSERT INTO request_attempts(request_id,ts,provider,upstream_model,key_id,status,http_status,latency_ms,error,cooldown_until)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      a.requestId ?? null, a.ts ?? nowMs(), a.provider ?? null, a.upstreamModel ?? null, a.keyId ?? null,
      a.status ?? 'error', a.httpStatus ?? null, a.latencyMs ?? 0, a.error ?? null, a.cooldownUntil ?? null
    );
  }

  attemptsFor(requestId, limit = 30) {
    return this.db.prepare('SELECT * FROM request_attempts WHERE request_id = ? ORDER BY id ASC LIMIT ?').all(requestId, limit);
  }

  /** 最近 windowMs 内各平台尝试数（RPM 限流用） */
  attemptsSince(provider, sinceMs) {
    return this.db.prepare('SELECT COUNT(*) n FROM request_attempts WHERE provider = ? AND ts >= ?').get(provider, sinceMs)?.n ?? 0;
  }

  attemptsSummary(sinceMs, limit = 20) {
    return this.db.prepare(`SELECT provider, COUNT(*) n,
      SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END) errors,
      COALESCE(AVG(latency_ms),0) avg_latency
      FROM request_attempts WHERE ts >= ? GROUP BY provider ORDER BY n DESC LIMIT ?`).all(sinceMs, limit);
  }

  // ---------- 路由档案 ----------
  listProfiles() {
    return this.db.prepare('SELECT * FROM routing_profiles ORDER BY builtin DESC, created ASC').all().map((r) => ({
      id: r.id, name: r.name, strategy: r.strategy, builtin: !!r.builtin, created: r.created, updated: r.updated,
      config: parseJson(r.config_json, {}),
    }));
  }

  getProfile(id) {
    const r = this.db.prepare('SELECT * FROM routing_profiles WHERE id = ?').get(id);
    if (!r) return null;
    return { id: r.id, name: r.name, strategy: r.strategy, builtin: !!r.builtin, config: parseJson(r.config_json, {}) };
  }

  saveProfile(p) {
    const ts = nowMs();
    this.db.prepare(`INSERT INTO routing_profiles(id,name,strategy,config_json,builtin,created,updated)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, strategy=excluded.strategy,
      config_json=excluded.config_json, updated=excluded.updated`).run(
      p.id, p.name ?? p.id, p.strategy ?? null, JSON.stringify(p.config ?? {}), p.builtin ? 1 : 0, ts, ts
    );
    return this.getProfile(p.id);
  }

  deleteProfile(id) {
    return this.db.prepare('DELETE FROM routing_profiles WHERE id = ? AND builtin = 0').run(id).changes > 0;
  }

  activeProfile() {
    return this.getSetting('routing.activeProfile', 'balanced');
  }

  setActiveProfile(id) {
    this.setSetting('routing.activeProfile', id);
    return id;
  }

  // ---------- URL 令牌（推理入口免 header 鉴权） ----------
  insertUrlToken({ id, name, hash, expires = null }) {
    this.db.prepare('INSERT INTO url_tokens(id,name,hash,created,expires) VALUES(?,?,?,?,?)').run(id, name ?? 'token', hash, nowMs(), expires);
    return id;
  }

  findUrlTokenByHash(hash) {
    const r = this.db.prepare('SELECT * FROM url_tokens WHERE hash = ?').get(hash);
    if (!r || r.disabled) return null;
    if (r.expires && r.expires < nowMs()) return null;
    return r;
  }

  touchUrlToken(id) {
    this.db.prepare('UPDATE url_tokens SET uses = uses + 1, last_used = ? WHERE id = ?').run(nowMs(), id);
  }

  listUrlTokens() {
    return this.db.prepare('SELECT id,name,created,last_used,uses,disabled,expires FROM url_tokens ORDER BY created DESC').all();
  }

  deleteUrlToken(id) {
    return this.db.prepare('DELETE FROM url_tokens WHERE id = ?').run(id).changes > 0;
  }

  // ---------- 客户端档案 ----------
  listClients() {
    return this.db.prepare('SELECT * FROM client_profiles ORDER BY updated DESC').all().map((r) => ({ id: r.id, name: r.name, data: parseJson(r.data, {}), created: r.created, updated: r.updated }));
  }

  saveClient(c) {
    const ts = nowMs();
    this.db.prepare(`INSERT INTO client_profiles(id,name,data,created,updated) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, data=excluded.data, updated=excluded.updated`)
      .run(c.id, c.name ?? c.id, JSON.stringify(c.data ?? {}), ts, ts);
    return c.id;
  }

  deleteClient(id) { return this.db.prepare('DELETE FROM client_profiles WHERE id = ?').run(id).changes > 0; }

  // ---------- 会话（调试台历史） ----------
  listConversations(limit = 50) {
    return this.db.prepare('SELECT id,title,model,created,updated FROM conversations ORDER BY updated DESC LIMIT ?').all(limit);
  }

  getConversation(id) {
    const r = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    return r ? { ...r, messages: parseJson(r.messages, []) } : null;
  }

  saveConversation(c) {
    const ts = nowMs();
    this.db.prepare(`INSERT INTO conversations(id,title,model,messages,created,updated) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, model=excluded.model, messages=excluded.messages, updated=excluded.updated`)
      .run(c.id, c.title ?? 'untitled', c.model ?? null, JSON.stringify(c.messages ?? []), ts, ts);
    return c.id;
  }

  deleteConversation(id) { return this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id).changes > 0; }

  // ---------- 模型评测排行 ----------
  // ---------- 免费节点（免登录 keyless / 本地推理 / 自定义来源） ----------
  saveFreeNode(row) {
    const id = String(row.id);
    const prev = this.getFreeNode(id);
    const models = Array.isArray(row.models) ? row.models : (prev?.models ?? []);
    this.db.prepare(`INSERT OR REPLACE INTO free_nodes
      (id,name,base_url,protocol,chat_path,models_url,models,keyless,source,status,latency_ms,last_check,enabled,api_key,detail,created,weight,meta)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id,
      row.name ?? prev?.name ?? id,
      String(row.baseUrl || row.base_url || prev?.baseUrl || ''),
      row.protocol || prev?.protocol || 'openai',
      row.chatPath ?? row.chat_path ?? prev?.chatPath ?? null,
      row.modelsUrl ?? row.models_url ?? prev?.modelsUrl ?? null,
      JSON.stringify(models),
      (row.keyless ?? prev?.keyless ?? true) ? 1 : 0,
      row.source ?? prev?.source ?? 'custom',
      row.status ?? prev?.status ?? 'unknown',
      row.latencyMs ?? row.latency_ms ?? prev?.latencyMs ?? null,
      row.lastCheck ?? row.last_check ?? prev?.lastCheck ?? null,
      (row.enabled ?? prev?.enabled ?? 1) ? 1 : 0,
      row.apiKey ?? row.api_key ?? prev?.apiKey ?? null,
      row.detail ?? prev?.detail ?? null,
      prev?.created ?? Date.now(),
      Math.min(10, Math.max(1, Number(row.weight ?? prev?.weight ?? 1) || 1)),
      JSON.stringify(row.meta !== undefined ? row.meta : (prev?.meta ?? {})),
    );
    return this.getFreeNode(id);
  }

  getFreeNode(id) {
    const row = this.db.prepare('SELECT * FROM free_nodes WHERE id = ?').get(String(id));
    return row ? mapFreeNode(row) : null;
  }

  listFreeNodes() {
    return this.db.prepare('SELECT * FROM free_nodes ORDER BY created ASC').all().map(mapFreeNode);
  }

  removeFreeNode(id) {
    return this.db.prepare('DELETE FROM free_nodes WHERE id = ?').run(String(id)).changes > 0;
  }

  replaceModelScores(rows) {
    const list = Array.isArray(rows) ? rows : [];
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM model_scores');
      const stmt = this.db.prepare(`INSERT OR REPLACE INTO model_scores
        (id,name,hf,score,intelligence,coding,agentic,context,created,source,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      for (const r of list) {
        stmt.run(r.id, r.name ?? r.id, r.hf ?? null, r.score, r.intelligence ?? null, r.coding ?? null,
          r.agentic ?? null, r.context ?? null, r.created ?? 0, r.source ?? 'manual', r.updatedAt ?? nowMs());
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return list.length;
  }

  listModelScores() {
    return this.db.prepare('SELECT * FROM model_scores ORDER BY score DESC').all().map((r) => ({
      id: r.id, name: r.name, hf: r.hf, score: r.score, intelligence: r.intelligence,
      coding: r.coding, agentic: r.agentic, context: r.context, created: r.created,
      source: r.source, updatedAt: r.updated_at,
    }));
  }

  // ---------- 备份登记 ----------
  insertBackup(b) {
    this.db.prepare('INSERT INTO backups(id,label,file,bytes,meta,created) VALUES(?,?,?,?,?,?)')
      .run(b.id, b.label ?? '', b.file, b.bytes ?? 0, JSON.stringify(b.meta ?? {}), nowMs());
    return b.id;
  }

  listBackups() {
    return this.db.prepare('SELECT * FROM backups ORDER BY created DESC').all().map((r) => ({ ...r, meta: parseJson(r.meta, {}) }));
  }

  getBackup(id) { return this.db.prepare('SELECT * FROM backups WHERE id = ?').get(id) ?? null; }

  deleteBackup(id) { return this.db.prepare('DELETE FROM backups WHERE id = ?').run(id).changes > 0; }

  // ---------- 分析查询 ----------
  summary(sinceMs = 0) {
    const row = this.db.prepare(`SELECT COUNT(*) requests,
      COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output,
      COALESCE(SUM(cached_tokens),0) cached, COALESCE(SUM(cost_usd),0) cost,
      COALESCE(AVG(latency_ms),0) avgLatency,
      COALESCE(SUM(CASE WHEN status NOT IN ('ok','cache_hit') THEN 1 ELSE 0 END),0) errors,
      COUNT(DISTINCT model) models, COUNT(DISTINCT provider) providers, COUNT(DISTINCT key_id) keys,
      COUNT(DISTINCT client) clients
      FROM requests WHERE ts >= ?`).get(sinceMs);
    const byStatus = this.db.prepare('SELECT status, COUNT(*) n FROM requests WHERE ts >= ? GROUP BY status ORDER BY n DESC').all(sinceMs);
    return { ...row, byStatus };
  }

  groupBy(sinceMs, field, limit = 20) {
    const allowed = new Set(['model', 'provider', 'key_id', 'key_id_ext', 'client', 'protocol_in', 'strategy', 'intent']);
    if (!allowed.has(field)) throw new Error('bad group field: ' + field);
    const col = field === 'key_id' ? 'key_id_ext' : field;
    return this.db.prepare(`SELECT COALESCE(${field},'(unknown)') name, COUNT(*) requests,
      COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output,
      COALESCE(SUM(cost_usd),0) cost, COALESCE(AVG(latency_ms),0) avgLatency,
      COALESCE(SUM(CASE WHEN status NOT IN ('ok','cache_hit') THEN 1 ELSE 0 END),0) errors
      FROM requests WHERE ts >= ? GROUP BY name ORDER BY requests DESC LIMIT ?`).all(sinceMs, limit);
  }

  timeline(sinceMs, bucket = 'hour', limit = 200) {
    const fmt = bucket === 'day' ? '%Y-%m-%d' : bucket === 'minute' ? '%Y-%m-%d %H:%M' : '%Y-%m-%d %H';
    return this.db.prepare(`SELECT strftime('${fmt}', ts/1000, 'unixepoch', 'localtime') bucket, COUNT(*) requests,
      COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output,
      COALESCE(SUM(cost_usd),0) cost, COALESCE(AVG(latency_ms),0) avgLatency,
      COALESCE(SUM(CASE WHEN status NOT IN ('ok','cache_hit') THEN 1 ELSE 0 END),0) errors
      FROM requests WHERE ts >= ? GROUP BY bucket ORDER BY bucket ASC LIMIT ?`).all(sinceMs, limit);
  }

  errorDistribution(sinceMs) {
    return this.db.prepare(`SELECT COALESCE(http_status, 0) status, COUNT(*) n, COALESCE(SUBSTR(error,1,160),'') sample
      FROM requests WHERE ts >= ? AND status NOT IN ('ok','cache_hit') GROUP BY status ORDER BY n DESC LIMIT 20`).all(sinceMs);
  }

  recentErrors(sinceMs, limit = 50) {
    return this.db.prepare(`SELECT id, ts, request_id, model, provider, key_id, client, http_status, latency_ms, error
      FROM requests WHERE ts >= ? AND status NOT IN ('ok','cache_hit') ORDER BY id DESC LIMIT ?`).all(sinceMs, limit);
  }

  searchRequests({ since = 0, model, provider, keyId, client, status, q, limit = 50, offset = 0 } = {}) {
    const where = ['ts >= ?'];
    const args = [since];
    for (const [col, val] of [['model', model], ['provider', provider], ['key_id', keyId], ['client', client], ['status', status]]) {
      if (val) { where.push(`${col} = ?`); args.push(val); }
    }
    if (q) {
      where.push('(error LIKE ? OR body_preview LIKE ? OR model LIKE ?)');
      const like = '%' + q + '%';
      args.push(like, like, like);
    }
    const sql = `SELECT * FROM requests WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const rows = this.db.prepare(sql).all(...args, Math.min(Math.max(Number(limit) || 50, 1), 500), Math.max(Number(offset) || 0, 0));
    const total = this.db.prepare(`SELECT COUNT(*) n FROM requests WHERE ${where.join(' AND ')}`).get(...args)?.n ?? 0;
    return { rows, total };
  }

  /** 今日各平台用量（配额看板） */
  providerUsageSince(sinceMs) {
    return this.db.prepare(`SELECT provider, COUNT(*) requests, COALESCE(SUM(input_tokens),0) input,
      COALESCE(SUM(output_tokens),0) output, COALESCE(SUM(cost_usd),0) cost,
      COALESCE(SUM(CASE WHEN status NOT IN ('ok','cache_hit') THEN 1 ELSE 0 END),0) errors
      FROM requests WHERE ts >= ? AND provider IS NOT NULL GROUP BY provider`).all(sinceMs);
  }

  /** 每分钟请求数，用于配额预测（最近 N 分钟） */
  ratePerMinute(provider, minutes = 60) {
    const since = nowMs() - minutes * 60000;
    const n = this.db.prepare('SELECT COUNT(*) n FROM requests WHERE provider = ? AND ts >= ?').get(provider, since)?.n ?? 0;
    return n / Math.max(1, minutes);
  }

  /** 免费平台按小时/天的用量趋势（近 7 天） */
  dailyByProvider(days = 7) {
    const since = nowMs() - days * 86400000;
    return this.db.prepare(`SELECT strftime('%Y-%m-%d', ts/1000,'unixepoch','localtime') day, provider,
      COUNT(*) requests, COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output,
      COALESCE(SUM(cost_usd),0) cost
      FROM requests WHERE ts >= ? AND provider IS NOT NULL GROUP BY day, provider ORDER BY day ASC`).all(since);
  }

  /** 数据库体积与表行数（备份/维护页） */
  dbStats() {
    const tables = ['requests', 'request_attempts', 'provider_keys', 'routing_profiles', 'url_tokens', 'settings_kv', 'client_profiles', 'conversations', 'backups', 'keys'];
    const counts = {};
    for (const t of tables) {
      try { counts[t] = this.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n; } catch { counts[t] = 0; }
    }
    return { counts, pageCount: this.db.prepare('PRAGMA page_count').get()?.page_count ?? 0, pageSize: this.db.prepare('PRAGMA page_size').get()?.page_size ?? 0 };
  }
}