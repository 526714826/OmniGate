// 缓存：精确（LRU + TTL）+ 可选语义近似（词频余弦，同模型、近似请求体）
import crypto from 'node:crypto';

function flattenParts(parts) {
  if (parts == null) return '';
  if (typeof parts === 'string') return parts;
  if (Array.isArray(parts)) return parts.map(flattenParts).join(' ');
  if (typeof parts === 'object') {
    if (typeof parts.text === 'string') return parts.text;
    if (typeof parts.content === 'string') return parts.content;
    if (Array.isArray(parts.content)) return flattenParts(parts.content);
    if (parts.parts) return flattenParts(parts.parts);
    return '';
  }
  return String(parts);
}

export class Cache {
  constructor({ enabled = true, ttlSeconds = 300, maxEntries = 500, semantic = {} } = {}) {
    this.enabled = enabled;
    this.ttl = ttlSeconds * 1000;
    this.max = maxEntries;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
    this.semanticHits = 0;
    this.l2Hits = 0;
    this.redis = null;
    this.redisPrefix = 'omnigate:';
    this.redisTtl = Math.max(1, Math.round(this.ttl / 1000));
    this.semantic = {
      enabled: !!semantic.enabled,
      threshold: Number(semantic.threshold ?? 0.92),
      maxCandidates: Number(semantic.maxCandidates ?? 300),
    };
  }

  static key(obj) {
    return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
  }

  // 词频指纹：模型单独保存（必须同模型才可比），system + 消息正文分词；中文按字切，避免整句成一个 token
  static fingerprint({ model, system, messages, maxTokens = null, temperature = null, topP = null, tools = null } = {}) {
    const text = [system ?? '', flattenParts(messages)].join(' ');
    const raw = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const tf = new Map();
    const add = (t) => tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of raw) {
      if (/[\u4e00-\u9fff]/.test(t)) { for (const ch of t) add(ch); }
      else add(t);
    }
    let tokens = 0;
    for (const v of tf.values()) tokens += v;
    // 语义近似只能在“生成参数一致”的请求之间复用：否则 max_tokens=40 的短回答会被 300 的请求命中。
    const sig = JSON.stringify([maxTokens ?? null, temperature ?? null, topP ?? null, tools ?? null]);
    return { model: model ?? '', tokens, tf, sig };
  }

  static cosine(a, b) {
    if (!a || !b || !a.tf || !b.tf) return 0;
    let dot = 0, na = 0, nb = 0;
    for (const v of a.tf.values()) na += v * v;
    for (const v of b.tf.values()) nb += v * v;
    if (!na || !nb) return 0;
    const [small, big] = a.tf.size <= b.tf.size ? [a.tf, b.tf] : [b.tf, a.tf];
    for (const [t, v] of small) { const w = big.get(t); if (w) dot += v * w; }
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  get(k) {
    if (!this.enabled) return null;
    const e = this.map.get(k);
    if (!e) { this.misses++; return null; }
    if (e.expires < Date.now()) { this.map.delete(k); this.misses++; return null; }
    this.map.delete(k);
    this.map.set(k, e);
    this.hits++;
    return e.value;
  }

  // 近似命中：只比对同模型、词数接近的条目；命中后同样做 LRU 提升
  getSimilar(fp) {
    if (!this.enabled || !this.semantic.enabled || !fp) return null;
    const now = Date.now();
    let best = null;
    let bestScore = 0;
    let seen = 0;
    for (const [k, e] of this.map) {
      if (seen++ > this.semantic.maxCandidates) break;
      if (e.expires < now) { this.map.delete(k); continue; }
      if (!e.fp || e.fp.model !== fp.model) continue;
      if ((e.fp.sig || '') !== (fp.sig || '')) continue;
      if (Math.abs(e.fp.tokens - fp.tokens) > Math.max(8, fp.tokens * 0.5)) continue;
      const score = Cache.cosine(fp, e.fp);
      if (score > bestScore) { bestScore = score; best = { key: k, entry: e }; }
    }
    if (!best || bestScore < this.semantic.threshold) return null;
    this.map.delete(best.key);
    this.map.set(best.key, best.entry);
    this.semanticHits++;
    this.hits++;
    return { value: best.entry.value, similarity: Number(bestScore.toFixed(4)) };
  }

  set(k, value, fp = null) {
    if (!this.enabled) return;
    if (this.map.size >= this.max) {
      const first = this.map.keys().next().value;
      if (first !== undefined) this.map.delete(first);
    }
    this.map.set(k, { value, expires: Date.now() + this.ttl, fp });
  }

  // 挂上 Redis 作为跨实例 L2：本进程未命中时去 Redis 取，命中即回填本地 LRU
  attachRedis(client, { prefix = 'omnigate:', ttlSeconds = null } = {}) {
    this.redis = client;
    this.redisPrefix = prefix;
    if (ttlSeconds) this.redisTtl = Number(ttlSeconds);
    return this;
  }

  async getAsync(k) {
    if (!this.enabled) return null;
    const now = Date.now();
    const e = this.map.get(k);
    if (e && e.expires >= now) {
      this.map.delete(k); this.map.set(k, e); this.hits++;
      return e.value;
    }
    if (e) this.map.delete(k);
    if (!this.redis) { this.misses++; return null; }
    try {
      const raw = await this.redis.command('GET', this.redisPrefix + k);
      if (!raw) { this.misses++; return null; }
      const parsed = JSON.parse(raw);
      this.l2Hits++; this.hits++;
      this.set(k, parsed.value, null);
      return parsed.value;
    } catch {
      this.misses++;
      return null;
    }
  }

  async setAsync(k, value, fp = null) {
    this.set(k, value, fp);
    if (!this.redis) return;
    try { await this.redis.command('SETEX', this.redisPrefix + k, this.redisTtl, JSON.stringify({ value })); } catch {}
  }

  async closeRedis() { try { if (this.redis) await this.redis.close(); } catch {} }

  stats() {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      l2Hits: this.l2Hits,
      semanticHits: this.semanticHits,
      misses: this.misses,
      size: this.map.size,
      hitRate: total ? this.hits / total : 0,
      semantic: { enabled: this.semantic.enabled, threshold: this.semantic.threshold },
    };
  }
}
