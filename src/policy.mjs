// 路由策略层 v0.6：档案(profile) + 自动档(auto) + 用户偏好 + 评测排行 + 模型组 + 回退链 + 平台限额 + 粘性会话
// 说明：不替换 Router 的能力过滤/熔断，只在它给出的候选上做二次编排。
import { normName } from './leaderboard.mjs';

export const BUILTIN_PROFILES = [
  { id: 'balanced', name: '均衡（默认）', strategy: 'priority', builtin: true, config: { maxAttempts: 6, sticky: true, sort: 'priority' } },
  { id: 'free-first', name: '免费优先', strategy: 'free', builtin: true, config: { maxAttempts: 8, sticky: true, allowFree: true } },
  { id: 'cost', name: '省钱', strategy: 'cost', builtin: true, config: { maxAttempts: 8, sticky: false } },
  { id: 'speed', name: '低延迟', strategy: 'latency', builtin: true, config: { maxAttempts: 5, sticky: true } },
  { id: 'reliable', name: '稳定优先', strategy: 'reliability', builtin: true, config: { maxAttempts: 10, sticky: false, skipDegraded: true } },
  { id: 'round-robin', name: '轮询', strategy: 'round_robin', builtin: true, config: { maxAttempts: 6, sticky: false } },
];

// 自动档：客户端把 model 写成 auto / auto/xxx，由网关实时挑选供应商与上游模型。
export const AUTO_MODELS = {
  'auto': { strategy: 'preferred', name: '自动（我的偏好）', desc: '先按模型偏好顺序，再按公开评测分挑选' },
  'auto/fast': { strategy: 'latency', name: '自动（低延迟）', desc: '优先最近实测延迟最低的候选' },
  'auto/cheap': { strategy: 'cost', name: '自动（省钱）', desc: '优先单位价格最低的候选' },
  'auto/coding': { strategy: 'quality', name: '自动（编码质量）', desc: '可靠性优先，适合代码生成' },
  'auto/offline': { strategy: 'headroom', name: '自动（额度余量）', desc: '优先剩余额度最多的候选' },
  'auto/smart': { strategy: 'smart', name: '自动（智能探索）', desc: '90% 走最优，10% 探索其他候选' },
  'auto/lkgp': { strategy: 'lkgp', name: '自动（粘上次成功）', desc: '同一会话优先回到上次成功的平台' },
  'auto/free': { strategy: 'free', name: '自动（只用免费层）', desc: '只在免费/零计费平台中选择' },
  'auto/bench': { strategy: 'benchmark', name: '自动（评测最强）', desc: '按公开评测综合分从高到低' },
  'auto/large': { strategy: 'largest', name: '自动（大体量）', desc: '优先上下文窗口最大的模型，同窗口再比评测分' },
  'auto/prefer': { strategy: 'preferred', name: '自动（我的偏好）', desc: '严格按你设定的模型顺序' },
};

export const STRATEGIES = [
  { id: 'priority', name: '优先级', desc: '按 provider.priority 从小到大' },
  { id: 'cost', name: '成本', desc: '按输出/输入单价从低到高' },
  { id: 'latency', name: '延迟', desc: '按最近实测平均延迟' },
  { id: 'free', name: '免费优先', desc: '免费层优先，付费层兜底' },
  { id: 'reliability', name: '可靠度', desc: '按近一小时成功率' },
  { id: 'quality', name: '质量', desc: '成功率优先，适合代码任务' },
  { id: 'lkgp', name: '粘上次成功', desc: '会话级回到上次成功的平台' },
  { id: 'round_robin', name: '轮询', desc: '均匀轮转' },
  { id: 'weighted', name: '权重', desc: '按配置权重加随机扰动' },
  { id: 'p2c', name: '二选一（P2C）', desc: '随机抽两个取更优，降低尾部延迟' },
  { id: 'least-used', name: '最少使用', desc: '近 5 分钟尝试数最少' },
  { id: 'random', name: '随机', desc: '完全随机打散' },
  { id: 'headroom', name: '额度余量', desc: '剩余日额度百分比最高' },
  { id: 'reset-aware', name: '临期重置', desc: '临近重置且余量低者后置' },
  { id: 'cache-affinity', name: '缓存亲和', desc: '同一会话稳定落到同一平台' },
  { id: 'smart', name: '智能探索', desc: '90% 最优 + 10% 探索' },
  { id: 'preferred', name: '我的偏好', desc: '按设定的模型顺序优先，未命中再按评测分' },
  { id: 'benchmark', name: '评测最强', desc: '按公开评测综合分从高到低' },
  { id: 'largest', name: '体量最大', desc: '按上下文窗口从大到小，同窗口再比评测分' },
];

