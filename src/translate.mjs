// 协议翻译分发层
import * as openai from './adapters/openai.mjs';
import * as anthropic from './adapters/anthropic.mjs';
import * as gemini from './adapters/gemini.mjs';

export const adapters = { openai, anthropic, gemini };

export function getAdapter(protocol) {
  const a = adapters[protocol];
  if (!a) throw new Error(`unknown protocol: ${protocol}`);
  return a;
}

export function parseIngress(protocol, body) {
  return getAdapter(protocol).parseRequest(body);
}

export function buildEgress(protocol, ir, opts) {
  return getAdapter(protocol).buildRequest(ir, opts);
}

export function parseEgressResponse(protocol, json) {
  return getAdapter(protocol).parseResponse(json);
}

export function encodeIngressResponse(protocol, resp, ctx) {
  return getAdapter(protocol).encodeResponse(resp, ctx);
}

export function parseStreamChunk(protocol, obj) {
  return getAdapter(protocol).parseStreamChunk(obj);
}

export function createStreamEncoder(protocol, ctx) {
  return getAdapter(protocol).createStreamEncoder(ctx);
}

// 请求所需能力推断
export function inferRequirements(ir) {
  const caps = new Set(['text']);
  let hasImage = false;
  let hasToolResult = false;
  let chars = (ir.system?.length ?? 0);
  for (const m of ir.messages) {
    for (const p of m.parts) {
      if (p.type === 'image') hasImage = true;
      if (p.type === 'tool_result') hasToolResult = true;
      if (p.type === 'text') chars += p.text.length;
    }
  }
  if (hasImage) caps.add('vision');
  if (ir.tools?.length) caps.add('tools');
  if (hasToolResult) caps.add('tools');
  // 长上下文是模型/请求侧约束，不是平台能力；放进 caps 会让所有 provider 被硬过滤成 404。
  return { caps: [...caps], approxTokens: Math.ceil(chars / 3), longPrompt: chars > 20000 };
}
