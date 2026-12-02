// 协议兼容层：补齐 OpenAI Responses / 旧版 Completions / Ollama / 计数 / MCP / 检索 / 重排
// 设计原则：纯函数 + 注入式 IO，HTTP 接线留在 server.mjs，便于单测。

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

export function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  let cjk = 0;
  for (const ch of s) if (CJK_RE.test(ch)) cjk++;
  return Math.max(1, Math.ceil(cjk * 0.9 + (s.length - cjk) / 4));
}

function partsText(parts) {
  if (typeof parts === 'string') return parts;
  if (!Array.isArray(parts)) return '';
  return parts.map((p) => (typeof p === 'string' ? p : (p?.text ?? ''))).join('\n');
}

export function countTokensFor(req = {}) {
  let n = 4;
  const sys = req.system ?? req.instructions ?? '';
  if (typeof sys === 'string') n += estimateTokens(sys);
  else if (Array.isArray(sys)) n += estimateTokens(partsText(sys));
  const list = req.messages ?? req.contents ?? [];
  for (const m of Array.isArray(list) ? list : []) {
    n += 4;
    const content = m?.content ?? m?.parts ?? m?.text ?? '';
    if (Array.isArray(content)) {
      for (const p of content) {
        if (p?.type === 'image' || p?.type === 'image_url' || p?.inlineData || p?.inline_data) n += 800;
        else n += estimateTokens(p?.text ?? p?.content ?? '');
      }
    } else n += estimateTokens(content);
  }
  if (req.tools?.length) n += estimateTokens(JSON.stringify(req.tools));
  if (req.prompt != null) n += estimateTokens(req.prompt);
  return n;
}

export function buildModelCards({ providers = {}, aliases = {}, catalog = null, created = null } = {}) {
  const stamp = created ?? Math.floor(Date.now() / 1000);
  const cards = [];
  const seen = new Set();
  for (const [pid, p] of Object.entries(providers)) {
    for (const raw of p.models ?? []) {
      const id = String(raw);
      if (seen.has(id)) continue;
      seen.add(id);
      cards.push({
        id, object: 'model', created: stamp, owned_by: pid,
        meta: {
          context_length: p.contextLength ?? null,
          vision: !!p.vision, tools: p.tools !== false, streaming: p.stream !== false,
          provider: pid, protocol: p.protocol ?? 'openai',
        },
      });
    }
  }
  for (const [name, alias] of Object.entries(aliases)) {
    if (seen.has(name)) continue;
    seen.add(name);
    cards.push({
      id: name, object: 'model', created: stamp, owned_by: 'omnigate',
      meta: { alias: true, candidates: (alias.candidates ?? []).length || (alias.provider ? 1 : 0), strategy: alias.strategy ?? null },
    });
  }
  return cards;
}

// ---------------- OpenAI Responses API ----------------
export function responsesToChat(body = {}) {
  const messages = [];
  if (body.instructions) messages.push({ role: 'system', content: body.instructions });
  const input = body.input;
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== 'object') { if (item != null) messages.push({ role: 'user', content: String(item) }); continue; }
      if (item.type === 'message' || item.role) {
        const role = item.role === 'developer' ? 'system' : (item.role ?? 'user');
        const content = item.content;
        if (Array.isArray(content)) {
          const parts = [];
          for (const c of content) {
            if (c?.type === 'input_text' || c?.type === 'text' || c?.type === 'output_text') parts.push({ type: 'text', text: c.text ?? '' });
            else if (c?.type === 'input_image' || c?.type === 'image_url') parts.push({ type: 'image_url', image_url: { url: c.image_url?.url ?? c.image_url ?? c.url } });
            else if (c?.type === 'input_file') parts.push({ type: 'text', text: '[file] ' + (c.filename ?? '') });
          }
          messages.push({ role, content: parts.length === 1 && parts[0].type === 'text' ? parts[0].text : parts });
        } else messages.push({ role, content: String(content ?? '') });
      } else if (item.type === 'function_call') {
        messages.push({ role: 'assistant', content: null, tool_calls: [{ id: item.call_id ?? item.id, type: 'function', function: { name: item.name, arguments: item.arguments ?? '{}' } }] });
      } else if (item.type === 'function_call_output') {
        messages.push({ role: 'tool', tool_call_id: item.call_id ?? item.id, content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '') });
      }
    }
  }
  const chat = { model: body.model, messages, stream: !!body.stream };
  if (body.temperature != null) chat.temperature = body.temperature;
  if (body.top_p != null) chat.top_p = body.top_p;
  if (body.max_output_tokens != null) chat.max_tokens = body.max_output_tokens;
  if (body.tool_choice != null) chat.tool_choice = body.tool_choice;
  if (body.parallel_tool_calls != null) chat.parallel_tool_calls = body.parallel_tool_calls;
  if (body.reasoning?.effort) chat.reasoning_effort = body.reasoning.effort;
  if (Array.isArray(body.tools)) {
    chat.tools = body.tools.map((t) => (t.type === 'function' && !t.function
      ? { type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters ?? { type: 'object', properties: {} } } }
      : t)).filter(Boolean);
  }
  if (body.text?.format?.type === 'json_schema' || body.response_format) {
    chat.response_format = body.response_format ?? { type: 'json_schema', json_schema: body.text.format };
  }
  return chat;
}

