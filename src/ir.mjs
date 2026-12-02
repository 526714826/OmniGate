// OmniGate IR — 协议无关的中间表示
// 消息内容统一为 parts 数组；任何协议都先归一到这里，再翻译出去。

export const ROLES = ['user', 'assistant'];

export function part(type, extra = {}) {
  return { type, ...extra };
}
export const textPart = (t) => part('text', { text: String(t ?? '') });
export const imagePart = (o) => part('image', o);
export const toolCallPart = (id, name, input) => part('tool_call', { id, name, input: input ?? {} });
export const toolResultPart = (id, content, isError = false) =>
  part('tool_result', { id, content: normalizeContent(content), isError });
export const reasoningPart = (t) => part('reasoning', { text: String(t ?? '') });

export function normalizeContent(c) {
  if (c == null) return [];
  if (typeof c === 'string') return [textPart(c)];
  if (Array.isArray(c)) return c.flatMap(normalizeContent);
  if (typeof c === 'object' && c.type) return [c];
  return [textPart(String(c))];
}

export function newRequest() {
  return {
    model: null,
    system: null,
    messages: [],
    tools: [],
    toolChoice: null, // 'auto' | 'none' | 'required' | { name }
    maxTokens: null,
    temperature: null,
    topP: null,
    stop: [],
    stream: false,
  };
}

export function newResponse() {
  return { id: null, model: null, parts: [], stopReason: null, usage: { input: 0, output: 0 } };
}

export function addUsage(usage, delta = {}) {
  for (const k of ['input', 'output', 'cached', 'reasoning']) {
    if (typeof delta[k] === 'number' && Number.isFinite(delta[k])) {
      if (k === 'cached' || k === 'reasoning') usage[k] = Math.max(usage[k] || 0, delta[k]);
      else usage[k] = (usage[k] || 0) + delta[k];
    }
  }
  return usage;
}

export function textOf(parts) {
  return parts.filter((p) => p.type === 'text').map((p) => p.text).join('');
}

export function partsOfType(parts, type) {
  return parts.filter((p) => p.type === type);
}

// 合并相邻同角色消息（Anthropic/Gemini 要求交替）
export function mergeAdjacent(messages) {
  const out = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.parts.push(...m.parts);
    else out.push({ role: m.role, parts: [...m.parts] });
  }
  return out;
}

export const STOP_REASONS = ['stop', 'length', 'tool_use', 'content_filter', 'error'];

export function normalizeStopReason(r) {
  if (!r) return 'stop';
  const s = String(r).toLowerCase();
  if (['stop', 'end_turn', 'stop_sequence', 'complete', 'finish_reason_unspecified'].includes(s)) return 'stop';
  if (['length', 'max_tokens', 'max_output_tokens'].includes(s)) return 'length';
  if (['tool_use', 'tool_calls', 'function_call', 'function_calls'].includes(s)) return 'tool_use';
  if (['content_filter', 'safety', 'blocklist', 'prohibited_content', 'spii', 'recitation'].includes(s)) return 'content_filter';
  if (['error', 'failed'].includes(s)) return 'error';
  return 'stop';
}
