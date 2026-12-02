// 免费池：把已接入的免费平台合成三个虚拟别名（free/auto、free/smart、free/fast）
// 口径参考 dsh-model 的免费池，但只用 key 型官方免费额度，不碰订阅登录与签到积分。
// 规则：
//  - 只收 catalog 里 category=free 且已配置 Key 的平台；trial/paid 默认不进池（可能扣钱）
//  - 官方免费额度按周期排序：5 小时 → 每日 → 每周 → 每月 → 长期，快过期的先用
//  - 同一个模型只保留一个平台，避免重复排队
//  - 向量/重排模型不进对话池
import { periodRank } from './quota.mjs';

const FAST = /(flash|lite|turbo|mini|air|small|tiny|fast|nano)/i;
const NON_CHAT = /(embed|rerank|embedding|bge-|clip|whisper|tts|ocr)/i;

export function modelTier(name) {
  if (NON_CHAT.test(name)) return null;
  return FAST.test(name) ? 'fast' : 'smart';
}

function hasKey(p) {
  return !!p.apiKey || !!(p.apiKeyEnv && process.env[p.apiKeyEnv]);
}

function uniq(list) {
  return [...new Set(list.filter(Boolean))];
}

export function buildFreePools({ catalog, providers, now = Date.now() } = {}) {
  const cat = new Map((catalog?.providers ?? []).map((p) => [p.id, p]));
  const rows = [];
  for (const [pid, p] of Object.entries(providers ?? {})) {
    const c = cat.get(pid);
    if (!c || c.category !== 'free' || c.billingRisk) continue;
    if (!hasKey(p)) continue;
    const models = uniq([...(c.preferred ?? []), ...(p.models ?? []), ...(c.models ?? [])]);
    for (const model of models) {
      const tier = modelTier(model);
      if (!tier) continue;
      rows.push({
        provider: pid, model, tier,
        rank: periodRank(c.freeQuota?.period),
        period: c.freeQuota?.period ?? 'long',
      });
    }
  }
  rows.sort((a, b) => a.rank - b.rank || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const seen = new Set();
  const picked = [];
  for (const r of rows) {
    if (seen.has(r.model)) continue;
    seen.add(r.model);
    picked.push(r);
  }

  const alias = (list, label) => ({
    candidates: list.map(({ provider, model }) => ({ provider, model })),
    strategy: 'priority',
    freePool: label,
    synthesized: true,
  });
  const smart = picked.filter((r) => r.tier === 'smart');
  const fast = picked.filter((r) => r.tier === 'fast');
  return {
    'free/auto': alias(picked, 'auto'),
    'free/smart': alias(smart, 'smart'),
    'free/fast': alias(fast, 'fast'),
  };
}

/** 给 /admin/api/free-pool 用的可读视图（不含 Key） */
export function describeFreePools(pools, providers, catalog) {
  const cat = new Map((catalog?.providers ?? []).map((p) => [p.id, p]));
  const out = {};
  for (const [name, def] of Object.entries(pools)) {
    const byProvider = {};
    for (const c of def.candidates ?? []) {
      byProvider[c.provider] ??= { name: cat.get(c.provider)?.name ?? c.provider, period: cat.get(c.provider)?.freeQuota?.period ?? 'long', models: [] };
      byProvider[c.provider].models.push(c.model);
    }
    out[name] = { total: def.candidates?.length ?? 0, strategy: def.strategy, providers: byProvider };
  }
  return out;
}
