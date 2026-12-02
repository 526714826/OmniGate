// 多 Key 保管与选择：AES-256-GCM 落盘加密 + 失败冷却 + 轮转
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveApiKey } from './config.mjs';

const ALGO = 'aes-256-gcm';

function b64(buf) { return Buffer.from(buf).toString('base64'); }
function unb64(s) { return Buffer.from(String(s), 'base64'); }

export class KeyVault {
  /**
   * @param {object} store Store 实例
   * @param {object} opts { dataDir, providers }
   */
  constructor(store, { dataDir, providers } = {}) {
    this.store = store;
    this.providers = providers ?? {};
    this.dataDir = dataDir;
    this._key = this.#loadMasterKey();
    this._rr = new Map();
  }

  #loadMasterKey() {
    const dir = this.dataDir || path.join(process.cwd(), 'data');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, '.secret');
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file);
      if (raw.length === 32) return raw;
      // 文件损坏：备份后重建，已有密文将无法解密（明确报错而不是静默清空）
      throw new Error('data/.secret 损坏（长度不是 32 字节）；请恢复该文件，或删除它并重新录入所有上游 Key');
    }
    const key = crypto.randomBytes(32);
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeSync(fd, key); } finally { fs.closeSync(fd); }
    try { fs.chmodSync(file, 0o600); } catch {}
    return key;
  }

  encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGO, this._key, iv);
    const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v1', b64(iv), b64(tag), b64(ct)].join('.');
  }

  decrypt(env) {
    const [v, iv, tag, ct] = String(env).split('.');
    if (v !== 'v1') throw new Error('未知的密钥信封版本');
    const decipher = crypto.createDecipheriv(ALGO, this._key, unb64(iv));
    decipher.setAuthTag(unb64(tag));
    return Buffer.concat([decipher.update(unb64(ct)), decipher.final()]).toString('utf8');
  }

  hint(key) {
    const s = String(key || '');
    if (s.length <= 8) return '****';
    return s.slice(0, 3) + '…' + s.slice(-4);
  }

  add({ provider, label = '', key, weight = 1, priority = 100, keyless = false }) {
    if (!provider) throw Object.assign(new Error('provider is required'), { status: 400, code: 'BAD_ARGS' });
    if (!keyless && !String(key || '').trim()) throw Object.assign(new Error('key is required'), { status: 400, code: 'BAD_ARGS' });
    const id = 'pk_' + crypto.randomBytes(8).toString('hex');
    const secret = keyless ? '' : this.encrypt(String(key).trim());
    this.store.db.prepare(`INSERT INTO provider_keys(id,provider,label,secret,hint,enabled,weight,priority,keyless,created,month)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, provider, label, secret, keyless ? '(keyless)' : this.hint(key), 1,
      Math.max(1, Number(weight) || 1), Number(priority) || 100, keyless ? 1 : 0, Date.now(), new Date().toISOString().slice(0, 7)
    );
    return this.get(id);
  }

  row(id) { return this.store.db.prepare('SELECT * FROM provider_keys WHERE id = ?').get(id) ?? null; }

  get(id) {
    const r = this.row(id);
    return r ? this.publicRow(r) : null;
  }

  publicRow(r) {
    return {
      id: r.id, provider: r.provider, label: r.label, hint: r.hint, enabled: !!r.enabled,
      weight: r.weight, priority: r.priority, keyless: !!r.keyless, created: r.created,
      lastUsed: r.last_used, lastOk: r.last_ok, failCount: r.fail_count,
      cooldownUntil: r.cooldown_until || 0, cooldownSeconds: r.cooldown_until > Date.now() ? Math.ceil((r.cooldown_until - Date.now()) / 1000) : 0,
      lastError: r.last_error, monthlyRequests: r.monthly_requests, monthlyTokens: r.monthly_tokens,
      healthy: !r.cooldown_until || r.cooldown_until <= Date.now(),
    };
  }

  list(provider = null) {
    const rows = provider
      ? this.store.db.prepare('SELECT * FROM provider_keys WHERE provider = ? ORDER BY priority ASC, created ASC').all(provider)
      : this.store.db.prepare('SELECT * FROM provider_keys ORDER BY provider ASC, priority ASC, created ASC').all();
    return rows.map((r) => this.publicRow(r));
  }

  update(id, fields = {}) {
    const r = this.row(id);
    if (!r) return null;
    const next = {
      label: fields.label ?? r.label,
      enabled: fields.enabled == null ? r.enabled : (fields.enabled ? 1 : 0),
      weight: fields.weight == null ? r.weight : Math.max(1, Number(fields.weight) || 1),
      priority: fields.priority == null ? r.priority : Number(fields.priority) || 100,
      secret: fields.key ? this.encrypt(String(fields.key).trim()) : r.secret,
      hint: fields.key ? this.hint(fields.key) : r.hint,
      cooldown_until: fields.resetCooldown ? 0 : r.cooldown_until,
      fail_count: fields.resetCooldown ? 0 : r.fail_count,
    };
    this.store.db.prepare(`UPDATE provider_keys SET label=?, enabled=?, weight=?, priority=?, secret=?, hint=?, cooldown_until=?, fail_count=? WHERE id=?`)
      .run(next.label, next.enabled, next.weight, next.priority, next.secret, next.hint, next.cooldown_until, next.fail_count, id);
    return this.get(id);
  }

  remove(id) {
    return this.store.db.prepare('DELETE FROM provider_keys WHERE id = ?').run(id).changes > 0;
  }

  reveal(id) {
    const r = this.row(id);
    if (!r) return null;
    if (r.keyless) return { id, key: '', keyless: true };
    return { id, key: this.decrypt(r.secret) };
  }

  /** 成功/失败回写：失败按平台给冷却，成功清零 */
  report(id, ok, { error = null, httpStatus = null, cooldownMs = 0, tokens = 0 } = {}) {
    if (!id || String(id).startsWith('env:')) return;
    const r = this.row(id);
    if (!r) return;
    const month = new Date().toISOString().slice(0, 7);
    if (r.month !== month) {
      this.store.db.prepare('UPDATE provider_keys SET month=?, monthly_requests=0, monthly_tokens=0 WHERE id=?').run(month, id);
    }
    if (ok) {
      this.store.db.prepare(`UPDATE provider_keys SET last_used=?, last_ok=?, fail_count=0, cooldown_until=0, last_error=NULL,
        monthly_requests=monthly_requests+1, monthly_tokens=monthly_tokens+? WHERE id=?`).run(Date.now(), Date.now(), Math.max(0, Number(tokens) || 0), id);
    } else {
      const cd = Math.max(0, Number(cooldownMs) || 0);
      this.store.db.prepare(`UPDATE provider_keys SET last_used=?, fail_count=fail_count+1, last_error=?,
        cooldown_until=CASE WHEN ? > 0 THEN ? ELSE cooldown_until END WHERE id=?`)
        .run(Date.now(), String(error || '').slice(0, 500), cd, Date.now() + cd, id);
    }
  }

  /** 记录一次成功调用的 token 用量（不改 fail_count） */
  addUsage(id, tokens) {
    if (!id || !tokens) return;
    const r = this.row(id);
    if (!r) return;
    const month = new Date().toISOString().slice(0, 7);
    if (r.month !== month) this.store.db.prepare('UPDATE provider_keys SET month=?, monthly_requests=0, monthly_tokens=0 WHERE id=?').run(month, id);
    this.store.db.prepare('UPDATE provider_keys SET monthly_tokens=monthly_tokens+?, last_used=?, last_ok=? WHERE id=?').run(Math.max(0, Number(tokens) || 0), Date.now(), Date.now(), id);
  }

  /** 可用的 DB Key：未禁用、未冷却、当月用量最少、失败最少、最久未用 */
  available(provider, exclude = new Set()) {
    const now = Date.now();
    const rows = this.store.db.prepare('SELECT * FROM provider_keys WHERE provider = ? AND enabled = 1').all(provider);
    return rows.filter((r) => !exclude.has(r.id) && (r.cooldown_until || 0) <= now)
      .sort((a, b) => (a.fail_count - b.fail_count) || (a.priority - b.priority) || ((a.last_used || 0) - (b.last_used || 0)) || (b.weight - a.weight));
  }

  /**
   * 取一把可用于该平台的 Key。
   * 优先 DB 多 Key；没有则回落到配置文件里的单 Key（source=config），保证 v0.3 配置继续可用。
   */
  pick(providerId, { exclude = new Set() } = {}) {
    const rows = this.available(providerId, exclude);
    if (rows.length) {
      const r = rows[0];
      this.store.db.prepare('UPDATE provider_keys SET last_used = ? WHERE id = ?').run(Date.now(), r.id);
      return { id: r.id, key: r.keyless ? '' : this.decrypt(r.secret), source: 'db', keyless: !!r.keyless, hint: r.hint };
    }
    const p = this.providers[providerId];
    const cfgKey = p ? resolveApiKey(p) : '';
    if (cfgKey) return { id: 'env:' + providerId, key: cfgKey, source: 'config', keyless: false, hint: this.hint(cfgKey) };
    if (p?.keyless) return { id: 'env:' + providerId, key: '', source: 'config', keyless: true, hint: '(keyless)' };
    return null;
  }

  /** 供 UI 展示：平台的 Key 数量与健康度 */
  summary() {
    const rows = this.store.db.prepare('SELECT provider, COUNT(*) n, SUM(CASE WHEN enabled=1 THEN 1 ELSE 0 END) enabled, SUM(CASE WHEN cooldown_until > ? THEN 1 ELSE 0 END) cooling FROM provider_keys GROUP BY provider').all(Date.now());
    return Object.fromEntries(rows.map((r) => [r.provider, { total: r.n, enabled: r.enabled, cooling: r.cooling }]));
  }
}