const DEFAULT_STICKY_TTL = 30 * 60 * 1000;
const FIVE_MIN = 5 * 60 * 1000;
const NON_CHAT_MODEL = /(^|[/:_-])(embed|embedding|rerank|reranker|moderation|whisper|tts|speech|audio|transcrib|image|images|video|sdxl|flux|diffusion)([/:_-]|$)/i;

/** 自动档全量枚举时排除明显不是对话的模型，避免把 embedding/image/tts 选成 chat 上游 */
export function isChatModelName(name) {
  const n = String(name ?? '').trim();
  return !!n && !NON_CHAT_MODEL.test(n);
}

export class Policy {
  constructor({ router, store, catalog = null, settings = {} }) {
    this.router = router;
    this.store = store;
    this.catalog = catalog;
    this.settings = settings;
    this.stickyMap = new Map();
    this.rr = 0;
    this.leaderboard = null;
  }

  setCatalog(c) { this.catalog = c; }
  setSettings(s) { this.settings = s; }
  setLeaderboard(lb) { this.leaderboard = lb; }

  /** 用户偏好：字符串数组或 {pattern,note} 数组，顺序即优先级 */
  preferences() {
    const raw = this.store.getSetting('model_preferences', []);
    if (!Array.isArray(raw)) return [];
    return raw.map((v) => (typeof v === 'string' ? { pattern: v } : v))
      .filter((v) => v && String(v.pattern ?? '').trim())
      .map((v) => ({ pattern: String(v.pattern).trim(), note: v.note ? String(v.note) : '' }));
  }

  preferenceRank(candidate, preferences = this.preferences()) {
    const hay = [candidate.providerId, candidate.upstreamModel].map((v) => normName(v)).join('|');
    for (let i = 0; i < preferences.length; i++) {
      const p = normName(preferences[i].pattern);
      if (p && hay.includes(p)) return i + 1;
    }
    return Number.MAX_SAFE_INTEGER;
  }

  benchScore(candidate) {
    return this.leaderboard?.scoreFor?.(candidate.upstreamModel) ?? null;
  }

  /** 榜单里的上下文窗口，用于「体量」档；没有榜单数据记 0 */
  contextScore(candidate) {
    const hit = this.leaderboard?.detailFor?.(candidate.upstreamModel);
    return hit?.context ? Number(hit.context) : 0;
  }

  catalogEntry(providerId) {
    return (this.catalog?.providers ?? []).find((p) => p.id === providerId || p.catalogId === providerId) ?? null;
  }

  isAutoModel(model) { return Object.prototype.hasOwnProperty.call(AUTO_MODELS, String(model ?? '')); }
  autoSpec(model) { return AUTO_MODELS[String(model ?? '')] ?? null; }

  autoModelList() {
    return Object.entries(AUTO_MODELS).map(([id, v]) => ({ id, object: 'model', owned_by: 'omnigate', meta: { auto: true, strategy: v.strategy, label: v.name, description: v.desc } }));
  }

  profiles() {
    const custom = this.store.listProfiles();
    const byId = new Map(BUILTIN_PROFILES.map((p) => [p.id, { ...p, config: { ...p.config } }]));
    for (const p of custom) if (!byId.has(p.id)) byId.set(p.id, p);
    return [...byId.values()];
  }

  profile(profileId) {
    const id = profileId || this.store.activeProfile?.() || 'balanced';
    const builtin = BUILTIN_PROFILES.find((p) => p.id === id);
    if (builtin) return { ...builtin, config: { ...builtin.config, ...(this.store.getProfile(id)?.config ?? {}) } };
    return this.store.getProfile(id) ?? { ...BUILTIN_PROFILES[0] };
  }

  /** 模型组：settings.model_groups = { "fast": [{provider, model, weight}] } */
  modelGroups() { return this.store.getSetting('model_groups', {}) ?? {}; }