export function chatToResponses(json = {}, { id, model, createdAt } = {}) {
  const choice = json.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const output = [];
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    for (const tc of msg.tool_calls) {
      output.push({
        type: 'function_call', id: 'fc_' + Math.random().toString(36).slice(2, 10),
        call_id: tc.id, name: tc.function?.name, arguments: tc.function?.arguments ?? '{}', status: 'completed',
      });
    }
  }
  const text = typeof msg.content === 'string' ? msg.content : partsText(msg.content);
  if (text || !output.length) {
    output.push({
      type: 'message', id: 'msg_' + Math.random().toString(36).slice(2, 10), status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: text ?? '', annotations: [] }],
    });
  }
  const usage = json.usage ?? {};
  return {
    id: id ?? ('resp_' + Math.random().toString(36).slice(2, 12)),
    object: 'response', created_at: createdAt ?? Math.floor(Date.now() / 1000), status: 'completed',
    model: model ?? json.model, output, output_text: text ?? '',
    usage: {
      input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0,
      total_tokens: usage.total_tokens ?? ((usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0)),
    },
    parallel_tool_calls: true, tool_choice: 'auto', tools: [],
  };
}

export function createResponsesStreamEncoder({ id, model } = {}) {
  const respId = id ?? ('resp_' + Math.random().toString(36).slice(2, 12));
  const itemId = 'msg_' + Math.random().toString(36).slice(2, 10);
  const created = Math.floor(Date.now() / 1000);
  const base = { id: respId, object: 'response', created_at: created, model, status: 'in_progress', output: [], output_text: '' };
  let seq = 0;
  const ev = (type, payload) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, sequence_number: seq++, ...payload }) + '\n\n';
  return {
    id: respId,
    start() { return ev('response.created', { response: base }) + ev('response.output_item.added', { output_index: 0, item: { type: 'message', id: itemId, role: 'assistant', status: 'in_progress', content: [] } }); },
    delta(text) { if (!text) return ''; return ev('response.output_text.delta', { item_id: itemId, output_index: 0, content_index: 0, delta: text }); },
    finish({ text = '', usage = {} } = {}) {
      const done = { ...base, status: 'completed', output_text: text, output: [{ type: 'message', id: itemId, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: usage.prompt_tokens ?? usage.input_tokens ?? 0, output_tokens: usage.completion_tokens ?? usage.output_tokens ?? 0, total_tokens: usage.total_tokens ?? 0 } };
      return ev('response.output_text.done', { item_id: itemId, output_index: 0, content_index: 0, text })
        + ev('response.content_part.done', { item_id: itemId, output_index: 0, content_index: 0, part: { type: 'output_text', text, annotations: [] } })
        + ev('response.output_item.done', { output_index: 0, item: done.output[0] })
        + ev('response.completed', { response: done });
    },
  };
}

// ---------------- 旧版 /v1/completions ----------------
export function completionToChat(body = {}) {
  const prompt = Array.isArray(body.prompt) ? body.prompt.join('\n') : String(body.prompt ?? '');
  const messages = [];
  if (body.system) messages.push({ role: 'system', content: body.system });
  messages.push({ role: 'user', content: prompt + (body.suffix ? '\n' + body.suffix : '') });
  const chat = { model: body.model, messages, stream: !!body.stream };
  if (body.max_tokens != null) chat.max_tokens = body.max_tokens;
  if (body.temperature != null) chat.temperature = body.temperature;
  if (body.top_p != null) chat.top_p = body.top_p;
  if (body.stop != null) chat.stop = body.stop;
  if (body.n != null) chat.n = body.n;
  return chat;
}

