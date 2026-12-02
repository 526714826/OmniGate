// OpenAI Chat Completions 协议适配器
import {
  newRequest, newResponse, textPart, imagePart, toolCallPart, toolResultPart, reasoningPart,
  textOf, normalizeStopReason, mergeAdjacent,
} from '../ir.mjs';
import { sseData } from '../sse.mjs';

export const protocol = 'openai';

function parseDataUrl(url) {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(url || '');
  return m ? { mediaType: m[1], data: m[2] } : null;
}

function contentParts(content) {
  if (content == null) return [];
  if (typeof content === 'string') return [textPart(content)];
  if (Array.isArray(content)) {
    return content.flatMap((c) => {
      if (typeof c === 'string') return [textPart(c)];
      if (c.type === 'text') return [textPart(c.text)];
      if (c.type === 'image_url') {
        const url = c.image_url?.url ?? '';
        const d = parseDataUrl(url);
        return [imagePart(d ? { mediaType: d.mediaType, data: d.data } : { url })];
      }
      return [];
    });
  }
  return [textPart(String(content))];
}

export function parseRequest(body = {}) {
  const req = newRequest();
  req.model = body.model ?? null;
  req.stream = !!body.stream;
  req.maxTokens = body.max_completion_tokens ?? body.max_tokens ?? null;
  req.temperature = body.temperature ?? null;
  req.topP = body.top_p ?? null;
  req.stop = body.stop ? (Array.isArray(body.stop) ? body.stop : [body.stop]) : [];

  const sys = [];
  const msgs = [];
  for (const m of body.messages ?? []) {
    const role = m.role;
    if (role === 'system' || role === 'developer') {
      sys.push(textOf(contentParts(m.content)));
      continue;
    }
    if (role === 'tool' || role === 'function') {
      msgs.push({ role: 'user', parts: [toolResultPart(m.tool_call_id ?? m.name ?? 'call', m.content)] });
      continue;
    }
    if (role === 'assistant') {
      const parts = [];
      if (m.reasoning_content) parts.push(reasoningPart(m.reasoning_content));
      if (m.content) parts.push(...contentParts(m.content));
      for (const tc of m.tool_calls ?? []) {
        let input = {};
        try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { input = {}; }
        parts.push(toolCallPart(tc.id ?? 'call', tc.function?.name ?? '', input));
      }
      if (m.function_call) {
        let input = {};
        try { input = JSON.parse(m.function_call.arguments || '{}'); } catch { input = {}; }
        parts.push(toolCallPart('call', m.function_call.name ?? '', input));
      }
      msgs.push({ role: 'assistant', parts });
      continue;
    }
    msgs.push({ role: 'user', parts: contentParts(m.content) });
  }

  req.system = sys.filter(Boolean).join('\n\n') || null;
  req.messages = mergeAdjacent(msgs);

  req.tools = (body.tools ?? []).map((t) => ({
    name: t.function?.name ?? t.name,
    description: t.function?.description ?? t.description ?? '',
    parameters: t.function?.parameters ?? t.parameters ?? { type: 'object', properties: {} },
  })).filter((t) => t.name);

  const tc = body.tool_choice;
  if (tc === 'auto' || tc === 'none' || tc === 'required') req.toolChoice = tc;
  else if (tc && typeof tc === 'object') req.toolChoice = { name: tc.function?.name ?? tc.name };

  return req;
}