  groupFor(model) {
    const groups = this.modelGroups();
    const exact = groups[model];
    if (exact) return exact;
    for (const [pattern, list] of Object.entries(groups)) {
      if (pattern.endsWith('*') && model.startsWith(pattern.slice(0, -1))) return list;
    }
    return null;
  }

  /** 平台限额：provider.limits = { rpm, tpm, dailyRequests, dailyTokens } */
  limitsOf(providerId) {
    const p = this.router.providers[providerId];
    return p?.limits ?? {};
  }

  usedToday(providerId) {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const row = this.store.providerUsageSince(start.getTime()).find((r) => r.provider === providerId);
    return { requests: row?.requests ?? 0, tokens: (row?.input ?? 0) + (row?.output ?? 0) };
  }

  capState(providerId, now = Date.now()) {
    const lim = this.limitsOf(providerId);
    const used = this.usedToday(providerId);
    const rpmUsed = this.store.attemptsSince(providerId, now - 60000);
    return {
      limits: lim,
      used,
      rpmUsed,
      blocked: (lim.rpm && rpmUsed >= lim.rpm)
        || (lim.dailyRequests && used.requests >= lim.dailyRequests)
        || (lim.dailyTokens && used.tokens >= lim.dailyTokens),
    };
  }

  stickyKey(sessionKey) { return sessionKey ? 's:' + sessionKey : null; }

  stickyGet(sessionKey) {
    if (!sessionKey) return null;
    const hit = this.stickyMap.get(this.stickyKey(sessionKey));
    if (!hit) return null;
    if (hit.until < Date.now()) { this.stickyMap.delete(this.stickyKey(sessionKey)); return null; }
    return hit;
  }

  stickySet(sessionKey, providerId, upstreamModel) {
    if (!sessionKey) return;
    const ttl = Number(this.store.getSetting('routing.stickyTtlMs', DEFAULT_STICKY_TTL)) || DEFAULT_STICKY_TTL;
    this.stickyMap.set(this.stickyKey(sessionKey), { provider: providerId, model: upstreamModel, until: Date.now() + ttl });
    if (this.stickyMap.size > 2000) {
      const now = Date.now();
      for (const [k, v] of this.stickyMap) if (v.until < now) this.stickyMap.delete(k);
    }
  }

  clearSticky() { const n = this.stickyMap.size; this.stickyMap.clear(); return n; }

  reliability(providerId) {
    const start = Date.now() - 3600000;
    const row = this.store.attemptsSummary(start, 100).find((r) => r.provider === providerId);
    if (!row || !row.n) return 1;
    return 1 - row.errors / row.n;
  }

  /** 最近 5 分钟每平台尝试数，供 least-used / p2c 使用 */
  recentLoad() {
    const map = new Map();
    for (const r of this.store.attemptsSummary(Date.now() - FIVE_MIN, 500)) map.set(r.provider, r.n || 0);
    return map;
  }

  /** 剩余额度百分比（0-100），无限制按 50 处理 */
  remainingPercent(providerId) {
    const lim = this.limitsOf(providerId);
    const used = this.usedToday(providerId);
    const parts = [];
    if (lim.dailyRequests) parts.push(1 - used.requests / lim.dailyRequests);
    if (lim.dailyTokens) parts.push(1 - used.tokens / lim.dailyTokens);
    if (!parts.length) return 50;
    return Math.max(0, Math.min(100, Math.round(Math.min(...parts) * 100)));
  }

  minutesToReset() {
    const now = new Date();
    const midnight = new Date(now); midnight.setHours(24, 0, 0, 0);
    return Math.max(1, Math.round((midnight.getTime() - now.getTime()) / 60000));
  }

