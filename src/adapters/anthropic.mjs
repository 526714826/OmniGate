// Anthropic Messages 协议适配器
import {
  newRequest, newResponse, textPart, imagePart, toolCallPart, toolResultPart, reasoningPart,
  textOf, normalizeStopReason, mergeAdjacent,
} from '../ir.mjs';
import { sseEvent } from '../sse.mjs';

export const protocol = 'anthropic';

function blocksToParts(content) {
  if (content == null) return [];
  if (typeof content === 'string') return [textPart(content)];
  return content.flatMap((b) => {
    if (typeof b === 'string') return [textPart(b)];
    switch (b.type) {
      case 'text': return [textPart(b.text)];
      case 'thinking': return [reasoningPart(b.thinking)];
      case 'image': {
        const s = b.source ?? {};
        if (s.type === 'base64') return [imagePart({ mediaType: s.media_type, data: s.data })];
        if (s.type === 'url') return [imagePart({ url: s.url })];
        return [];
      }
      case 'tool_use': return [toolCallPart(b.id, b.name, b.input ?? {})];
      case 'tool_result': {
        const inner = typeof b.content === 'string' ? [textPart(b.content)] : blocksToParts(b.content);
        return [toolResultPart(b.tool_use_id, inner, !!b.is_error)];
      }
      default: return [];
    }
  });
}

export function parseRequest(body = {}) {
  const req = newRequest();
  req.model = body.model ?? null;
  req.stream = !!body.stream;
  req.maxTokens = body.max_tokens ?? null;
  req.temperature = body.temperature ?? null;
  req.topP = body.top_p ?? null;
  req.stop = body.stop_sequences ?? [];

  const sys = typeof body.system === 'string' ? body.system : textOf(blocksToParts(body.system));
  req.system = sys || null;

  req.messages = mergeAdjacent((body.messages ?? []).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    parts: blocksToParts(m.content),
  })).filter((m) => m.parts.length));

  req.tools = (body.tools ?? []).filter((t) => t.name).map((t) => ({
    name: t.name,
    description: t.description ?? '',
    parameters: t.input_schema ?? { type: 'object', properties: {} },
  }));

  const tc = body.tool_choice;
  if (tc?.type === 'any') req.toolChoice = 'required';
  else if (tc?.type === 'tool') req.toolChoice = { name: tc.name };
  else if (tc?.type === 'none') req.toolChoice = 'none';
  else if (tc) req.toolChoice = 'auto';

  return req;
}

export function buildRequest(ir, { model, stream = ir.stream } = {}) {
  const messages = mergeAdjacent(ir.messages.filter((m) => m.parts.length)).map((m) => {
    const blocks = m.parts.flatMap((p) => {
      if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
      if (p.type === 'reasoning') return [{ type: 'thinking', thinking: p.text, signature: '' }];
      if (p.type === 'image') {
        return p.data
          ? [{ type: 'image', source: { type: 'base64', media_type: p.mediaType || 'image/png', data: p.data } }]
          : [{ type: 'image', source: { type: 'url', url: p.url } }];
      }
      if (p.type === 'tool_call') return [{ type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} }];
      if (p.type === 'tool_result') {
        return [{ type: 'tool_result', tool_use_id: p.id, content: textOf(p.content) || ' ', ...(p.isError ? { is_error: true } : {}) }];
      }
      return [];
    });
    return { role: m.role, content: blocks.length ? blocks : [{ type: 'text', text: '' }] };
  });

  const body = {
    model,
    max_tokens: ir.maxTokens ?? 4096,
    messages,
    stream: !!stream,
  };
  if (ir.system) body.system = ir.system;
  if (ir.temperature != null) body.temperature = ir.temperature;
  if (ir.topP != null) body.top_p = ir.topP;
  if (ir.stop?.length) body.stop_sequences = ir.stop;
  if (ir.tools?.length && ir.toolChoice !== 'none') {
    body.tools = ir.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    body.tool_choice = ir.toolChoice === 'required' ? { type: 'any' }
      : ir.toolChoice?.name ? { type: 'tool', name: ir.toolChoice.name }
      : { type: 'auto' };
  }
  return body;
}

function mapStopToAnthropic(s) {
  if (s === 'length') return 'max_tokens';
  if (s === 'tool_use') return 'tool_use';
  return 'end_turn';
}

export function parseResponse(json = {}) {
  const resp = newResponse();
  resp.id = json.id ?? null;
  resp.model = json.model ?? null;
  const content = json.content ?? [];
  for (const b of content) {
    if (b.type === 'text') resp.parts.push(textPart(b.text));
    else if (b.type === 'thinking') resp.parts.push(reasoningPart(b.thinking));
    else if (b.type === 'tool_use') resp.parts.push(toolCallPart(b.id, b.name, b.input ?? {}));
  }
  resp.stopReason = normalizeStopReason(json.stop_reason);
  const u = json.usage ?? {};
  resp.usage = {
    input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    output: u.output_tokens ?? 0,
    cached: u.cache_read_input_tokens ?? 0,
  };
  return resp;
}