export function chatToCompletion(json = {}, model) {
  const choices = (json.choices ?? []).map((c, i) => ({
    index: c.index ?? i, text: c.message?.content ?? '', logprobs: null, finish_reason: c.finish_reason ?? 'stop',
  }));
  return { id: json.id ?? ('cmpl_' + Math.random().toString(36).slice(2, 12)), object: 'text_completion', created: json.created ?? Math.floor(Date.now() / 1000), model: model ?? json.model, choices, usage: json.usage ?? {} };
}

// ---------------- Ollama 兼容 ----------------
export function ollamaTags(cards = []) {
  return {
    models: cards.map((c) => ({
      name: c.id, model: c.id, modified_at: new Date((c.created ?? 0) * 1000).toISOString(),
      size: 0, digest: 'omnigate-' + c.id.replace(/[^a-z0-9]/gi, ''),
      details: { format: 'gguf', family: c.meta?.provider ?? 'omnigate', families: null, parameter_size: 'unknown', quantization_level: 'unknown' },
    })),
  };
}

export function ollamaShow(card = {}) {
  return {
    modelfile: '# OmniGate virtual model\nFROM ' + card.id,
    parameters: '', template: '', details: { format: 'gguf', family: card.meta?.provider ?? 'omnigate', parameter_size: 'unknown', quantization_level: 'unknown' },
    model_info: { 'omnigate.alias': card.meta?.alias === true, 'omnigate.provider': card.meta?.provider ?? null },
  };
}

export function ollamaChatToChat(body = {}) {
  const messages = [];
  for (const m of body.messages ?? []) {
    const content = m.content ?? '';
    const imgs = Array.isArray(m.images) ? m.images : null;
    if (imgs && imgs.length) messages.push({ role: m.role ?? 'user', content: [{ type: 'text', text: content }, ...imgs.map((b64) => ({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }))] });
    else messages.push({ role: m.role ?? 'user', content });
  }
  const chat = { model: body.model, messages, stream: !!body.stream };
  const opt = body.options ?? {};
  if (opt.temperature != null) chat.temperature = opt.temperature;
  if (opt.num_predict != null) chat.max_tokens = opt.num_predict;
  if (opt.top_p != null) chat.top_p = opt.top_p;
  if (opt.stop != null) chat.stop = opt.stop;
  return chat;
}

export function chatToOllamaChat(json = {}, model) {
  const msg = json.choices?.[0]?.message ?? {};
  return {
    model: model ?? json.model, created_at: new Date().toISOString(),
    message: { role: 'assistant', content: msg.content ?? '' }, done: true, done_reason: json.choices?.[0]?.finish_reason ?? 'stop',
    total_duration: 0, load_duration: 0, prompt_eval_count: json.usage?.prompt_tokens ?? 0, prompt_eval_duration: 0,
    eval_count: json.usage?.completion_tokens ?? 0, eval_duration: 0,
  };
}

export function ollamaGenerateToChat(body = {}) {
  return ollamaChatToChat({ model: body.model, stream: body.stream, messages: [...(body.system ? [{ role: 'system', content: body.system }] : []), { role: 'user', content: body.prompt ?? '' }], options: body.options });
}

export function chatToOllamaGenerate(json = {}, model) {
  const c = chatToOllamaChat(json, model);
  return { model: c.model, created_at: c.created_at, response: c.message.content, done: true, done_reason: c.done_reason, context: [], total_duration: 0, prompt_eval_count: c.prompt_eval_count, eval_count: c.eval_count };
}

export function ollamaEmbedToOpenAI(body = {}) {
  const input = body.input ?? body.prompt ?? '';
  return { model: body.model, input };
}

export function openAIToOllamaEmbed(json = {}, { single = false } = {}) {
  const list = (json.data ?? []).map((d) => d.embedding);
  if (single) return { embedding: list[0] ?? [] };
  return { model: json.model, embeddings: list, total_duration: 0, prompt_eval_count: json.usage?.prompt_tokens ?? 0 };
}

// ---------------- MCP（最小 JSON-RPC） ----------------
export const MCP_PROTOCOL_VERSION = '2025-06-18';

export async function mcpRespond(msg, { tools = [], callTool = null, serverInfo = { name: 'omnigate', version: '0.4.0' } } = {}) {
  if (!msg || msg.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'invalid request' } };
  const id = msg.id ?? null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  try {
    switch (msg.method) {
      case 'initialize': return ok({ protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo });
      case 'notifications/initialized': return null;
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools });
      case 'tools/call': {
        if (!callTool) return { jsonrpc: '2.0', id, error: { code: -32601, message: 'tools not supported' } };
        const out = await callTool(msg.params?.name, msg.params?.arguments ?? {});
        return ok({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] });
      }
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + msg.method } };
    }
  } catch (e) {
    return { jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } };
  }
}

