// 内容守卫（guardrails）：输入/输出双向检查、PII 脱敏、模型黑名单、长度上限。
// 设计原则：默认关闭；规则全部来自设置，缺省不做任何改写。

export const DEFAULT_GUARDRAILS = {
  enabled: false,
  denyModels: [],
  blockPatterns: [],
  outputPatterns: [],
  pii: false,
  maxInputChars: 400000,
  onPii: 'redact',
};

const PII_RULES = [
  { name: 'EMAIL', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  { name: 'PHONE', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { name: 'CARD', re: /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g },
  { name: 'API_KEY', re: /sk-[A-Za-z0-9_-]{16,}/g },
  { name: 'BEARER', re: /Bearer\s+[A-Za-z0-9._-]{16,}/g },
];

export function getGuardrails(store) {
  const raw = store?.getSetting?.('guardrails', {}) ?? {};
  return normalizeGuardrails(raw);
}

export function normalizeGuardrails(raw = {}) {
  const cfg = { ...DEFAULT_GUARDRAILS, ...(raw && typeof raw === 'object' ? raw : {}) };
  cfg.enabled = !!cfg.enabled;
  cfg.pii = !!cfg.pii;
  cfg.onPii = cfg.onPii === 'block' ? 'block' : 'redact';
  cfg.maxInputChars = Math.max(1000, Number(cfg.maxInputChars) || DEFAULT_GUARDRAILS.maxInputChars);
  cfg.denyModels = toList(cfg.denyModels);
  cfg.blockPatterns = toList(cfg.blockPatterns);
  cfg.outputPatterns = toList(cfg.outputPatterns);
  return cfg;
}

export function setGuardrails(store, patch = {}) {
  const next = normalizeGuardrails({ ...getGuardrails(store), ...(patch || {}) });
  store.setSetting('guardrails', next);
  return next;
}

function toList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function compileAll(list) {
  const out = [];
  for (const item of list) {
    try { out.push({ source: item, re: new RegExp(item, 'i') }); } catch { /* 无效正则跳过，不阻塞请求 */ }
  }
  return out;
}

function modelDenied(model, denyModels) {
  const m = String(model ?? '').toLowerCase();
  return denyModels.some((d) => {
    const p = String(d).toLowerCase();
    if (p.endsWith('*')) return m.startsWith(p.slice(0, -1));
    return m === p;
  });
}

function redactText(text, cfg) {
  if (cfg.onPii === 'block') return { text, hits: 0, blockedHit: findPii(text) };
  let out = text;
  let hits = 0;
  for (const rule of PII_RULES) {
    out = out.replace(rule.re, () => { hits++; return '[' + rule.name + ']'; });
  }
  return { text: out, hits, blockedHit: null };
}

function findPii(text) {
  for (const rule of PII_RULES) {
    rule.re.lastIndex = 0;
    const m = rule.re.exec(text);
    if (m) return { rule: rule.name, sample: m[0].slice(0, 4) + '***' };
  }
  return null;
}

function textOfParts(parts) {
  const chunks = [];
  for (const p of parts ?? []) if (p?.type === 'text' && typeof p.text === 'string') chunks.push(p.text);
  return chunks.join('\n');
}

/**
 * 检查并就地改写 IR 请求。
 * @returns {{blocked:boolean, status?:number, code?:string, message?:string, redactions:number, rules:string[]}}
 */
export function inspectRequest(ir, cfg, now = Date.now()) {
  const out = { blocked: false, redactions: 0, rules: [] };
  if (!cfg?.enabled) return out;
  if (modelDenied(ir?.model, cfg.denyModels)) {
    return { ...out, blocked: true, status: 403, code: 'GUARDRAIL_MODEL_DENIED', message: 'model is blocked by guardrails: ' + String(ir?.model) };
  }
  const partsText = textOfParts(ir?.messages?.flatMap((m) => m.parts ?? []));
  const full = String(ir?.system ?? '') + '\n' + partsText;
  if (full.length > cfg.maxInputChars) {
    return { ...out, blocked: true, status: 413, code: 'GUARDRAIL_INPUT_TOO_LARGE', message: 'input exceeds guardrail limit (' + full.length + ' > ' + cfg.maxInputChars + ')' };
  }
  for (const rule of compileAll(cfg.blockPatterns)) {
    if (rule.re.test(full)) {
      return { ...out, blocked: true, status: 403, code: 'GUARDRAIL_INPUT_BLOCKED', message: 'input matched guardrail rule: ' + rule.source, rules: [rule.source] };
    }
  }
  if (!cfg.pii) return out;
  if (cfg.onPii === 'block') {
    const hit = findPii(full);
    if (hit) return { ...out, blocked: true, status: 403, code: 'GUARDRAIL_PII_BLOCKED', message: 'input contains PII (' + hit.rule + ')', rules: [hit.rule] };
  }
  if (typeof ir.system === 'string' && ir.system) {
    const r = redactText(ir.system, cfg);
    ir.system = r.text;
    out.redactions += r.hits;
  }
  for (const m of ir.messages ?? []) {
    for (const p of m.parts ?? []) {
      if (p?.type === 'text' && typeof p.text === 'string') {
        const r = redactText(p.text, cfg);
        p.text = r.text;
        out.redactions += r.hits;
      }
    }
  }
  if (out.redactions) out.rules.push('PII');
  return out;
}

/**
 * 检查并就地改写上游响应（PII 脱敏）。
 * @returns {{blocked:boolean, status?:number, code?:string, message?:string, redactions:number}}
 */
export function inspectResponse(resp, cfg) {
  const out = { blocked: false, redactions: 0 };
  if (!cfg?.enabled) return out;
  const text = textOfParts(resp?.parts);
  for (const rule of compileAll(cfg.outputPatterns)) {
    if (rule.re.test(text)) {
      return { ...out, blocked: true, status: 403, code: 'GUARDRAIL_OUTPUT_BLOCKED', message: 'output matched guardrail rule: ' + rule.source };
    }
  }
  if (!cfg.pii || cfg.onPii === 'block') return out;
  for (const p of resp?.parts ?? []) {
    if (p?.type === 'text' && typeof p.text === 'string') {
      const r = redactText(p.text, cfg);
      p.text = r.text;
      out.redactions += r.hits;
    }
  }
  return out;
}

export function guardrailSummary(cfg) {
  return {
    enabled: !!cfg?.enabled,
    pii: !!cfg?.pii,
    onPii: cfg?.onPii ?? 'redact',
    denyModels: cfg?.denyModels?.length ?? 0,
    blockPatterns: cfg?.blockPatterns?.length ?? 0,
    outputPatterns: cfg?.outputPatterns?.length ?? 0,
    maxInputChars: cfg?.maxInputChars ?? DEFAULT_GUARDRAILS.maxInputChars,
  };
}