  /**
   * 自动档候选。默认每个平台只用 auto_models 指定模型或第一个可服务模型；
   * allModels=true 时枚举该平台全部对话模型（评测最强/体量最大必须逐模型比，不能只看第一个）。
   */
  allCandidates(requirements = {}, { allModels = false } = {}) {
    const required = new Set(requirements.caps ?? ['text']);
    required.delete('text');
    required.delete('long');
    // tools 是模型能力而非平台接入能力：OpenAI 兼容平台即使没声明也可能支持，
    // 与 router.plan 保持一致，不在自动档做硬过滤，避免 WorkBuddy 等带 tools 的请求 404。
    required.delete('tools');
    const preferred = this.store.getSetting('auto_models', {}) ?? {};
    const out = [];
    for (const [pid, p] of Object.entries(this.router.providers ?? {})) {
      const caps = new Set(p.capabilities ?? ['text']);
      let ok = true;
      for (const r of required) if (!caps.has(r)) { ok = false; break; }
      if (!ok) continue;
      const circuitOpen = this.router.isOpen?.(pid) === true;
      const models = Array.isArray(p.models) ? p.models : [];
      const configured = preferred[pid];
      const picked = Array.isArray(configured) ? configured
        : configured ? [configured]
          : allModels ? models : models.slice(0, 1);
      const seen = new Set();
      let added = 0;
      for (const raw of picked) {
        const model = String(raw ?? '').trim();
        if (!model || seen.has(model) || added >= 200) continue;
        if (allModels && !configured && !isChatModelName(model)) continue;
        seen.add(model);
        added += 1;
        out.push({
          providerId: pid, provider: p, upstreamModel: model, score: 0, strategy: 'auto', fromAuto: true,
          // 自动档不走 router.plan 的冷却过滤，这里显式带上，排序时把冷却中的高分配置放到后面。
          cooldownUntil: this.router.cooldownUntil?.(pid, model) ?? 0,
          circuitOpen,
        });
      }
    }
    // 全部平台都在熔断窗口内时，仍保留候选做一次软失败探测；
    // 否则 auto/bench 会在所有平台短暂失败后直接 404，客户端连重试机会都没有。
    const fresh = out.filter((c) => !c.circuitOpen);
    return fresh.length ? fresh : out;
  }

  hashPick(text, mod) {
    let h = 2166136261;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return Math.abs(h) % Math.max(1, mod);
  }

  score(c, strategy, profile, ctx = {}) {
    const p = c.provider;
    const cat = this.catalogEntry(c.providerId);
    const weights = profile.config?.weights ?? {};
    const load = ctx.load?.get(c.providerId) ?? 0;
    const remain = this.remainingPercent(c.providerId);
    const rel = this.reliability(c.providerId);
    let base;
    switch (strategy) {
      case 'priority': base = p.priority ?? 100; break;
      case 'cost': base = (p.pricing?.output ?? 0) * 1000 + (p.pricing?.input ?? 0); break;
      case 'latency': base = this.router.latency.get(c.providerId) ?? 100000; break;
      case 'free': base = cat?.category === 'free' || cat?.billingRisk === false ? 0 : 1000; break;
      case 'reliability':
      case 'quality': base = -(rel * 1000) + (p.priority ?? 100) * 0.1; break;
      case 'lkgp': base = -(rel * 1000) + (p.priority ?? 100) * 0.1; break;
      case 'round_robin': base = this.rr++ % 1000; break;
      case 'weighted': base = -(Number(weights[c.providerId] ?? 0)) + Math.random() * 1e-3; break;
      case 'p2c': base = (p.priority ?? 100) + load * 10; break;
      case 'least-used': base = load; break;
      case 'random': base = Math.random(); break;
      case 'headroom': base = -remain; break;
      case 'reset-aware': base = this.minutesToReset() + (100 - remain) * 0.01; break;
      case 'cache-affinity': base = this.hashPick(String(ctx.sessionKey ?? '') + '|' + c.providerId, 1000); break;
      case 'smart': base = -(rel * 1000) + (p.priority ?? 100) * 0.1; break;
      default: base = p.priority ?? 100;
    }
    const boost = Number(weights[c.providerId] ?? 0);
    return base + (profile.config?.allow?.includes(c.providerId) ? -50 : 0) - boost;
  }

