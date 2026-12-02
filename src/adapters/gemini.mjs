// Google Gemini generateContent 协议适配器
import {
  newRequest, newResponse, textPart, imagePart, toolCallPart, toolResultPart, reasoningPart,
  textOf, normalizeStopReason, mergeAdjacent,
} from '../ir.mjs';
import { sseData } from '../sse.mjs';

export const protocol = 'gemini';

function partsToIR(parts = []) {
  return parts.flatMap((p) => {
    if (typeof p === 'string') return [textPart(p)];
    if (p.text != null) return [textPart(p.text)];
    if (p.inlineData) return [imagePart({ mediaType: p.inlineData.mimeType, data: p.inlineData.data })];
    if (p.fileData) return [imagePart({ url: p.fileData.fileUri })];
    if (p.functionCall) return [toolCallPart(`call_${p.functionCall.name}_${Math.random().toString(36).slice(2, 8)}`, p.functionCall.name, p.functionCall.args ?? {})];
    if (p.functionResponse) {
      const r = p.functionResponse.response ?? {};
      const text = typeof r === 'object' ? (r.result ?? r.content ?? JSON.stringify(r)) : String(r);
      return [toolResultPart(p.functionResponse.name, text)];
    }
    return [];
  });
}

export function parseRequest(body = {}) {
  const req = newRequest();
  req.model = body.model ?? null;
  const gc = body.generationConfig ?? {};
  req.maxTokens = gc.maxOutputTokens ?? null;
  req.temperature = gc.temperature ?? null;
  req.topP = gc.topP ?? null;
  req.stop = gc.stopSequences ?? [];
  req.stream = !!body.stream;

  req.system = body.systemInstruction ? textOf(partsToIR(body.systemInstruction.parts ?? [body.systemInstruction])) || null : null;
  req.messages = mergeAdjacent((body.contents ?? []).map((c) => ({
    role: c.role === 'model' ? 'assistant' : 'user',
    parts: partsToIR(c.parts),
  })).filter((m) => m.parts.length));

  const fns = (body.tools ?? []).flatMap((t) => t.functionDeclarations ?? []);
  req.tools = fns.filter((f) => f.name).map((f) => ({
    name: f.name, description: f.description ?? '', parameters: f.parameters ?? { type: 'object', properties: {} },
  }));

  const mode = body.toolConfig?.functionCallingConfig?.mode;
  if (mode === 'ANY') req.toolChoice = 'required';
  else if (mode === 'NONE') req.toolChoice = 'none';
  else if (mode === 'AUTO') req.toolChoice = 'auto';

  return req;
}

function toolNameResolver(messages) {
  const map = new Map();
  for (const m of messages) for (const p of m.parts) if (p.type === 'tool_call') map.set(p.id, p.name);
  return (id) => map.get(id) ?? id;
}

export function buildRequest(ir, { model, stream = ir.stream } = {}) {
  const resolveName = toolNameResolver(ir.messages);
  const contents = mergeAdjacent(ir.messages.filter((m) => m.parts.length)).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: m.parts.flatMap((p) => {
      if (p.type === 'text') return p.text ? [{ text: p.text }] : [];
      if (p.type === 'reasoning') return [];
      if (p.type === 'image') {
        return p.data
          ? [{ inlineData: { mimeType: p.mediaType || 'image/png', data: p.data } }]
          : [{ fileData: { mimeType: p.mediaType || 'image/png', fileUri: p.url } }];
      }
      if (p.type === 'tool_call') return [{ functionCall: { name: p.name, args: p.input ?? {} } }];
      if (p.type === 'tool_result') return [{ functionResponse: { name: resolveName(p.id), response: { result: textOf(p.content) } } }];
      return [];
    }),
  }));

  const body = { contents };
  if (ir.system) body.systemInstruction = { parts: [{ text: ir.system }] };
  const gc = {};
  if (ir.maxTokens != null) gc.maxOutputTokens = ir.maxTokens;
  if (ir.temperature != null) gc.temperature = ir.temperature;
  if (ir.topP != null) gc.topP = ir.topP;
  if (ir.stop?.length) gc.stopSequences = ir.stop;
  if (Object.keys(gc).length) body.generationConfig = gc;
  if (ir.tools?.length && ir.toolChoice !== 'none') {
    body.tools = [{ functionDeclarations: ir.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
    if (ir.toolChoice === 'required' || ir.toolChoice?.name) {
      body.toolConfig = { functionCallingConfig: { mode: 'ANY', ...(ir.toolChoice?.name ? { allowedFunctionNames: [ir.toolChoice.name] } : {}) } };
    }
  }
  return body;
}

function mapStopFromGemini(r) {
  const s = String(r ?? '').toUpperCase();
  if (s === 'STOP' || s === 'FINISH_REASON_UNSPECIFIED') return 'stop';
  if (s === 'MAX_TOKENS') return 'length';
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(s)) return 'content_filter';
  if (s === 'OTHER') return 'stop';
  return 'stop';
}

function mapStopToGemini(s) {
  if (s === 'length') return 'MAX_TOKENS';
  if (s === 'content_filter') return 'SAFETY';
  if (s === 'tool_use') return 'STOP';
  return 'STOP';
}

