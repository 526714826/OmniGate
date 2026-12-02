// Mock 上游：模拟 OpenAI / Anthropic / Gemini 三种协议（含 SSE 流式）
import http from 'node:http';

export const MOCK_PORT = Number(process.env.MOCK_PORT || 9199);

const last = { openai: null, anthropic: null, gemini: null };

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function lastUserText(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'user') {
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) return m.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ');
    }
  }
  return '';
}

function sse(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

function wantsTool(text, hasTools) {
  return hasTools && /USE_TOOL/.test(text);
}

export function createMockServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const bodyText = await readBody(req);
    let body = {};
    try { body = JSON.parse(bodyText || '{}'); } catch {}

    if (url.pathname === '/__last') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(last));
    }
    if (url.pathname === '/__reset') { last.openai = last.anthropic = last.gemini = null; res.writeHead(200); return res.end('ok'); }
    if (url.pathname === '/discovery') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end([
        '# Free API list',
        '- local keyless: ' + `http://127.0.0.1:${MOCK_PORT}/openai/models`,
        '- local needs key: ' + `http://127.0.0.1:${MOCK_PORT}/secure/v1/models`,
        '- local dead: http://127.0.0.1:1/v1/models',
        '- docs: https://github.com/example/free-api',
      ].join('\n'));
    }

    if (url.pathname.startsWith('/fail')) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'mock upstream failure' } }));
    }

    if (url.pathname === '/secure/v1/models') {
      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Missing Authorization' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'secure-gpt', object: 'model' }] }));
    }
    if (url.pathname === '/secure/v1/chat/completions') {
      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Missing Authorization' } }));
      }
      last.openai = body;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'chatcmpl-secure', object: 'chat.completion', created: 1, model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'secure pong' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }));
    }
    if (url.pathname === '/models' || url.pathname === '/openai/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'free-gpt', object: 'model' }, { id: 'free-gpt-2', object: 'model' }] }));
    }
    if (url.pathname === '/openai/embeddings') {
      last.openai = body;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        object: 'list',
        model: body.model,
        data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      }));
    }

    if (url.pathname === '/openai/chat/completions') {
      last.openai = body;
      const text = lastUserText(body.messages ?? []);
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const tool = wantsTool(text, hasTools);
      const reply = 'echo: ' + text;
      const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1, model: body.model };
        sse(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
        for (const word of reply.split(' ')) {
          sse(res, { ...base, choices: [{ index: 0, delta: { content: word + ' ' }, finish_reason: null }] });
        }
        if (tool) {
          sse(res, { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }] }, finish_reason: null }] });
          sse(res, { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":"北京"}' } }] }, finish_reason: null }] });
        }
        sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] });
        sse(res, { ...base, choices: [], usage });
        res.write('data: [DONE]\n\n');
        return res.end();
      }
      const message = tool
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"北京"}' } }] }
        : { role: 'assistant', content: reply };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'chatcmpl-mock', object: 'chat.completion', created: 1, model: body.model,
        choices: [{ index: 0, message, finish_reason: tool ? 'tool_calls' : 'stop' }],
        usage,
      }));
    }

    if (url.pathname === '/anthropic/messages') {
      last.anthropic = body;
      const msgs = body.messages ?? [];
      const text = (() => {
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') {
            const c = msgs[i].content;
            return typeof c === 'string' ? c : (c ?? []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
          }
        }
        return '';
      })();
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const tool = wantsTool(text, hasTools);
      const reply = 'echo: ' + text;
      const usage = { input_tokens: 11, output_tokens: 7 };

      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const ev = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
        const slow = /SLOW/.test(text);
        const delay = (n) => new Promise((r) => setTimeout(r, n));
        ev('message_start', { type: 'message_start', message: { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], usage } });
        ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        const words = slow ? Array(30).fill('chunk') : reply.split(' ');
        for (const word of words) {
          ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word + ' ' } });
          if (slow) await delay(80);
        }
        ev('content_block_stop', { type: 'content_block_stop', index: 0 });
        if (tool) {
          ev('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: {} } });
          ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":"北京"}' } });
          ev('content_block_stop', { type: 'content_block_stop', index: 1 });
        }
        ev('message_delta', { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } });
        ev('message_stop', { type: 'message_stop' });
        return res.end();
      }

      const content = tool
        ? [{ type: 'text', text: reply }, { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: '北京' } }]
        : [{ type: 'text', text: reply }];
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        id: 'msg_mock', type: 'message', role: 'assistant', model: body.model,
        content, stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage,
      }));
    }

    const gm = /^\/gemini\/models\/([^:]+):(generateContent|streamGenerateContent)/.exec(url.pathname);
    if (gm) {
      last.gemini = body;
      const contents = body.contents ?? [];
      let text = '';
      for (let i = contents.length - 1; i >= 0; i--) {
        if (contents[i].role !== 'model') {
          text = (contents[i].parts ?? []).filter((p) => p.text).map((p) => p.text).join(' ');
          break;
        }
      }
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      const tool = wantsTool(text, hasTools);
      const reply = 'echo: ' + text;
      const usageMetadata = { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 };
      const parts = tool
        ? [{ text: reply }, { functionCall: { name: 'get_weather', args: { city: '北京' } } }]
        : [{ text: reply }];

      if (gm[2] === 'streamGenerateContent') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const word of reply.split(' ')) {
          sse(res, { candidates: [{ content: { role: 'model', parts: [{ text: word + ' ' }] }, index: 0 }] });
        }
        if (tool) sse(res, { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '北京' } } }] }, index: 0 }] });
        sse(res, { candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP', index: 0 }], usageMetadata });
        return res.end();
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
        usageMetadata,
        modelVersion: gm[1],
      }));
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'mock: not found ' + url.pathname } }));
  });
}

if (process.argv[1] && process.argv[1].endsWith('mock-upstream.mjs')) {
  createMockServer().listen(MOCK_PORT, '127.0.0.1', () => console.log('mock upstream on ' + MOCK_PORT));
}