  /**
   * 生成一次请求的候选序列。
   * @returns {{candidates:Array, meta:object}}
   */
  plan({ model, requirements = {}, profileId = null, sessionKey = null, strategy = null, now = Date.now() }) {
    const profile = this.profile(profileId);
    const auto = this.autoSpec(model);
    const chosenStrategy = strategy || auto?.strategy || profile.strategy || this.router.settings?.defaultStrategy || 'priority';
    const group = this.groupFor(model);
    let base;
    if (auto) {
      const wantsAllModels = chosenStrategy === 'benchmark' || chosenStrategy === 'largest' || chosenStrategy === 'preferred';
      base = this.allCandidates(requirements, { allModels: wantsAllModels });
    } else if (group) {
      base = group.map((g) => {
        const p = this.router.providers[g.provider];
        return p ? { providerId: g.provider, provider: p, upstreamModel: g.model === '*' ? model : (g.model ?? model), score: 0, strategy: chosenStrategy, fromGroup: true } : null;
      }).filter(Boolean);
    } else {
      base = this.router.plan(model, requirements);
    }

    let pool = base;
    const allow = profile.config?.allow ?? [];
    const deny = profile.config?.deny ?? [];
    if (allow.length) pool = pool.filter((c) => allow.includes(c.providerId));
    if (deny.length) pool = pool.filter((c) => !deny.includes(c.providerId));

    const blocked = [];
    pool = pool.filter((c) => {
      const cap = this.capState(c.providerId, now);
      if (cap.blocked) { blocked.push({ provider: c.providerId, reason: 'provider-cap', limits: cap.limits, used: cap.used, rpmUsed: cap.rpmUsed }); return false; }
      if (profile.config?.skipDegraded && this.reliability(c.providerId) < 0.6) { blocked.push({ provider: c.providerId, reason: 'degraded' }); return false; }
      return true;
    });
    if (!pool.length && blocked.length) {
      pool = base.slice(0, 1);
      blocked.push({ note: 'all candidates blocked; soft-fail with first candidate' });
    }
    if (!pool.length) {
      throw Object.assign(new Error('no candidate available for model: ' + model), {
        code: 'NO_CANDIDATE',
        detail: {
          caps: requirements.caps ?? ['text'],
          approxTokens: requirements.approxTokens ?? null,
          longPrompt: requirements.longPrompt === true,
          strategy: chosenStrategy,
          profile: profileId ?? null,
        },
      });
    }

    const prefs = this.preferences();
    const ctx = { now, sessionKey, load: this.recentLoad() };
    for (const c of pool) {
      c.score = this.score(c, chosenStrategy, profile, ctx);
      c.prefRank = this.preferenceRank(c, prefs);
      c.benchScore = this.benchScore(c);
      c.contextScore = this.contextScore(c);
    }

    // p2c：反复随机抽两个候选，取分数更低者排到前面
    if (chosenStrategy === 'p2c' && pool.length > 2) {
      const left = pool.slice();
      const ordered = [];
      while (left.length > 1) {
        const i = Math.floor(Math.random() * left.length);
        const a = left.splice(i, 1)[0];
        const j = Math.floor(Math.random() * left.length);
        const b = left.splice(j, 1)[0];
        ordered.push(a.score <= b.score ? a : b);
        left.push(a.score <= b.score ? b : a);
      }
      if (left.length) ordered.push(left[0]);
      pool = ordered;
    } else if (chosenStrategy === 'preferred') {
      pool.sort((a, b) => a.prefRank - b.prefRank || (b.benchScore ?? 0) - (a.benchScore ?? 0) || a.score - b.score);
    } else if (chosenStrategy === 'benchmark') {
      // 无评测分的候选必须排在所有有分候选之后；不能把 null 当 0 和真实低分混排。
      // 已进入冷却（429/额度耗尽/明确不可用）的候选排到新鲜候选之后，避免每次请求都先撞同一批坏模型。
      const bench = (c) => (c.benchScore == null ? -Infinity : Number(c.benchScore));
      const cooled = (c) => (c.cooldownUntil && c.cooldownUntil > now ? 1 : 0);
      pool.sort((a, b) => cooled(a) - cooled(b) || bench(b) - bench(a) || a.prefRank - b.prefRank || a.score - b.score);
      // 同一平台最多先占 2 个坑：某家账号额度耗尽/模型下线时，不能让它 20 个模型把回退链吃光，
      // 导致真正可用的其它平台（即便评测分略低）永远轮不到。多余候选追加在尾部，仍可兜底。
      const perProvider = new Map();
      const primary = [];
      const overflow = [];
      for (const c of pool) {
        const used = perProvider.get(c.providerId) ?? 0;
        if (used < 2) { primary.push(c); perProvider.set(c.providerId, used + 1); } else overflow.push(c);
      }
      pool = primary.concat(overflow);
    } else if (chosenStrategy === 'largest') {
      const ctx = (c) => (c.contextScore == null ? -Infinity : Number(c.contextScore));
      const bench = (c) => (c.benchScore == null ? -Infinity : Number(c.benchScore));
      pool.sort((a, b) => ctx(b) - ctx(a) || bench(b) - bench(a) || a.prefRank - b.prefRank || a.score - b.score);
    } else {
      pool.sort((a, b) => a.score - b.score);
    }

    // 智能探索：10% 概率把一个随机候选提到最前
    if (chosenStrategy === 'smart' && pool.length > 1 && Math.random() < 0.1) {
      const i = 1 + Math.floor(Math.random() * (pool.length - 1));
      pool.unshift(pool.splice(i, 1)[0]);
    }

    // 粘性：同一会话优先回到上次成功的平台/模型
    const sticky = this.stickyGet(sessionKey);
    if (profile.config?.sticky !== false && sticky) {
      const idx = pool.findIndex((c) => c.providerId === sticky.provider && c.upstreamModel === sticky.model);
      if (idx > 0) pool.unshift(pool.splice(idx, 1)[0]);
    }

    // 回退链：配置在 fallback.chain（按顺序追加，去重）
    const fb = this.store.getSetting('fallback.chain', []) ?? [];
    if (this.store.getSetting('fallback.enabled', true) !== false) {
      for (const item of fb) {
        if (!item?.provider || !this.router.providers[item.provider]) continue;
        if (pool.some((c) => c.providerId === item.provider && c.upstreamModel === (item.model ?? model))) continue;
        const p = this.router.providers[item.provider];
        pool.push({ providerId: item.provider, provider: p, upstreamModel: item.model ?? model, score: 1e6, strategy: chosenStrategy, fromFallback: true });
      }
    }

    // 评测最强是“最强且可用”：榜首模型可能因账号额度/模型下线而失败，必须比普通档尝试更深才能落到真有分的可用模型。
    const configuredAttempts = Math.max(1, Number(profile.config?.maxAttempts) || 6);
    const maxAttempts = chosenStrategy === 'benchmark' ? Math.min(Math.max(configuredAttempts, 16), Math.max(1, pool.length)) : configuredAttempts;
    const benchScored = pool.filter((c) => c.benchScore !== null && c.benchScore !== undefined).length;
    const meta = {
      profile: profile.id, profileName: profile.name, strategy: chosenStrategy,
      total: base.length, filtered: pool.length, blocked, group: !!group,
      auto: !!auto, autoModel: auto ? String(model) : null,
      sticky: !!sticky, maxAttempts,
      preferences: prefs.length,
      benchmark: this.leaderboard ? { rows: this.leaderboard.rows.length, scored: benchScored, fallback: benchScored === 0 } : null,
    };
    return { candidates: pool.slice(0, maxAttempts), meta };
  }