export function parseResponse(json = {}) {
  const resp = newResponse();
  resp.model = json.modelVersion ?? null;
  resp.id = json.responseId ?? null;
  const cand = json.candidates?.[0] ?? {};
  for (const p of cand.content?.parts ?? []) {
    if (p.text != null) {
      if (p.thought) resp.parts.push(reasoningPart(p.text));
      else resp.parts.push(textPart(p.text));
    } else if (p.functionCall) {
      resp.parts.push(toolCallPart(`call_${p.functionCall.name}_${Date.now()}`, p.functionCall.name, p.functionCall.args ?? {}));
    }
  }
  resp.stopReason = resp.parts.some((p) => p.type === 'tool_call') ? 'tool_use' : mapStopFromGemini(cand.finishReason);
  const u = json.usageMetadata ?? {};
  resp.usage = {
    input: u.promptTokenCount ?? 0,
    output: u.candidatesTokenCount ?? 0,
    cached: u.cachedContentTokenCount ?? 0,
    reasoning: u.thoughtsTokenCount ?? 0,
  };
  return resp;
}

export function encodeResponse(resp, { model } = {}) {
  const parts = resp.parts.flatMap((p) => {
    if (p.type === 'text') return p.text ? [{ text: p.text }] : [];
    if (p.type === 'reasoning') return [{ text: p.text, thought: true }];
    if (p.type === 'tool_call') return [{ functionCall: { name: p.name, args: p.input ?? {} } }];
    return [];
  });
  return {
    candidates: [{
      content: { role: 'model', parts: parts.length ? parts : [{ text: '' }] },
      finishReason: mapStopToGemini(resp.stopReason),
      index: 0,
    }],
    usageMetadata: {
      promptTokenCount: resp.usage.input ?? 0,
      candidatesTokenCount: resp.usage.output ?? 0,
      totalTokenCount: (resp.usage.input ?? 0) + (resp.usage.output ?? 0),
    },
    modelVersion: model ?? resp.model,
  };
}

export function parseStreamChunk(obj) {
  const out = [];
  const cand = obj.candidates?.[0];
  if (cand) {
    for (const p of cand.content?.parts ?? []) {
      if (p.text != null) out.push(p.thought ? { type: 'reasoning_delta', text: p.text } : { type: 'delta', text: p.text });
      else if (p.functionCall) {
        const idx = 0;
        out.push({ type: 'tool_start', index: idx, id: `call_${p.functionCall.name}`, name: p.functionCall.name });
        out.push({ type: 'tool_delta', index: idx, args: JSON.stringify(p.functionCall.args ?? {}) });
      }
    }
    if (cand.finishReason) out.push({ type: 'stop', stopReason: mapStopFromGemini(cand.finishReason) });
  }
  if (obj.usageMetadata) {
    out.push({
      type: 'usage',
      usage: {
        input: obj.usageMetadata.promptTokenCount ?? 0,
        output: obj.usageMetadata.candidatesTokenCount ?? 0,
        cached: obj.usageMetadata.cachedContentTokenCount ?? 0,
      },
    });
  }
  return out;
}

export function createStreamEncoder(ctx = {}) {
  const model = ctx.model;
  let usage = { input: 0, output: 0 };
  let stopped = false;
  const pendingTools = new Map();
  const chunk = (parts, extra = {}) => sseData({
    candidates: [{ content: { role: 'model', parts }, index: 0, ...extra }],
    ...(model ? { modelVersion: model } : {}),
  });
  return {
    encode(ev) {
      switch (ev.type) {
        case 'start': return '';
        case 'delta': return chunk([{ text: ev.text }]);
        case 'reasoning_delta': return chunk([{ text: ev.text, thought: true }]);
        case 'tool_start':
          pendingTools.set(ev.index ?? 0, { name: ev.name, args: '' });
          return '';
        case 'tool_delta': {
          const t = pendingTools.get(ev.index ?? 0);
          if (t) t.args += ev.args || '';
          return '';
        }
        case 'usage':
          if (ev.usage.input) usage.input = Math.max(usage.input, ev.usage.input);
          if (ev.usage.output) usage.output = Math.max(usage.output, ev.usage.output);
          return '';
        case 'stop': {
          if (stopped) return '';
          stopped = true;
          const parts = [];
          for (const t of pendingTools.values()) {
            let args = {};
            try { args = t.args ? JSON.parse(t.args) : {}; } catch { args = {}; }
            parts.push({ functionCall: { name: t.name, args } });
          }
          pendingTools.clear();
          const finalEvent = sseData({
            candidates: [{ content: { role: 'model', parts }, finishReason: mapStopToGemini(ev.stopReason), index: 0 }],
            usageMetadata: {
              promptTokenCount: usage.input,
              candidatesTokenCount: usage.output,
              totalTokenCount: usage.input + usage.output,
            },
          });
          return (parts.length ? chunk(parts) : '') + finalEvent;
        }
        case 'error':
          return sseData({ error: { code: 500, message: ev.message, status: 'UPSTREAM_ERROR' } });
        default: return '';
      }
    },
    done() { return ''; },
  };
}