export function buildRequest(ir, { model, stream = ir.stream } = {}) {
  const messages = [];
  if (ir.system) messages.push({ role: 'system', content: ir.system });

  for (const m of ir.messages) {
    const results = m.parts.filter((p) => p.type === 'tool_result');
    for (const tr of results) {
      messages.push({ role: 'tool', tool_call_id: tr.id, content: textOf(tr.content) });
    }
    const rest = m.parts.filter((p) => p.type !== 'tool_result' && p.type !== 'reasoning');

    if (m.role === 'assistant') {
      const text = textOf(rest);
      const calls = rest.filter((p) => p.type === 'tool_call').map((p) => ({
        id: p.id,
        type: 'function',
        function: { name: p.name, arguments: JSON.stringify(p.input ?? {}) },
      }));
      if (!text && !calls.length) continue;
      const msg = { role: 'assistant', content: calls.length ? (text || null) : text };
      if (calls.length) msg.tool_calls = calls;
      messages.push(msg);
    } else {
      const blocks = rest.map((p) => {
        if (p.type === 'text') return { type: 'text', text: p.text };
        if (p.type === 'image') {
          const url = p.data ? `data:${p.mediaType || 'image/png'};base64,${p.data}` : p.url;
          return { type: 'image_url', image_url: { url } };
        }
        return null;
      }).filter(Boolean);
      if (!blocks.length) continue;
      const content = blocks.length === 1 && blocks[0].type === 'text' ? blocks[0].text : blocks;
      messages.push({ role: 'user', content });
    }
  }

  const body = { model, messages, stream: !!stream };
  if (ir.maxTokens != null) body.max_tokens = ir.maxTokens;
  if (ir.temperature != null) body.temperature = ir.temperature;
  if (ir.topP != null) body.top_p = ir.topP;
  if (ir.stop?.length) body.stop = ir.stop;
  if (ir.tools?.length) {
    body.tools = ir.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    body.tool_choice = ir.toolChoice === 'required' ? 'required'
      : ir.toolChoice === 'none' ? 'none'
      : ir.toolChoice?.name ? { type: 'function', function: { name: ir.toolChoice.name } }
      : 'auto';
  }
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

function mapStop(s) {
  if (s === 'length') return 'length';
  if (s === 'tool_use') return 'tool_calls';
  if (s === 'content_filter') return 'content_filter';
  return 'stop';
}

export function parseResponse(json = {}) {
  const resp = newResponse();
  resp.id = json.id ?? null;
  resp.model = json.model ?? null;
  const choice = json.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  if (msg.reasoning_content) resp.parts.push(reasoningPart(msg.reasoning_content));
  if (msg.content) resp.parts.push(textPart(msg.content));
  for (const tc of msg.tool_calls ?? []) {
    let input = {};
    try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { input = {}; }
    resp.parts.push(toolCallPart(tc.id ?? 'call', tc.function?.name ?? '', input));
  }
  if (msg.function_call) {
    let input = {};
    try { input = JSON.parse(msg.function_call.arguments || '{}'); } catch { input = {}; }
    resp.parts.push(toolCallPart('call', msg.function_call.name ?? '', input));
  }
  resp.stopReason = normalizeStopReason(choice.finish_reason);
  const u = json.usage ?? {};
  resp.usage = {
    input: u.prompt_tokens ?? 0,
    output: u.completion_tokens ?? 0,
    cached: u.prompt_tokens_details?.cached_tokens ?? 0,
    reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
  };
  return resp;
}

export function encodeResponse(resp, { model, created = Math.floor(Date.now() / 1000) } = {}) {
  const text = textOf(resp.parts);
  const reasoning = resp.parts.filter((p) => p.type === 'reasoning').map((p) => p.text).join('');
  const calls = resp.parts.filter((p) => p.type === 'tool_call').map((p) => ({
    id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input ?? {}) },
  }));
  const message = { role: 'assistant', content: calls.length ? (text || null) : text };
  if (reasoning) message.reasoning_content = reasoning;
  if (calls.length) message.tool_calls = calls;
  return {
    id: resp.id ?? `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created,
    model: model ?? resp.model,
    choices: [{ index: 0, message, finish_reason: mapStop(resp.stopReason) }],
    usage: {
      prompt_tokens: resp.usage.input ?? 0,
      completion_tokens: resp.usage.output ?? 0,
      total_tokens: (resp.usage.input ?? 0) + (resp.usage.output ?? 0),
      prompt_tokens_details: { cached_tokens: resp.usage.cached ?? 0 },
      completion_tokens_details: { reasoning_tokens: resp.usage.reasoning ?? 0 },
    },
  };
}

export function parseStreamChunk(obj) {
  const events = [];
  const choice = obj.choices?.[0];
  if (choice) {
    const d = choice.delta ?? {};
    if (d.reasoning_content) events.push({ type: 'reasoning_delta', text: d.reasoning_content });
    if (d.content) events.push({ type: 'delta', text: d.content });
    for (const tc of d.tool_calls ?? []) {
      const idx = tc.index ?? 0;
      if (tc.id || tc.function?.name) events.push({ type: 'tool_start', index: idx, id: tc.id, name: tc.function?.name });
      if (tc.function?.arguments) events.push({ type: 'tool_delta', index: idx, args: tc.function.arguments });
    }
    if (choice.finish_reason) events.push({ type: 'stop', stopReason: normalizeStopReason(choice.finish_reason) });
  }
  if (obj.usage) {
    events.push({
      type: 'usage',
      usage: {
        input: obj.usage.prompt_tokens ?? 0,
        output: obj.usage.completion_tokens ?? 0,
        cached: obj.usage.prompt_tokens_details?.cached_tokens ?? 0,
        reasoning: obj.usage.completion_tokens_details?.reasoning_tokens ?? 0,
      },
    });
  }
  return events;
}

export function createStreamEncoder(ctx) {
  const { id = `chatcmpl-${Date.now()}`, model, created = Math.floor(Date.now() / 1000) } = ctx ?? {};
  const base = { id, object: 'chat.completion.chunk', created, model };
  return {
    encode(ev) {
      switch (ev.type) {
        case 'start':
          return sseData({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
        case 'delta':
          return sseData({ ...base, choices: [{ index: 0, delta: { content: ev.text }, finish_reason: null }] });
        case 'reasoning_delta':
          return sseData({ ...base, choices: [{ index: 0, delta: { reasoning_content: ev.text }, finish_reason: null }] });
        case 'tool_start':
          return sseData({
            ...base,
            choices: [{ index: 0, delta: { tool_calls: [{ index: ev.index, id: ev.id, type: 'function', function: { name: ev.name ?? '', arguments: '' } }] }, finish_reason: null }],
          });
        case 'tool_delta':
          return sseData({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: ev.index, function: { arguments: ev.args } }] }, finish_reason: null }] });
        case 'stop':
          return sseData({ ...base, choices: [{ index: 0, delta: {}, finish_reason: mapStop(ev.stopReason) }] });
        case 'usage':
          return sseData({
            ...base,
            choices: [],
            usage: {
              prompt_tokens: ev.usage.input ?? 0,
              completion_tokens: ev.usage.output ?? 0,
              total_tokens: (ev.usage.input ?? 0) + (ev.usage.output ?? 0),
            },
          });
        case 'error':
          return sseData({ error: { message: ev.message, type: 'upstream_error' } });
        default:
          return '';
      }
    },
    done() { return 'data: [DONE]\n\n'; },
  };
}