  /** 配额预测：按今日已用与最近一小时速率估计耗尽时间 */
  quotaForecast() {
    const out = [];
    for (const [id, p] of Object.entries(this.router.providers)) {
      const lim = p.limits ?? {};
      if (!lim.rpm && !lim.dailyRequests && !lim.dailyTokens) continue;
      const used = this.usedToday(id);
      const rateMin = this.store.ratePerMinute(id, 60);
      const cat = this.catalogEntry(id);
      const limits = { ...lim };
      let etaMinutes = null;
      if (lim.dailyRequests) {
        const left = Math.max(0, lim.dailyRequests - used.requests);
        etaMinutes = rateMin > 0 ? Math.round(left / rateMin) : null;
      }
      if (lim.dailyTokens) {
        const left = Math.max(0, lim.dailyTokens - used.tokens);
        const tokenRate = (used.tokens / Math.max(1, (Date.now() - new Date().setHours(0, 0, 0, 0)) / 60000));
        const eta = tokenRate > 0 ? Math.round(left / tokenRate) : null;
        etaMinutes = etaMinutes == null ? eta : Math.min(etaMinutes, eta);
      }
      out.push({
        provider: id, name: cat?.name ?? id, category: cat?.category ?? 'custom',
        limits, used, rpmUsed: this.store.attemptsSince(id, Date.now() - 60000),
        percent: lim.dailyRequests ? Math.min(100, Math.round((used.requests / lim.dailyRequests) * 100)) : null,
        etaMinutes, ratePerMinute: Math.round(rateMin * 100) / 100,
        remainingPercent: this.remainingPercent(id),
      });
    }
    return out.sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0));
  }
}