// ---------------- 检索（search） ----------------
function pickKey(p) { return process.env[p.apiKeyEnv ?? ''] || p.apiKey || ''; }

export function configuredEngines(settings = {}) {
  const list = settings.search?.providers ?? [];
  return list.filter((p) => p && p.enabled !== false && (p.keyless || pickKey(p) || p.baseUrl));
}

export async function searchUpstream({ settings = {}, body = {}, fetchImpl = fetch } = {}) {
  const engines = configuredEngines(settings);
  if (!engines.length) {
    const e = new Error('no search engine configured (settings.search.providers)');
    e.status = 501; e.code = 'SEARCH_NOT_CONFIGURED'; throw e;
  }
  const want = body.engine ?? body.engines?.[0] ?? settings.search?.default ?? engines[0].id;
  const eng = engines.find((p) => p.id === want || p.type === want) ?? engines[0];
  const query = String(body.query ?? body.q ?? '');
  if (!query) { const e = new Error('query is required'); e.status = 400; throw e; }
  const max = Math.max(1, Math.min(20, Number(body.max_results ?? body.maxResults ?? 5)));
  const key = pickKey(eng);
  const base = (eng.baseUrl || '').replace(/\/$/, '');
  const type = eng.type ?? eng.id;
  const j = (r) => r.json();
  let results = [];
  if (type === 'tavily') {
    const r = await fetchImpl((base || 'https://api.tavily.com') + '/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ api_key: key, query, max_results: max, include_answer: false }) });
    if (!r.ok) throw Object.assign(new Error('tavily ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.content, score: x.score }));
  } else if (type === 'exa') {
    const r = await fetchImpl((base || 'https://api.exa.ai') + '/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ query, numResults: max, contents: { text: true } }) });
    if (!r.ok) throw Object.assign(new Error('exa ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.text, score: x.score }));
  } else if (type === 'brave') {
    const r = await fetchImpl((base || 'https://api.search.brave.com') + '/res/v1/web/search?q=' + encodeURIComponent(query) + '&count=' + max, { headers: { 'x-subscription-token': key, accept: 'application/json' } });
    if (!r.ok) throw Object.assign(new Error('brave ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.web?.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: x.description }));
  } else if (type === 'linkup') {
    const r = await fetchImpl((base || 'https://api.linkup.so') + '/v1/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ q: query, depth: 'standard', outputType: 'searchResults' }) });
    if (!r.ok) throw Object.assign(new Error('linkup ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.results ?? []).map((x) => ({ title: x.name ?? x.title, url: x.url, snippet: x.content }));
  } else if (type === 'parallel') {
    const r = await fetchImpl((base || 'https://api.parallel.ai') + '/v1beta/search', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ objective: query, search_queries: [query], max_results: max }) });
    if (!r.ok) throw Object.assign(new Error('parallel ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.results ?? []).map((x) => ({ title: x.title, url: x.url, snippet: (x.excerpts ?? []).join('\n') }));
  } else if (type === 'searxng') {
    const r = await fetchImpl((base || 'http://127.0.0.1:8080') + '/search?format=json&q=' + encodeURIComponent(query));
    if (!r.ok) throw Object.assign(new Error('searxng ' + r.status), { status: 502 });
    const data = await j(r);
    results = (data.results ?? []).slice(0, max).map((x) => ({ title: x.title, url: x.url, snippet: x.content }));
  } else {
    const e = new Error('unsupported search engine type: ' + type); e.status = 501; throw e;
  }
  return { object: 'search.result', engine: eng.id, query, results: results.slice(0, max) };
}

// ---------------- 重排（rerank）：远端优先，本地 BM25 兜底 ----------------
function tokenize(s) {
  const text = String(s ?? '').toLowerCase();
  const out = [];
  const latin = text.match(/[a-z0-9_]{2,}/g) ?? [];
  out.push(...latin);
  const cjkChars = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? [];
  for (let i = 0; i < cjkChars.length - 1; i++) out.push(cjkChars[i] + cjkChars[i + 1]);
  return out;
}

export function localRerank({ query = '', documents = [], topN = null } = {}) {
  const q = tokenize(query);
  const df = new Map();
  const docs = documents.map((d) => { const toks = tokenize(typeof d === 'string' ? d : (d?.text ?? d?.content ?? '')); return { toks, doc: d }; });
  for (const { toks } of docs) for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = docs.length || 1;
  const avg = docs.reduce((a, d) => a + d.toks.length, 0) / N || 1;
  const scored = docs.map(({ toks, doc }, index) => {
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    let s = 0;
    for (const t of new Set(q)) {
      const f = tf.get(t) ?? 0;
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (toks.length / avg)));
    }
    return { index, relevance_score: Math.round(s * 1e6) / 1e6, document: typeof doc === 'string' ? { text: doc } : doc };
  });
  scored.sort((a, b) => b.relevance_score - a.relevance_score);
  const results = topN ? scored.slice(0, topN) : scored;
  return { id: 'rerank_' + Math.random().toString(36).slice(2, 10), object: 'rerank.result', results, usage: { total_tokens: estimateTokens(query) + documents.reduce((a, d) => a + estimateTokens(typeof d === 'string' ? d : d?.text), 0) }, meta: { engine: 'local-bm25' } };
}

export async function rerankUpstream({ settings = {}, body = {}, fetchImpl = fetch } = {}) {
  const cfg = settings.rerank ?? {};
  const list = cfg.providers ?? [];
  const eng = list.find((p) => p.id === (body.engine ?? cfg.default) && p.enabled !== false) ?? list.find((p) => p.enabled !== false && (pickKey(p) || p.baseUrl));
  if (!eng) return localRerank({ query: body.query, documents: body.documents ?? [], topN: body.top_n ?? null });
  const key = pickKey(eng);
  const base = (eng.baseUrl || '').replace(/\/$/, '');
  const docs = (body.documents ?? []).map((d) => (typeof d === 'string' ? d : (d?.text ?? '')));
  const type = eng.type ?? eng.id;
  if (type === 'cohere') {
    const r = await fetchImpl((base || 'https://api.cohere.com') + '/v2/rerank', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model: eng.model ?? 'rerank-v3.5', query: body.query, documents: docs, top_n: body.top_n ?? docs.length }) });
    if (!r.ok) throw Object.assign(new Error('cohere rerank ' + r.status), { status: 502 });
    const data = await r.json();
    return { id: data.id, object: 'rerank.result', results: (data.results ?? []).map((x) => ({ index: x.index, relevance_score: x.relevance_score, document: { text: docs[x.index] } })), usage: { total_tokens: data.meta?.billed_units?.search_units ?? 0 }, meta: { engine: 'cohere' } };
  }
  if (type === 'jina') {
    const r = await fetchImpl((base || 'https://api.jina.ai') + '/v1/rerank', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key }, body: JSON.stringify({ model: eng.model ?? 'jina-reranker-v2-base-multilingual', query: body.query, documents: docs, top_n: body.top_n ?? docs.length }) });
    if (!r.ok) throw Object.assign(new Error('jina rerank ' + r.status), { status: 502 });
    const data = await r.json();
    return { id: data.id ?? 'jina', object: 'rerank.result', results: (data.results ?? []).map((x) => ({ index: x.index, relevance_score: x.relevance_score, document: { text: docs[x.index] } })), usage: { total_tokens: data.usage?.total_tokens ?? 0 }, meta: { engine: 'jina' } };
  }
  return localRerank({ query: body.query, documents: docs, topN: body.top_n ?? null });
}

// ---------------- 用量报表 ----------------
export function usageReport({ ledger, days = 30, now = Date.now() } = {}) {
  const since = now - days * 86400000;
  const stats = ledger.stats(since);
  const daily = ledger.dailyUsage(days);
  const byProvider = ledger.usageByProvider(since).map((r) => ({ provider: r.provider, requests: r.n, input_tokens: r.inp, output_tokens: r.out, cost_usd: r.cost }));
  const byModel = ledger.modelUsage(since, 50).map((r) => ({ model: r.model, requests: r.n, input_tokens: r.inp, output_tokens: r.out }));
  return {
    object: 'usage', period: { days, since },
    total: { requests: stats.n, input_tokens: stats.inp, output_tokens: stats.out, cost_usd: stats.cost, errors: stats.errors },
    by_provider: byProvider, by_model: byModel,
    daily: daily.map((d) => ({ date: d.day, provider: d.provider, requests: d.n, input_tokens: d.inp, output_tokens: d.out, cost_usd: d.cost })),
  };
}