export function encodeResponse(resp, { model } = {}) {
  const content = resp.parts.flatMap((p) => {
    if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
    if (p.type === 'reasoning') return [{ type: 'thinking', thinking: p.text, signature: '' }];
    if (p.type === 'tool_call') return [{ type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} }];
    return [];
  });
  return {
    id: resp.id ?? `msg_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model: model ?? resp.model,
    content: content.length ? content : [{ type: 'text', text: '' }],
    stop_reason: mapStopToAnthropic(resp.stopReason),
    stop_sequence: null,
    usage: { input_tokens: resp.usage.input ?? 0, output_tokens: resp.usage.output ?? 0 },
  };
}

// 上游 Anthropic SSE 事件 -> IR 事件
export function parseStreamChunk(ev) {
  const out = [];
  const type = ev.type;
  if (type === 'message_start') {
    const u = ev.message?.usage ?? {};
    out.push({ type: 'start', id: ev.message?.id, model: ev.message?.model });
    out.push({ type: 'usage', usage: { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) } });
  } else if (type === 'content_block_start') {
    const b = ev.content_block ?? {};
    if (b.type === 'tool_use') out.push({ type: 'tool_start', index: ev.index, id: b.id, name: b.name });
    else if (b.type === 'thinking') out.push({ type: 'reasoning_start', index: ev.index });
  } else if (type === 'content_block_delta') {
    const d = ev.delta ?? {};
    if (d.type === 'text_delta') out.push({ type: 'delta', text: d.text });
    else if (d.type === 'input_json_delta') out.push({ type: 'tool_delta', index: ev.index, args: d.partial_json });
    else if (d.type === 'thinking_delta') out.push({ type: 'reasoning_delta', text: d.thinking });
  } else if (type === 'message_delta') {
    if (ev.delta?.stop_reason) out.push({ type: 'stop', stopReason: normalizeStopReason(ev.delta.stop_reason) });
    if (ev.usage?.output_tokens != null) out.push({ type: 'usage', usage: { output: ev.usage.output_tokens } });
  } else if (type === 'error') {
    out.push({ type: 'error', message: ev.error?.message ?? 'upstream error' });
  }
  return out;
}

// IR 事件 -> Anthropic SSE（供 Anthropic 入口客户端使用）
export function createStreamEncoder(ctx = {}) {
  const id = ctx.id ?? `msg_${Date.now()}`;
  const model = ctx.model;
  let started = false;
  let nextIndex = 0;
  let textIndex = null;
  const open = new Set();
  const toolMap = new Map();
  let usage = { input: 0, output: 0 };
  let stopped = false;

  const start = () => {
    if (started) return '';
    started = true;
    return sseEvent('message_start', {
      type: 'message_start',
      message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: usage.input, output_tokens: 0 } },
    });
  };
  const closeBlocks = () => {
    let s = '';
    for (const i of [...open].sort((a, b) => a - b)) {
      s += sseEvent('content_block_stop', { type: 'content_block_stop', index: i });
      open.delete(i);
    }
    return s;
  };

  return {
    encode(ev) {
      switch (ev.type) {
        case 'start': {
          const s = start();
          if (ev.id) ctx.id = ev.id;
          return s;
        }
        case 'delta': {
          let s = start();
          if (textIndex === null) {
            textIndex = nextIndex++;
            open.add(textIndex);
            s += sseEvent('content_block_start', { type: 'content_block_start', index: textIndex, content_block: { type: 'text', text: '' } });
          }
          s += sseEvent('content_block_delta', { type: 'content_block_delta', index: textIndex, delta: { type: 'text_delta', text: ev.text } });
          return s;
        }
        case 'tool_start': {
          let s = start();
          const idx = nextIndex++;
          toolMap.set(ev.index, idx);
          open.add(idx);
          s += sseEvent('content_block_start', {
            type: 'content_block_start',
            index: idx,
            content_block: { type: 'tool_use', id: ev.id, name: ev.name, input: {} },
          });
          return s;
        }
        case 'tool_delta': {
          const idx = toolMap.get(ev.index);
          if (idx == null) return '';
          return sseEvent('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: ev.args } });
        }
        case 'reasoning_delta':
          return start() + sseEvent('content_block_delta', { type: 'content_block_delta', index: textIndex ?? 0, delta: { type: 'thinking_delta', thinking: ev.text } });
        case 'usage':
          if (ev.usage.input) usage.input = Math.max(usage.input, ev.usage.input);
          if (ev.usage.output) usage.output = Math.max(usage.output, ev.usage.output);
          return '';
        case 'stop': {
          if (stopped) return '';
          stopped = true;
          return start() + closeBlocks()
            + sseEvent('message_delta', { type: 'message_delta', delta: { stop_reason: mapStopToAnthropic(ev.stopReason), stop_sequence: null }, usage: { output_tokens: usage.output } })
            + sseEvent('message_stop', { type: 'message_stop' });
        }
        case 'error':
          return start() + sseEvent('error', { type: 'error', error: { type: 'upstream_error', message: ev.message } });
        default:
          return '';
      }
    },
    close() {
      return this.encode({ type: 'stop', stopReason: 'stop' });
    },
    done() { return ''; },
  };
}
