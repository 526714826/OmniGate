// 路由策略引擎：能力过滤 -> 冷却过滤 -> 打分 -> 熔断 -> fallback
export class Router {
  constructor({ providers, aliases, settings }) {
    this.providers = providers;
    this.aliases = aliases;
    this.settings = settings?.router ?? settings ?? {};
    this.breaker = new Map();
    this.cooldowns = new Map(); // "provider|model" -> { until, reason }：额度用尽后冷却到平台重置
    this.latency = new Map();
    this.rr = 0;
  }

  aliasFor(model) {
    if (this.aliases[model]) return this.aliases[model];
    // 通配别名：键以 * 结尾时按前缀匹配，最长前缀优先
    let best = null;
    let bestLen = -1;
    for (const [k, v] of Object.entries(this.aliases)) {
      if (!k.endsWith('*')) continue;
      const prefix = k.slice(0, -1);
      if (model.startsWith(prefix) && prefix.length > bestLen) { best = v; bestLen = prefix.length; }
    }
    return best;
  }

  cands(model) {
    const alias = this.aliasFor(model);
    const mapModel = (m) => (m === '*' || m == null ? model : String(m).replaceAll('{model}', model));
    if (alias) {
      if (alias.candidates) return alias.candidates.map((c) => ({ provider: c.provider, model: mapModel(c.model) }));
      if (alias.provider) return [{ provider: alias.provider, model: mapModel(alias.model) }];
    }
    if (model.includes('/')) {
      const [pid, ...rest] = model.split('/');
      if (this.providers[pid]) return [{ provider: pid, model: rest.join('/') }];
    }
    const out = [];
    for (const [pid, p] of Object.entries(this.providers)) {
      if (p.models.includes(model)) out.push({ provider: pid, model });
    }
    return out;
  }

  pairKey(pid, model) {
    return pid + '|' + (model ?? '*');
  }

  cooldownUntil(pid, model) {
    const key = this.pairKey(pid, model);
    const hit = this.cooldowns.get(key);
    if (hit && hit.until > Date.now()) return hit.until;
    if (hit) this.cooldowns.delete(key);
    return 0;
  }

  setCooldown(pid, model, until, reason) {
    if (!until || until <= Date.now()) return;
    this.cooldowns.set(this.pairKey(pid, model), { until, reason: reason ?? 'quota', provider: pid, model });
  }

  cooldownsView() {
    const now = Date.now();
    return [...this.cooldowns.entries()]
      .filter(([, v]) => v.until > now)
      .map(([key, v]) => ({ key, provider: v.provider, model: v.model, reason: v.reason, until: v.until, secondsLeft: Math.ceil((v.until - now) / 1000) }))
      .sort((a, b) => a.until - b.until);
  }

  isOpen(pid) {
    const b = this.breaker.get(pid);
    return !!b && b.openUntil > Date.now();
  }

  /** detail: { model, until, reason } —— 额度类失败可带精确重置时间 */
  report(pid, ok, latencyMs, detail = {}) {
    const b = this.breaker.get(pid) ?? { failures: 0, openUntil: 0 };
    if (ok) {
      b.failures = 0; b.openUntil = 0;
      if (detail.model) this.cooldowns.delete(this.pairKey(pid, detail.model));
    } else {
      if (detail.model && detail.until) this.setCooldown(pid, detail.model, detail.until, detail.reason);
      b.failures += 1;
      if (b.failures >= this.settings.failureThreshold) {
        b.openUntil = Date.now() + this.settings.cooldownMs;
        b.failures = 0;
      }
    }
    this.breaker.set(pid, b);
    if (ok && latencyMs != null) {
      const prev = this.latency.get(pid);
      this.latency.set(pid, prev == null ? latencyMs : prev * 0.8 + latencyMs * 0.2);
    }
  }

  /** 让 quota 策略有真实数据源：最近窗口的各平台 token 用量（用得少的优先） */
  setUsage(rows) {
    this.usage = new Map((rows || []).map((r) => [r.provider, Number(r.inp || 0) + Number(r.out || 0)]));
  }

  score(pid, strategy) {
    const p = this.providers[pid];
    const base = p.priority ?? 100;
    switch (strategy) {
      case 'cost': return (p.pricing?.output ?? 0) * 1000 + (p.pricing?.input ?? 0);
      case 'latency': return this.latency.get(pid) ?? 100000;
      case 'quota': return this.usage?.get(pid) ?? 0;
      case 'round_robin': return this.rr++ % 1000;
      default: return base;
    }
  }

  plan(model, requirements = {}) {
    const list = this.cands(model);
    if (!list.length) throw Object.assign(new Error(`no provider serves model: ${model}`), { code: 'MODEL_NOT_FOUND' });
    const required = new Set(requirements.caps ?? ['text']);
    required.delete('text');

    const alias = this.aliasFor(model);
    const strategy = requirements.strategy ?? alias?.strategy ?? this.settings.defaultStrategy ?? 'priority';

    const scored = [];
    const cooled = [];
    for (const c of list) {
      const p = this.providers[c.provider];
      if (!p) continue;
      const caps = new Set(p.capabilities ?? ['text']);
      let ok = true;
      for (const r of required) if (!caps.has(r)) { ok = false; break; }
      if (!ok) continue;
      if (this.isOpen(c.provider)) continue;
      const row = { providerId: c.provider, provider: p, upstreamModel: c.model, score: this.score(c.provider, strategy), strategy };
      const until = this.cooldownUntil(c.provider, c.model);
      if (until) cooled.push({ ...row, cooldownUntil: until });
      else scored.push(row);
    }
    // 冷却中的候选排到最后：其它候选都不可用时仍允许尝试（软失败，避免整池停摆）
    if (!scored.length && cooled.length) {
      return cooled.sort((a, b) => a.cooldownUntil - b.cooldownUntil).map((c) => ({ ...c, strategy: 'cooldown-forced' }));
    }
    // 有新鲜候选时，冷却候选完全不参与（避免白撞 429）

    if (!scored.length) {
      // 全部熔断时退化为可用列表（软失败）
      const fallback = list.filter((c) => this.providers[c.provider]).map((c) => ({
        providerId: c.provider, provider: this.providers[c.provider], upstreamModel: c.model, score: 0, strategy: 'forced',
      }));
      if (!fallback.length) throw Object.assign(new Error(`no capable provider for model: ${model}`), { code: 'NO_CAPABLE_PROVIDER' });
      return fallback;
    }
    scored.sort((a, b) => a.score - b.score);
    return scored;
  }
}
