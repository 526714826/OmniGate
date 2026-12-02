// SQLite 成本账本 / 请求日志 / 虚拟 Key
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class Ledger {
  constructor(file) {
    if (file && file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file ?? ':memory:');
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        request_id TEXT,
        key_id TEXT,
        model TEXT,
        provider TEXT,
        upstream_model TEXT,
        protocol_in TEXT,
        protocol_out TEXT,
        stream INTEGER DEFAULT 0,
        status TEXT,
        http_status INTEGER,
        latency_ms INTEGER,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        cached_tokens INTEGER DEFAULT 0,
        cost_usd REAL DEFAULT 0,
        error TEXT,
        body_preview TEXT
      );
      CREATE TABLE IF NOT EXISTS keys (
        id TEXT PRIMARY KEY,
        name TEXT,
        hash TEXT UNIQUE,
        created INTEGER,
        disabled INTEGER DEFAULT 0,
        budget_usd REAL,
        spent_usd REAL DEFAULT 0,
        allowed_models TEXT,
        rpm INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_requests_ts ON requests(ts);
      CREATE INDEX IF NOT EXISTS idx_requests_key ON requests(key_id);
    `);
    // 轻量迁移：v2 增加路由决策快照与策略列（旧库原地升级，不重建）
    const cols = new Set(this.db.prepare('PRAGMA table_info(requests)').all().map((c) => c.name));
    if (!cols.has('route_json')) this.db.exec('ALTER TABLE requests ADD COLUMN route_json TEXT');
    if (!cols.has('strategy')) this.db.exec('ALTER TABLE requests ADD COLUMN strategy TEXT');
    this.db.exec('PRAGMA user_version = 2');
  }

  insertRequest(r) {
    const stmt = this.db.prepare(`INSERT INTO requests
      (ts, request_id, key_id, model, provider, upstream_model, protocol_in, protocol_out, stream, status, http_status, latency_ms, input_tokens, output_tokens, cached_tokens, cost_usd, error, body_preview, route_json, strategy)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    return stmt.run(
      Date.now(), r.requestId ?? null, r.keyId ?? null, r.model ?? null, r.provider ?? null, r.upstreamModel ?? null,
      r.protocolIn ?? null, r.protocolOut ?? null, r.stream ? 1 : 0, r.status ?? 'ok', r.httpStatus ?? 200,
      r.latencyMs ?? 0, r.inputTokens ?? 0, r.outputTokens ?? 0, r.cachedTokens ?? 0, r.costUsd ?? 0,
      r.error ?? null, r.bodyPreview ?? r.requestJson ?? null, r.routeJson ?? null, r.strategy ?? null
    );
  }

  getRequest(id) {
    return this.db.prepare('SELECT * FROM requests WHERE id = ?').get(id) ?? null;
  }

  recent(limit = 50, keyId = null) {
    if (keyId) return this.db.prepare('SELECT * FROM requests WHERE key_id = ? ORDER BY id DESC LIMIT ?').all(keyId, limit);
    return this.db.prepare('SELECT * FROM requests ORDER BY id DESC LIMIT ?').all(limit);
  }

  stats(sinceMs = 0) {
    const row = this.db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) out,
      COALESCE(SUM(cost_usd),0) cost, COALESCE(AVG(latency_ms),0) avg_latency,
      COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END),0) errors
      FROM requests WHERE ts >= ?`).get(sinceMs);
    const byProvider = this.db.prepare(`SELECT provider, COUNT(*) n, COALESCE(SUM(cost_usd),0) cost,
      COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) out
      FROM requests WHERE ts >= ? GROUP BY provider ORDER BY n DESC`).all(sinceMs);
    return { ...row, byProvider };
  }

  /** 按平台聚合（额度看板用） */
  usageByProvider(sinceMs = 0) {
    return this.db.prepare(
      'SELECT provider, COUNT(*) n, COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) out, ' +
      'COALESCE(SUM(cached_tokens),0) cached, COALESCE(SUM(cost_usd),0) cost, ' +
      'COALESCE(AVG(latency_ms),0) avg_latency, ' +
      "COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END),0) errors " +
      'FROM requests WHERE ts >= ? GROUP BY provider ORDER BY n DESC'
    ).all(sinceMs);
  }

  /** 按天 + 平台聚合（趋势图用），day 取本地时区 YYYY-MM-DD */
  dailyUsage(days = 7) {
    const since = Date.now() - Math.max(1, days) * 86400000;
    return this.db.prepare(
      "SELECT strftime('%Y-%m-%d', ts / 1000, 'unixepoch', 'localtime') day, provider, " +
      'COUNT(*) n, COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) out, ' +
      'COALESCE(SUM(cost_usd),0) cost ' +
      'FROM requests WHERE ts >= ? GROUP BY day, provider ORDER BY day ASC'
    ).all(since);
  }

  /** 按模型聚合（看哪个模型在用） */
  modelUsage(sinceMs = 0, limit = 12) {
    return this.db.prepare(
      'SELECT model, COUNT(*) n, COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) out ' +
      'FROM requests WHERE ts >= ? GROUP BY model ORDER BY n DESC LIMIT ?'
    ).all(sinceMs, Math.max(1, limit));
  }

  addSpend(keyId, usd) {
    if (!keyId || !usd) return;
    this.db.prepare('UPDATE keys SET spent_usd = COALESCE(spent_usd,0) + ? WHERE id = ?').run(usd, keyId);
  }

  listKeys() {
    return this.db.prepare('SELECT id, name, created, disabled, budget_usd, spent_usd, allowed_models, rpm FROM keys ORDER BY created DESC').all();
  }

  findKeyByHash(hash) {
    return this.db.prepare('SELECT * FROM keys WHERE hash = ?').get(hash) ?? null;
  }

  insertKey(k) {
    this.db.prepare('INSERT INTO keys (id, name, hash, created, disabled, budget_usd, allowed_models, rpm) VALUES (?,?,?,?,?,?,?,?)')
      .run(k.id, k.name, k.hash, Date.now(), 0, k.budgetUsd ?? null, k.allowedModels ? JSON.stringify(k.allowedModels) : null, k.rpm ?? null);
    return k.id;
  }

  disableKey(id) {
    this.db.prepare('UPDATE keys SET disabled = 1 WHERE id = ?').run(id);
  }

  close() { this.db.close(); }
}
