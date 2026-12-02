// 虚拟 Key / 预算 / 鉴权
import crypto from 'node:crypto';

export function httpError(status, message, code) {
  return Object.assign(new Error(message), { status, code: code ?? 'ERROR' });
}

export class Auth {
  constructor({ enabled, ledger }) {
    this.enabled = !!enabled;
    this.ledger = ledger;
    this.windows = new Map();
  }

  hash(k) {
    return crypto.createHash('sha256').update(String(k)).digest('hex');
  }

  createKey({ name = 'key', budgetUsd = null, allowedModels = null, rpm = null } = {}) {
    const raw = 'og-' + crypto.randomBytes(24).toString('base64url');
    const id = 'key_' + crypto.randomBytes(6).toString('hex');
    this.ledger.insertKey({ id, name, hash: this.hash(raw), budgetUsd, allowedModels, rpm });
    return { id, key: raw, name, budgetUsd };
  }

  authenticate(req) {
    if (!this.enabled) return { keyId: 'anonymous', record: null };
    const header = req.headers['authorization'] ?? req.headers['x-api-key'] ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(String(header));
    const raw = (m ? m[1] : String(header)).trim();
    if (!raw) throw httpError(401, 'missing api key', 'AUTH_MISSING');
    const rec = this.ledger.findKeyByHash(this.hash(raw));
    if (!rec || rec.disabled) throw httpError(401, 'invalid api key', 'AUTH_INVALID');
    if (rec.budget_usd != null && (rec.spent_usd ?? 0) >= rec.budget_usd) {
      throw httpError(402, 'budget exceeded', 'BUDGET_EXCEEDED');
    }
    if (rec.rpm) {
      const now = Date.now();
      const w = (this.windows.get(rec.id) ?? []).filter((t) => now - t < 60000);
      if (w.length >= rec.rpm) {
        const retry = Math.max(1, Math.ceil((60000 - (now - w[0])) / 1000));
        const e = httpError(429, `rate limit exceeded: ${rec.rpm} req/min`, 'RATE_LIMITED');
        e.retryAfter = retry;
        throw e;
      }
      w.push(now);
      this.windows.set(rec.id, w);
    }
    return { keyId: rec.id, record: rec };
  }

  checkModel(keyId, record, model) {
    if (!record?.allowed_models) return;
    let allowed = [];
    try { allowed = JSON.parse(record.allowed_models); } catch { return; }
    if (allowed.length && !allowed.includes(model)) {
      throw httpError(403, `model "${model}" not allowed for this key`, 'MODEL_FORBIDDEN');
    }
  }
}
