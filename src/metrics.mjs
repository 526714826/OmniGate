// Prometheus 指标（零依赖）
export class Metrics {
  constructor() {
    this.counters = new Map();
    this.gauges = new Map();
    this.latency = new Map(); // provider -> {sum, count}
    this.started = Date.now();
  }

  key(name, labels) {
    const l = Object.entries(labels ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}="${String(v).replace(/"/g, '\\"')}"`)
      .join(',');
    return l ? `${name}{${l}}` : name;
  }

  inc(name, labels, v = 1) {
    const k = this.key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + v);
  }

  gauge(name, labels, v) {
    this.gauges.set(this.key(name, labels), v);
  }

  observeLatency(provider, ms) {
    const e = this.latency.get(provider) ?? { sum: 0, count: 0 };
    e.sum += ms; e.count += 1;
    this.latency.set(provider, e);
  }

  render() {
    const lines = [];
    lines.push('# HELP omnigate_requests_total Total requests');
    lines.push('# TYPE omnigate_requests_total counter');
    for (const [k, v] of this.counters) if (k.startsWith('omnigate_requests_total')) lines.push(`${k} ${v}`);
    lines.push('# TYPE omnigate_tokens_total counter');
    for (const [k, v] of this.counters) if (k.startsWith('omnigate_tokens_total')) lines.push(`${k} ${v}`);
    lines.push('# TYPE omnigate_cost_usd_total counter');
    for (const [k, v] of this.counters) if (k.startsWith('omnigate_cost_usd_total')) lines.push(`${k} ${v}`);
    lines.push('# TYPE omnigate_cache_hits_total counter');
    for (const [k, v] of this.counters) if (k.startsWith('omnigate_cache_')) lines.push(`${k} ${v}`);
    lines.push('# TYPE omnigate_provider_latency_ms summary');
    for (const [p, e] of this.latency) {
      lines.push(`omnigate_provider_latency_ms_sum{provider="${p}"} ${e.sum}`);
      lines.push(`omnigate_provider_latency_ms_count{provider="${p}"} ${e.count}`);
    }
    lines.push('# TYPE omnigate_uptime_seconds gauge');
    lines.push(`omnigate_uptime_seconds ${Math.floor((Date.now() - this.started) / 1000)}`);
    for (const [k, v] of this.gauges) lines.push(`${k} ${v}`);
    return lines.join('\n') + '\n';
  }
}
