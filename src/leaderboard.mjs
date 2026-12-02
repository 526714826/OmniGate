// 模型评测排行 v0.6：从公开评测聚合（OpenRouter 的 artificial_analysis 字段）生成可排序分数。
// 不抓 HTML、不依赖 API key；网络失败时保留上一次快照，路由照常可用。

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';
export const LEADERBOARD_SOURCE = 'openrouter/artificial-analysis';

function num(v) {
  const n = Number(v);
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n;
}

/** 归一化：去供应商前缀、日期、标点，方便本地模型名与评测条目对齐 */
export function normName(s) {
  return String(s ?? '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/latest$/g, '');
}

function variants(model) {
  const raw = String(model ?? '');
  const out = new Set();
  const add = (v) => { const n = normName(v); if (n.length >= 4) out.add(n); };
  add(raw);
  add(raw.split('/').pop());
  add(raw.replace(/[-_](19|20)\d{2}(\d{2})?$/g, ''));
  add(raw.replace(/-latest$/i, ''));
  add(raw.split('/').pop().replace(/[-_](19|20)\d{2}(\d{2})?$/g, ''));
  return [...out];
}

function composite(b) {
  const iq = num(b.intelligence_index);
  const cq = num(b.coding_index);
  const aq = num(b.agentic_index);
  const parts = [];
  let weight = 0;
  if (iq !== null) { parts.push(iq * 0.6); weight += 0.6; }
  if (cq !== null) { parts.push(cq * 0.25); weight += 0.25; }
  if (aq !== null) { parts.push(aq * 0.15); weight += 0.15; }
  if (!weight) return null;
  return Math.round((parts.reduce((a, b) => a + b, 0) / weight) * 10) / 10;
}

function cleanRows(items) {
  const seen = new Set();
  const rows = [];
  for (const item of items ?? []) {
    const id = String(item.id ?? item.model ?? '').trim();
    if (!id || seen.has(id)) continue;
    const score = num(item.score);
    if (score === null) continue;
    seen.add(id);
    rows.push({
      id,
      name: String(item.name ?? id),
      hf: item.hf ? String(item.hf) : null,
      score,
      intelligence: num(item.intelligence),
      coding: num(item.coding),
      agentic: num(item.agentic),
      context: num(item.context),
      created: num(item.created) ?? 0,
      source: String(item.source ?? 'manual'),
      updatedAt: Number(item.updatedAt ?? Date.now()),
    });
  }
  return rows;
}

export class Leaderboard {
  constructor(store, opts = {}) {
    this.store = store;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.rows = [];
    this.index = new Map();
    this.meta = store.getSetting('leaderboard_meta', null);
    this.load();
  }

  load() {
    this.rows = this.store.listModelScores();
    this.index = new Map();
    for (const row of this.rows) {
      for (const key of [row.id, row.hf, row.name]) {
        const n = normName(key);
        if (n.length >= 4) this.index.set(n, row);
      }
    }
    return this.rows;
  }

  /** 解析 OpenRouter 条目为本地评测行；只保留有 AA 指数的模型 */
  parseOpenRouter(payload) {
    const list = Array.isArray(payload?.data) ? payload.data : [];
    const out = [];
    for (const m of list) {
      const b = m?.benchmarks?.artificial_analysis;
      if (!b) continue;
      const score = composite(b);
      if (score === null) continue;
      out.push({
        id: String(m.id ?? m.canonical_slug ?? ''),
        name: String(m.name ?? m.id ?? ''),
        hf: m.hugging_face_id ?? null,
        score,
        intelligence: num(b.intelligence_index),
        coding: num(b.coding_index),
        agentic: num(b.agentic_index),
        context: num(m.context_length),
        created: num(m.created) ?? 0,
        source: LEADERBOARD_SOURCE,
        updatedAt: Date.now(),
      });
    }
    return out;
  }

  async refresh({ url = OPENROUTER_URL, items = null, timeoutMs = 20000 } = {}) {
    let rows;
    let source = 'manual';
    if (Array.isArray(items)) {
      rows = cleanRows(items);
    } else {
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error('leaderboard fetch failed: HTTP ' + res.status);
      rows = this.parseOpenRouter(await res.json());
      source = LEADERBOARD_SOURCE;
    }
    if (!rows.length) throw new Error('leaderboard source returned no usable scores');
    this.store.replaceModelScores(rows);
    this.meta = { updatedAt: Date.now(), source, count: rows.length, url: Array.isArray(items) ? 'manual' : url };
    this.store.setSetting('leaderboard_meta', this.meta);
    this.load();
    return { ...this.meta, rows: this.rows.length };
  }

  match(model, providerId = null) {
    const vs = variants(model);
    for (const v of vs) {
      const hit = this.index.get(v);
      if (hit) return hit;
    }
    // 前缀/包含匹配：本地 DeepSeek-V4.1-Flash 对齐 deepseek/deepseek-v4.1-flash-1017
    let best = null;
    let bestLen = 0;
    for (const row of this.rows) {
      for (const key of [row.hf, row.id, row.name]) {
        const n = normName(key);
        if (n.length < 4) continue;
        for (const v of vs) {
          if (v.length < 6 || (!n.includes(v) && !v.includes(n))) continue;
          if (v.length > bestLen) { best = row; bestLen = v.length; }
          else if (v.length === bestLen && best && row.created > best.created) best = row;
        }
      }
    }
    return best;
  }

  scoreFor(model) {
    const hit = this.match(model);
    return hit ? hit.score : null;
  }

  detailFor(model) { return this.match(model); }

  list({ limit = 200 } = {}) {
    const rows = [...this.rows].sort((a, b) => b.score - a.score || b.created - a.created);
    return rows.slice(0, Math.max(1, Math.min(1000, Number(limit) || 200))).map((r, i) => ({ ...r, rank: i + 1 }));
  }

  summary() {
    return { ...(this.meta ?? { updatedAt: null, source: null, count: 0 }), cached: this.rows.length };
  }
}
