// OmniGate 自测套件：单元 + 端到端（含三协议双向翻译与流式）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createApp, VERSION } from '../src/server.mjs';
import { createMockServer, MOCK_PORT } from './mock-upstream.mjs';
import * as openai from '../src/adapters/openai.mjs';
import * as anthropic from '../src/adapters/anthropic.mjs';
import * as gemini from '../src/adapters/gemini.mjs';
import { Router } from '../src/router.mjs';
import { Cache } from '../src/cache.mjs';
import { RedisClient } from '../src/redis.mjs';
import { createMockRedis } from './mock-redis.mjs';
import { spawnSync } from 'node:child_process';
import { loadCatalog, toProviderConfig, mergeWithConfig } from '../src/catalog.mjs';
import { buildFreePools, modelTier } from '../src/freepool.mjs';
import { parseResetAt } from '../src/quota.mjs';
import { probeProvider, discoverModels } from '../src/probe.mjs';
import * as smart from '../src/smart.mjs';
import { buildClients, buildDiagnose, buildOnboarding, buildAdvice } from '../src/onboarding.mjs';
import { FREE_NODE_SEEDS, toProviderConfig as freeNodeProvider, applyFreeNodeBody, applyFreeNodeHeaders } from '../src/freenodes.mjs';

const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
let passed = 0;
let skipped = 0;
const failures = [];

// 环境受限导致的不可判定：显式 skip，不计失败。
// 例：受限沙箱下 spawnSync 的 stdio 管道被拒，r.status 为 null——这不是用例本身不成立。
class Skip extends Error {}

async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) {
    if (e instanceof Skip) { skipped++; console.log('  skip ' + name + ' :: ' + e.message); return; }
    failures.push({ name, error: e }); console.log('  FAIL ' + name + ' :: ' + e.message + ' @ ' + String(e.stack || '').split('\n')[1]);
  }
}

function makeConfig(over = {}) {
  return {
    settings: {
      port: 0, host: '127.0.0.1',
      auth: { enabled: false },
      cache: { enabled: true, ttlSeconds: 60, maxEntries: 100 },
      router: { defaultStrategy: 'priority', failureThreshold: 2, cooldownMs: 2000, timeoutMs: 8000 },
      ledger: { enabled: true, path: ':memory:' },
      leaderboard: { autoRefresh: false },
      log: { requestBodies: true },
      ...(over.settings ?? {}),
    },
    providers: {
      mockoa: { baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'k', models: ['mock-gpt', 'mock-best'], capabilities: ['text', 'tools', 'vision'], priority: 10, pricing: { input: 1, output: 2 } },
      mockan: { baseUrl: MOCK + '/anthropic', protocol: 'anthropic', apiKey: 'k', models: ['mock-claude'], capabilities: ['text', 'tools', 'vision'], priority: 20, pricing: { input: 3, output: 15 } },
      mockgm: { baseUrl: MOCK + '/gemini', protocol: 'gemini', apiKey: 'k', models: ['mock-gemini'], capabilities: ['text', 'tools', 'vision'], priority: 30, pricing: { input: 0.1, output: 0.4 } },
      mockbad: { baseUrl: MOCK + '/fail', protocol: 'openai', apiKey: 'k', models: ['mock-bad-1', 'mock-bad-2', 'mock-bad-3'], capabilities: ['text'], priority: 5 },
      failoa: { baseUrl: MOCK + '/fail', protocol: 'openai', apiKey: 'k', models: ['mock-gpt'], capabilities: ['text', 'tools'], priority: 1, pricing: { input: 1, output: 2 } },
    },
    aliases: {
      'mock-gpt': { provider: 'mockoa', model: 'mock-gpt' },
      'mock-claude': { provider: 'mockan', model: 'mock-claude' },
      'mock-gemini': { provider: 'mockgm', model: 'mock-gemini' },
      'oa2an': { provider: 'mockan', model: 'mock-claude' },
      'oa2gm': { provider: 'mockgm', model: 'mock-gemini' },
      'an2oa': { provider: 'mockoa', model: 'mock-gpt' },
      'gm2an': { provider: 'mockan', model: 'mock-claude' },
      'gm2oa': { provider: 'mockoa', model: 'mock-gpt' },
      fb: { candidates: [{ provider: 'failoa', model: 'mock-gpt' }, { provider: 'mockoa', model: 'mock-gpt' }], strategy: 'priority' },
      'price': { candidates: [{ provider: 'mockan', model: 'mock-claude' }, { provider: 'mockgm', model: 'mock-gemini' }] },
      'wild-*': { provider: 'mockgm', model: 'mock-gemini' },
    },
  };
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

async function post(base, p, body, headers = {}) {
  return fetch(base + p, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function parseSSE(text) {
  const out = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    if (!lines.length) continue;
    const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
    const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
    if (data) out.push({ event, data });
  }
  return out;
}

async function run() {
  const mock = createMockServer();
  mock.listen(MOCK_PORT, '127.0.0.1');
  await once(mock, 'listening');

  const app = createApp({ config: makeConfig() });
  const base = await listen(app.server);

  // ---------------- 单元：协议转换 ----------------
  await test('unit: OpenAI 请求解析为 IR（system/tool/结果）', () => {
    const ir = openai.parseRequest({
      model: 'gpt',
      messages: [
        { role: 'system', content: 'be nice' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '42' },
      ],
      tools: [{ type: 'function', function: { name: 'f', description: 'd', parameters: { type: 'object' } } }],
    });
    assert.equal(ir.system, 'be nice');
    assert.equal(ir.messages.length, 3);
    assert.equal(ir.messages[1].parts[0].type, 'tool_call');
    assert.deepEqual(ir.messages[1].parts[0].input, { a: 1 });
    assert.equal(ir.messages[2].parts[0].type, 'tool_result');
    assert.equal(ir.tools[0].name, 'f');
  });

  await test('unit: IR -> Anthropic 请求（tool_result 落在 user 块）', () => {
    const ir = openai.parseRequest({
      model: 'x',
      messages: [
        { role: 'user', content: 'weather?' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"北京"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '晴' },
      ],
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }],
    });
    const body = anthropic.buildRequest(ir, { model: 'claude' });
    assert.equal(body.max_tokens, 4096);
    assert.equal(body.tools[0].input_schema.type, 'object');
    const assistant = body.messages.find((m) => m.role === 'assistant');
    assert.equal(assistant.content[0].type, 'tool_use');
    const lastUser = body.messages[body.messages.length - 1];
    assert.equal(lastUser.role, 'user');
    assert.equal(lastUser.content[0].type, 'tool_result');
    assert.equal(lastUser.content[0].tool_use_id, 'c1');
  });

  await test('unit: IR -> Gemini（functionResponse 用函数名而非 id）', () => {
    const ir = openai.parseRequest({
      model: 'x',
      messages: [
        { role: 'user', content: 'weather?' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"北京"}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '晴' },
      ],
      tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }],
    });
    const body = gemini.buildRequest(ir, { model: 'gem' });
    const last = body.contents[body.contents.length - 1];
    assert.equal(last.parts[0].functionResponse.name, 'get_weather');
    assert.equal(body.tools[0].functionDeclarations[0].name, 'get_weather');
  });

  await test('unit: 停止原因归一化', () => {
    assert.equal(openai.parseResponse({ choices: [{ message: {}, finish_reason: 'tool_calls' }] }).stopReason, 'tool_use');
    assert.equal(anthropic.parseResponse({ content: [], stop_reason: 'max_tokens' }).stopReason, 'length');
    assert.equal(gemini.parseResponse({ candidates: [{ content: {}, finishReason: 'SAFETY' }] }).stopReason, 'content_filter');
  });

  await test('unit: 熔断器打开与冷却', () => {
    const r = new Router({
      providers: { p: { id: 'p', models: ['m'], capabilities: ['text'], priority: 1 } },
      aliases: {},
      settings: { router: { failureThreshold: 2, cooldownMs: 50, defaultStrategy: 'priority' } },
    });
    r.report('p', false); assert.equal(r.isOpen('p'), false);
    r.report('p', false); assert.equal(r.isOpen('p'), true);
    return new Promise((res) => setTimeout(() => { assert.equal(r.isOpen('p'), false); res(); }, 80));
  });

  // ---------------- 端到端：非流式 ----------------
  await test('e2e: OpenAI -> OpenAI（直通）', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'echo: hello');
    assert.equal(j.usage.prompt_tokens, 11);
    assert.equal(j.usage.completion_tokens, 7);
  });

  await test('e2e: OpenAI -> Anthropic（协议翻译 + 用量映射）', async () => {
    await fetch(MOCK + '/__reset');
    const r = await post(base, '/v1/chat/completions', {
      model: 'oa2an',
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello' }],
      max_tokens: 64,
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'echo: hello');
    assert.equal(j.usage.prompt_tokens, 11);
    assert.equal(j.usage.completion_tokens, 7);
    const last = await (await fetch(MOCK + '/__last')).json();
    assert.equal(last.anthropic.model, 'mock-claude');
    assert.equal(last.anthropic.system, 'sys');
    assert.equal(last.anthropic.max_tokens, 64);
    assert.equal(last.anthropic.messages[0].content[0].type, 'text');
  });

  await test('e2e: OpenAI -> Gemini（contents 结构）', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'oa2gm', messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'echo: hello');
    const last = await (await fetch(MOCK + '/__last')).json();
    assert.equal(last.gemini.contents[0].role, 'user');
    assert.equal(last.gemini.contents[0].parts[0].text, 'hello');
  });

  await test('e2e: Anthropic 入口 -> OpenAI 上游（响应回写为 Anthropic 格式）', async () => {
    const r = await post(base, '/v1/messages', { model: 'an2oa', max_tokens: 32, messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.type, 'message');
    assert.equal(j.content[0].text, 'echo: hello');
    assert.equal(j.stop_reason, 'end_turn');
    assert.equal(j.usage.input_tokens, 11);
  });

  await test('e2e: Gemini 入口 -> OpenAI 上游（响应回写为 Gemini 格式）', async () => {
    const r = await post(base, '/v1beta/models/gm2oa:generateContent', { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.candidates[0].content.parts[0].text, 'echo: hello');
    assert.equal(j.usageMetadata.promptTokenCount, 11);
  });

  await test('e2e: 工具调用 OpenAI -> Anthropic（tool_use 回译为 tool_calls）', async () => {
    const r = await post(base, '/v1/chat/completions', {
      model: 'oa2an',
      messages: [{ role: 'user', content: 'USE_TOOL 北京天气' }],
      tools: [{ type: 'function', function: { name: 'get_weather', description: 'w', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
    });
    assert.equal(r.status, 200);
    const j = await r.json();
    const tc = j.choices[0].message.tool_calls?.[0];
    assert.ok(tc, 'tool_calls 应存在');
    assert.equal(tc.function.name, 'get_weather');
    assert.deepEqual(JSON.parse(tc.function.arguments), { city: '北京' });
    assert.equal(j.choices[0].finish_reason, 'tool_calls');
    const last = await (await fetch(MOCK + '/__last')).json();
    assert.equal(last.anthropic.tools[0].name, 'get_weather');
    assert.equal(last.anthropic.tool_choice.type, 'auto');
  });

  // ---------------- 端到端：流式 ----------------
  await test('e2e: 流式 OpenAI 入口 -> Anthropic 上游', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'oa2an', stream: true, messages: [{ role: 'user', content: 'hello' }] });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /event-stream/);
    const text = await r.text();
    const evs = parseSSE(text);
    assert.ok(evs.some((e) => e.data === '[DONE]'), '应有 [DONE]');
    let content = '';
    let finish = null;
    for (const e of evs) {
      if (e.data === '[DONE]') continue;
      const j = JSON.parse(e.data);
      const c = j.choices?.[0];
      if (c?.delta?.content) content += c.delta.content;
      if (c?.finish_reason) finish = c.finish_reason;
    }
    assert.equal(content.trim(), 'echo: hello');
    assert.equal(finish, 'stop');
  });

  await test('e2e: 流式 Anthropic 入口 -> OpenAI 上游', async () => {
    const r = await post(base, '/v1/messages', { model: 'an2oa', max_tokens: 32, stream: true, messages: [{ role: 'user', content: 'hello' }] });
    const text = await r.text();
    const evs = parseSSE(text);
    const names = evs.map((e) => e.event);
    assert.ok(names.includes('message_start'), '应有 message_start');
    assert.ok(names.includes('message_stop'), '应有 message_stop');
    let content = '';
    for (const e of evs) {
      const j = JSON.parse(e.data);
      if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') content += j.delta.text;
    }
    assert.equal(content.trim(), 'echo: hello');
  });

  await test('gemini: 流式函数调用参数不丢失（tool_delta 合并后一次性发出）', async () => {
    const enc = gemini.createStreamEncoder({ model: 'gemini-test' });
    let out = '';
    out += enc.encode({ type: 'tool_start', index: 0, id: 'call_x', name: 'lookup' });
    out += enc.encode({ type: 'tool_delta', index: 0, args: '{"q":"北京"}' });
    out += enc.encode({ type: 'stop', stopReason: 'tool_use' });
    assert.ok(out.includes('"functionCall"'), '应发出 functionCall');
    assert.ok(out.includes('"lookup"'), '函数名应保留');
    assert.ok(out.includes('北京'), '函数参数不得静默丢失');
    const j = parseSSE(out).map((e) => JSON.parse(e.data));
    const call = j.flatMap((x) => x.candidates?.[0]?.content?.parts ?? []).find((p) => p.functionCall);
    assert.equal(call.functionCall.args.q, '北京');
  });

  await test('e2e: 流式 OpenAI 入口 -> Gemini 上游', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'oa2gm', stream: true, messages: [{ role: 'user', content: 'hello' }] });
    const text = await r.text();
    const evs = parseSSE(text).filter((e) => e.data !== '[DONE]');
    let content = '';
    for (const e of evs) {
      const j = JSON.parse(e.data);
      content += j.choices?.[0]?.delta?.content ?? '';
    }
    assert.equal(content.trim(), 'echo: hello');
  });

  // ---------------- 路由 / 回退 ----------------
  await test('e2e: 主上游 500 时自动回退到备用并成功', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'fb', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'echo: hi');
    const logs = await (await fetch(base + '/admin/api/logs?limit=1')).json();
    assert.equal(logs.logs[0].provider, 'mockoa');
  });

  await test('e2e: 全部上游失败返回 502 且带 attempts', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'failoa/mock-gpt', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.equal(j.error.code, 'UPSTREAM_FAILED');
    assert.ok(j.error.attempts.length >= 1);
  });

  // ---------------- 账本 / 缓存 / 指标 ----------------
  await test('e2e: 账本记录用量与成本', async () => {
    const s = await (await fetch(base + '/admin/api/stats')).json();
    assert.ok(s.stats.n > 0, '应有请求记录');
    assert.ok(s.stats.inp > 0);
    assert.ok(s.stats.cost > 0);
  });

  await test('e2e: 精确缓存第二次命中', async () => {
    const body = { model: 'mock-gpt', messages: [{ role: 'user', content: 'cache-me' }], temperature: 0 };
    await post(base, '/v1/chat/completions', body);
    await post(base, '/v1/chat/completions', body);
    const logs = await (await fetch(base + '/admin/api/logs?limit=1')).json();
    assert.equal(logs.logs[0].status, 'cache_hit');
    const s = await (await fetch(base + '/admin/api/stats')).json();
    assert.ok(s.cache.hits >= 1);
  });

  await test('e2e: /metrics 输出 Prometheus 指标', async () => {
    const t = await (await fetch(base + '/metrics')).text();
    assert.match(t, /omnigate_requests_total/);
    assert.match(t, /omnigate_tokens_total/);
  });

  await test('e2e: 管理 API 返回 provider 列表（不含明文 key）', async () => {
    const j = await (await fetch(base + '/admin/api/providers')).json();
    assert.ok(j.providers.length >= 3);
    assert.equal(JSON.stringify(j).includes('"apiKey"'), false);
  });

  await test('admin: 供应商自检端点（真实探测 mock，ok=true）', async () => {
    const r = await post(base, '/admin/api/providers/mockoa/test');
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.provider, 'mockoa');
    assert.equal(j.ok, true, 'mock 上游应连通');
    assert.equal(j.chat.ok, true);
    assert.equal(typeof j.diagnosis, 'string');
    assert.ok(j.steps.length >= 2, '应至少记录 models + chat 两步');
  });

  await test('admin: 供应商自检端点（无 Key 400 / 未知供应商 404）', async () => {
    const cfg = makeConfig();
    delete cfg.providers.mockoa.apiKey;
    const appX = createApp({ config: cfg });
    const baseX = await listen(appX.server);
    try {
      const r = await post(baseX, '/admin/api/providers/mockoa/test');
      assert.equal(r.status, 400);
      assert.equal((await r.json()).error.code, 'NO_API_KEY');
      const r2 = await post(baseX, '/admin/api/providers/nope/test');
      assert.equal(r2.status, 404);
    } finally { appX.server.close(); appX.ledger.close(); }
  });
  await test('admin: 两条请求对比（行级 diff）', async () => {
    const r1 = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'diff A' }] });
    assert.equal(r1.status, 200);
    const r2 = await post(base, '/v1/chat/completions', { model: 'oa2an', messages: [{ role: 'user', content: 'diff B' }] });
    assert.equal(r2.status, 200);
    const logs = (await (await fetch(base + '/admin/api/logs?limit=5')).json()).logs;
    const ids = logs.filter((l) => l.body_preview).map((l) => l.id).slice(0, 2);
    assert.equal(ids.length, 2, '应有两条带请求体的日志');
    const d = await (await fetch(base + '/admin/api/diff?a=' + ids[0] + '&b=' + ids[1])).json();
    assert.ok(d.a && d.b);
    assert.ok(d.stats.add >= 1 && d.stats.del >= 1, '不同请求体应产生增删行');
    assert.equal((await fetch(base + '/admin/api/diff?a=1')).status, 400);
    assert.equal((await fetch(base + '/admin/api/diff?a=999999&b=888888')).status, 404);
  });
  await test('cache: 语义近似指纹（大小写/空白不影响，不同问题不命中）', async () => {
    const c = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10, semantic: { enabled: true, threshold: 0.9 } });
    const fpA = Cache.fingerprint({ model: 'm', messages: [{ role: 'user', content: 'Explain the gateway in one sentence' }] });
    const fpB = Cache.fingerprint({ model: 'm', messages: [{ role: 'user', content: 'explain the  GATEWAY in one sentence' }] });
    const fpC = Cache.fingerprint({ model: 'm', messages: [{ role: 'user', content: '写一首关于秋天的七言绝句' }] });
    assert.ok(Cache.cosine(fpA, fpB) > 0.99, '仅大小写/空白差异应几乎相同');
    assert.ok(Cache.cosine(fpA, fpC) < 0.2, '不相关问题相似度应很低');
    c.set('k1', { response: { text: 'x' } }, fpA);
    const near = c.getSimilar(fpB);
    assert.ok(near && near.similarity >= 0.99, '应近似命中');
    assert.equal(c.getSimilar(fpC), null, '不相关问题不应命中');
    // 语义缓存不能跨生成参数复用：max_tokens 不同必须重建，否则短回答会冒充长回答。
    const c40 = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10, semantic: { enabled: true, threshold: 0.9 } });
    const fp40 = Cache.fingerprint({ model: 'm', messages: [{ role: 'user', content: '只回复数字 7' }], maxTokens: 40 });
    const fp300 = Cache.fingerprint({ model: 'm', messages: [{ role: 'user', content: '只回复数字 7' }], maxTokens: 300 });
    c40.set('k40', { response: { text: '7' } }, fp40);
    assert.equal(c40.getSimilar(fp300), null, 'max_tokens 不同不应语义命中');
    assert.ok(c40.getSimilar(fp40), 'max_tokens 相同应可命中');
    const off = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10 });
    off.set('k1', { response: { text: 'x' } }, fpA);
    assert.equal(off.getSimilar(fpB), null, '未开启语义缓存时不应近似命中');
  });

  await test('e2e: 语义缓存命中（大小写变体不再打上游，带 x-omnigate-cache: semantic）', async () => {
    const cfg = makeConfig();
    cfg.settings.cache = { enabled: true, ttlSeconds: 60, maxEntries: 100, semantic: { enabled: true, threshold: 0.9 } };
    const appS = createApp({ config: cfg });
    const baseS = await listen(appS.server);
    try {
      const body = { model: 'mock-gpt', messages: [{ role: 'user', content: 'semantic cache probe please' }], temperature: 0 };
      const r1 = await post(baseS, '/v1/chat/completions', body);
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('x-omnigate-cache'), null, '首次不应命中');
      const r2 = await post(baseS, '/v1/chat/completions', { ...body, messages: [{ role: 'user', content: 'Semantic  Cache probe please' }] });
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('x-omnigate-cache'), 'semantic', '大小写/空白变体应语义命中');
      const st = await (await fetch(baseS + '/admin/api/stats')).json();
      assert.ok(st.cache.semanticHits >= 1, '统计应记录语义命中');
      const met = await (await fetch(baseS + '/metrics')).text();
      assert.match(met, /omnigate_cache_semantic_hits_total/, '指标应暴露语义命中');
    } finally { appS.server.close(); appS.ledger.close(); }
  });
  // ---------------- 鉴权 / 预算 ----------------
  const app2 = createApp({ config: makeConfig({ settings: { auth: { enabled: true } } }) });
  const base2 = await listen(app2.server);

  await test('auth: 无 Key 返回 401', async () => {
    const r = await post(base2, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 401);
  });

  await test('auth: 错误 Key 返回 401', async () => {
    const r = await post(base2, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] }, { authorization: 'Bearer og-wrong' });
    assert.equal(r.status, 401);
  });

  await test('auth: 正确 Key 放行并记账到该 Key', async () => {
    const created = await (await post(base2, '/admin/api/keys', { name: 't1' })).json();
    const r = await post(base2, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] }, { authorization: 'Bearer ' + created.key.key });
    assert.equal(r.status, 200);
    const keys = await (await fetch(base2 + '/admin/api/keys')).json();
    const k = keys.keys.find((x) => x.id === created.key.id);
    assert.ok(k.spent_usd > 0, '该 Key 应产生消费');
  });

  await test('auth: 预算为 0 的 Key 返回 402', async () => {
    const created = await (await post(base2, '/admin/api/keys', { name: 'zero', budgetUsd: 0 })).json();
    const r = await post(base2, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] }, { authorization: 'Bearer ' + created.key.key });
    assert.equal(r.status, 402);
  });

  await test('admin: 吊销后的 Key 返回 401', async () => {
    const created = await (await post(base2, '/admin/api/keys', { name: 'revoke' })).json();
    await fetch(base2 + '/admin/api/keys/' + created.key.id, { method: 'DELETE' });
    const r = await post(base2, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] }, { authorization: 'Bearer ' + created.key.key });
    assert.equal(r.status, 401);
  });

  await test('e2e: 控制台首页可访问且包含产品化导航', async () => {
    const r = await fetch(base + '/');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    const t = await r.text();
    assert.match(t, /(Gate33|OmniGate)/);
    assert.match(t, /快速接入/);
    assert.match(t, /提供商/);
    assert.match(t, /分析与额度/);
    assert.match(t, /请求日志/);
    assert.match(t, /上游密钥/);
    assert.match(t, /调试台/);
    assert.match(t, /设置与备份/);
    assert.match(t, /admin\/api\/overview/);
  });

  await test('e2e: 回放接口可重放已记录请求', async () => {
    const logs = await (await fetch(base + '/admin/api/logs?limit=5')).json();
    const target = logs.logs.find((x) => x.body_preview && x.status === 'ok' && !x.stream);
    assert.ok(target, '应有可回放的请求');
    const r = await fetch(base + '/admin/api/replay/' + target.id, { method: 'POST' });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(j.choices?.[0]?.message?.content, '回放应返回内容');
  });

  await test('auth: rpm 限流返回 429 且带 Retry-After', async () => {
    const created = await (await post(base2, '/admin/api/keys', { name: 'rpm', rpm: 2 })).json();
    const h = { authorization: 'Bearer ' + created.key.key };
    const body = { model: 'mock-gpt', messages: [{ role: 'user', content: 'rl-' + Math.random() }] };
    const r1 = await post(base2, '/v1/chat/completions', body, h);
    const r2 = await post(base2, '/v1/chat/completions', body, h);
    const r3 = await post(base2, '/v1/chat/completions', body, h);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 429);
    assert.ok(Number(r3.headers.get('retry-after')) >= 1);
  });

  await test('e2e: 客户端中断流式请求记为 client_aborted 且不写坏账', async () => {
    const ac = new AbortController();
    const r = await fetch(base + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'oa2an', stream: true, messages: [{ role: 'user', content: 'SLOW please' }] }),
      signal: ac.signal,
    });
    assert.ok(r.headers.get('x-omnigate-upstream-model'), '流式响应也应回传实际上游模型');
    const reader = r.body.getReader();
    await reader.read();
    ac.abort();
    await new Promise((res) => setTimeout(res, 600));
    const logs = await (await fetch(base + '/admin/api/logs?limit=8')).json();
    const row = logs.logs.find((l) => l.status === 'client_aborted');
    assert.ok(row, '应记录 client_aborted，实际状态：' + logs.logs.map((l) => l.status).join(','));
    assert.ok(row.cost_usd >= 0);
  });

  // ---------------- 高级路由能力 ----------------
  await test('routing: 通配别名 wild-* 命中', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'wild-anything-here', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-omnigate-provider'), 'mockgm');
  });

  await test('routing: x-omnigate-strategy=cost 选最便宜供应商', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'price', messages: [{ role: 'user', content: 'hi' }] }, { 'x-omnigate-strategy': 'cost' });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-omnigate-provider'), 'mockgm');
    const r2 = await post(base, '/v1/chat/completions', { model: 'price', messages: [{ role: 'user', content: 'hi2' }] }, { 'x-omnigate-strategy': 'priority' });
    assert.equal(r2.headers.get('x-omnigate-provider'), 'mockan');
  });

  await test('routing: 响应头带 request-id / provider / upstream-model', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'trace-1' }] });
    assert.match(r.headers.get('x-omnigate-request-id') ?? '', /^req_/);
    assert.equal(r.headers.get('x-omnigate-provider'), 'mockoa');
    assert.equal(r.headers.get('x-omnigate-upstream-model'), 'mock-gpt');
  });

  await test('admin: 运行时新增/删除别名即时生效', async () => {
    const add = await post(base, '/admin/api/aliases', { alias: 'dyn', provider: 'mockoa', model: 'mock-gpt' });
    assert.equal(add.status, 200);
    const r = await post(base, '/v1/chat/completions', { model: 'dyn', messages: [{ role: 'user', content: 'dyn' }] });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-omnigate-provider'), 'mockoa');
    const del = await fetch(base + '/admin/api/aliases/dyn', { method: 'DELETE' });
    assert.equal(del.status, 200);
    const after = await post(base, '/v1/chat/completions', { model: 'dyn', messages: [{ role: 'user', content: 'dyn' }] });
    assert.ok(after.status === 404 || after.headers.get('x-omnigate-model-fallback') === 'auto', '删除后别名应视为未知模型（严格 404 或 auto 回落）');
  });

  // ---------------- Embeddings 与配置持久化 ----------------
  await test('e2e: /v1/embeddings 透传到 openai 协议供应商', async () => {
    const r = await post(base, '/v1/embeddings', { model: 'mock-gpt', input: 'hello' });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.object, 'list');
    assert.deepEqual(j.data[0].embedding, [0.1, 0.2, 0.3]);
    assert.equal(r.headers.get('x-omnigate-provider'), 'mockoa');
  });

  await test('e2e: /v1/embeddings 对非 openai 供应商返回 400', async () => {
    const r = await post(base, '/v1/embeddings', { model: 'mock-claude', input: 'hello' });
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.equal(j.error.code, 'NO_CAPABLE_PROVIDER');
  });

  await test('admin: 别名变更写回配置文件（持久化）', async () => {
    const tmp = '.tmp/suite-config-' + process.pid + '.json';
    fs.mkdirSync('.tmp', { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({
      providers: { mockoa: { baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'k', models: ['mock-gpt'], capabilities: ['text'], priority: 10, pricing: { input: 1, output: 2 } } },
      aliases: { 'p1': { provider: 'mockoa', model: 'mock-gpt' } },
      settings: { auth: { enabled: false }, ledger: { enabled: true, path: ':memory:' }, log: { requestBodies: false } },
    }, null, 2));
    const app3 = createApp({ configPath: tmp });
    assert.equal(app3.config.configPath, tmp);
    const base3 = await listen(app3.server);
    try {
      const add = await post(base3, '/admin/api/aliases', { alias: 'p2', provider: 'mockoa', model: 'mock-gpt' });
      const aj = await add.json();
      assert.equal(aj.persisted, true, '应写回配置文件');
      const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      assert.ok(saved.aliases.p2, '配置文件应含新别名');
      const del = await fetch(base3 + '/admin/api/aliases/p2', { method: 'DELETE' });
      assert.equal((await del.json()).persisted, true);
      assert.ok(!JSON.parse(fs.readFileSync(tmp, 'utf8')).aliases.p2, '删除后配置应移除');
    } finally {
      app3.server.close(); app3.ledger.close();
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  });


  // ---------------- 控制台产品化：供应商 CRUD / 注册指引 / 额度看板 ----------------
  await test('admin: 新增供应商立即可路由，并写回配置文件', async () => {
    const tmp = '.tmp/suite-providers-' + process.pid + '.json';
    fs.mkdirSync('.tmp', { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({
      providers: { mockoa: { baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'k', models: ['mock-gpt'], capabilities: ['text'], priority: 10, pricing: { input: 1, output: 2 } } },
      aliases: {},
      settings: { auth: { enabled: false }, ledger: { enabled: true, path: ':memory:' }, log: { requestBodies: false } },
    }, null, 2));
    const app4 = createApp({ configPath: tmp });
    const base4 = await listen(app4.server);
    try {
      const add = await post(base4, '/admin/api/providers', {
        id: 'added', baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'k2', models: ['mock-gpt'], test: false,
      });
      const aj = await add.json();
      assert.equal(aj.ok, true);
      assert.equal(aj.saved, true);
      assert.equal(aj.persisted, true, '应写回配置文件');
      assert.ok(aj.provider.models.includes('mock-gpt'));
      assert.ok(!JSON.stringify(aj).includes('"apiKey":"k2"'), '响应不应回传明文 Key');
      const saved = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      assert.equal(saved.providers.added.apiKey, 'k2', 'Key 应落盘');

      const chat = await post(base4, '/v1/chat/completions', { model: 'added/mock-gpt', messages: [{ role: 'user', content: 'hi' }] });
      assert.equal(chat.status, 200, '新供应商应立即可路由');
      assert.equal(chat.headers.get('x-omnigate-provider'), 'added');

      // 编辑已接入平台：不重新粘贴 Key，也能改地址与模型；空 Key 必须保留原 Key。
      const upd = await post(base4, '/admin/api/providers', {
        id: 'added', baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: '', models: ['mock-gpt', 'mock-gpt-2'], test: false,
      });
      const uj = await upd.json();
      assert.equal(uj.ok, true, '编辑应成功');
      assert.equal(uj.saved, true);
      assert.equal(uj.created, false, '同 id 应识别为更新');
      assert.ok(uj.provider.models.includes('mock-gpt-2'), '模型应更新');
      assert.ok(!JSON.stringify(uj).includes('"apiKey":"k2"'), '更新响应不应泄露 Key');
      const afterUpd = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      assert.equal(afterUpd.providers.added.apiKey, 'k2', '空 Key 编辑应保留原 Key');
      assert.deepEqual(afterUpd.providers.added.models, ['mock-gpt', 'mock-gpt-2'], '模型应写回配置');

      // 粘贴新 Key 时应真正替换，而不是继续用旧 Key。
      const keyUpd = await post(base4, '/admin/api/providers', {
        id: 'added', baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'k3', models: ['mock-gpt-2'], test: false,
      });
      assert.equal((await keyUpd.json()).created, false);
      const afterKey = JSON.parse(fs.readFileSync(tmp, 'utf8'));
      assert.equal(afterKey.providers.added.apiKey, 'k3', '新 Key 应替换旧 Key');
      assert.deepEqual(afterKey.providers.added.models, ['mock-gpt-2']);

      const del = await fetch(base4 + '/admin/api/providers/added', { method: 'DELETE' });
      const dj = await del.json();
      assert.equal(dj.ok, true);
      assert.equal(dj.persisted, true);
      assert.ok(!JSON.parse(fs.readFileSync(tmp, 'utf8')).providers.added, '删除后配置应移除');
      const after = await post(base4, '/v1/chat/completions', { model: 'added/mock-gpt', messages: [{ role: 'user', content: 'hi' }] });
      assert.ok(after.status === 404 || after.headers.get('x-omnigate-model-fallback') === 'auto', '删除后不应再命中旧供应商（严格 404 或 auto 回落）');
    } finally {
      app4.server.close(); app4.ledger.close();
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  });

  await test('admin: 无 Key 的新供应商被拒绝（NO_API_KEY）', async () => {
    const r = await post(base, '/admin/api/providers', { id: 'nokey', baseUrl: MOCK + '/openai', protocol: 'openai', models: ['x'], test: false });
    assert.equal(r.status, 400);
    const j = await r.json();
    assert.equal(j.error.code, 'NO_API_KEY');
  });

  await test('admin: 非法协议与 Base URL 被拒绝', async () => {
    const badProto = await post(base, '/admin/api/providers', { id: 'bad1', baseUrl: MOCK + '/openai', protocol: 'grpc', apiKey: 'k', test: false });
    assert.equal(badProto.status, 400);
    assert.equal((await badProto.json()).error.code, 'BAD_PROTOCOL');
    const badUrl = await post(base, '/admin/api/providers', { id: 'bad2', baseUrl: 'ftp://x', protocol: 'openai', apiKey: 'k', test: false });
    assert.equal(badUrl.status, 400);
    assert.equal((await badUrl.json()).error.code, 'BAD_URL');
  });

  await test('admin: 注册指引返回 17 家且含分步说明与注册链接', async () => {
    const j = await (await fetch(base + '/admin/api/guide')).json();
    assert.equal(j.total, 17);
    assert.ok(Array.isArray(j.intro.rules) && j.intro.rules.length >= 3, '应有接入规则');
    const sens = j.items.find((x) => x.id === 'sensenova');
    assert.ok(sens, '应含商汤');
    assert.ok(sens.steps.length >= 3, '商汤应有 >=3 步');
    assert.ok(String(sens.signup).includes('sensenova'), '应有注册链接');
    assert.ok(sens.freeQuota && sens.freeQuota.period === '5h');
    const zen = j.items.find((x) => x.id === 'opencode-zen');
    assert.ok(zen.configured === false || zen.configured === true);
  });

  await test('admin: 额度看板与趋势图按平台聚合今日用量', async () => {
    const q = await (await fetch(base + '/admin/api/quota')).json();
    assert.ok(q.totals.requests >= 1, '应有今日请求');
    const row = q.providers.find((p) => p.id === 'mockoa');
    assert.ok(row, '应有 mockoa 行');
    assert.ok(row.today.requests >= 1, 'mockoa 应有请求');
    assert.ok(row.today.output > 0, '应有输出 token');
    assert.equal(typeof q.pools['free/auto'].total, 'number');
    const u = await (await fetch(base + '/admin/api/usage?days=7')).json();
    assert.ok(u.series.length >= 1);
    assert.ok(u.series[0].requests >= 1);
    assert.ok(Array.isArray(u.models) && u.models.length >= 1);
    const ov = await (await fetch(base + '/admin/api/overview')).json();
    assert.ok(ov.local.openai.endsWith('/v1'));
    assert.ok(ov.today.requests >= 1);
    assert.ok(Array.isArray(ov.recent));
  });

  await test('admin: provider 视图不泄露明文 Key 且带池成员', async () => {
    const j = await (await fetch(base + '/admin/api/providers')).json();
    assert.ok(Array.isArray(j.providers) && j.providers.length >= 4);
    assert.ok(!JSON.stringify(j.providers).includes('"apiKey"'), '不应包含 apiKey 字段');
    assert.equal(typeof j.pools['free/auto'], 'number');
    assert.ok(j.local && j.local.openai && j.local.anthropic && j.local.gemini);
  });

  // ---------------- Redis L2（零依赖 RESP 客户端 + 跨实例缓存共享） ----------------
  await test('redis: RESP 客户端 PING / SETEX / GET 往返', async () => {
    const mockRedis = createMockRedis();
    await new Promise((r) => mockRedis.listen(0, '127.0.0.1', r));
    const port = mockRedis.address().port;
    const rc = new RedisClient({ port });
    try {
      assert.equal(await rc.ping(), 'PONG');
      assert.equal(await rc.command('SETEX', 'k', 60, 'v1'), 'OK');
      assert.equal(await rc.command('GET', 'k'), 'v1');
      assert.equal(await rc.command('GET', 'nope'), null);
    } finally { await rc.close(); mockRedis.close(); }
  });

  await test('cache: Redis L2 跨实例共享（A 写 → B 读，l2Hits 计数）', async () => {
    const mockRedis = createMockRedis();
    await new Promise((r) => mockRedis.listen(0, '127.0.0.1', r));
    const port = mockRedis.address().port;
    const rcA = new RedisClient({ port });
    const rcB = new RedisClient({ port });
    const cacheA = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10, semantic: { enabled: false } }).attachRedis(rcA, { prefix: 't:' });
    const cacheB = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10, semantic: { enabled: false } }).attachRedis(rcB, { prefix: 't:' });
    try {
      await cacheA.setAsync('share', { response: { text: '来自 A' } });
      const got = await cacheB.getAsync('share');
      assert.equal(got.response.text, '来自 A');
      assert.equal(cacheB.stats().l2Hits, 1);
      assert.equal(await cacheB.getAsync('missing'), null);
    } finally { await rcA.close(); await rcB.close(); mockRedis.close(); }
  });

  await test('cache: Redis 断开时降级为未命中，不抛错', async () => {
    const mockRedis = createMockRedis();
    await new Promise((r) => mockRedis.listen(0, '127.0.0.1', r));
    const port = mockRedis.address().port;
    const rc = new RedisClient({ port, timeoutMs: 300 });
    const cache = new Cache({ enabled: true, ttlSeconds: 60, maxEntries: 10, semantic: { enabled: false } }).attachRedis(rc, { prefix: 't:' });
    try {
      assert.equal(await cache.getAsync('any'), null);
    } finally { await rc.close(); mockRedis.close(); }
    assert.equal(await cache.getAsync('any'), null, '关闭后仍应安全返回 null');
  });

  await test('e2e: 配置启用 Redis 后请求命中 L2 缓存（本地清空仍能命中）', async () => {
    const mockRedis = createMockRedis();
    await new Promise((r) => mockRedis.listen(0, '127.0.0.1', r));
    const port = mockRedis.address().port;
    const cfg = makeConfig();
    cfg.settings.cache = { enabled: true, ttlSeconds: 60, maxEntries: 100, semantic: { enabled: false }, redis: { enabled: true, port, prefix: 'e2e:' } };
    const appR = createApp({ config: cfg });
    const baseR = await listen(appR.server);
    try {
      const req = { model: 'mock-gpt', temperature: 0, messages: [{ role: 'user', content: 'redis l2 ping ' + Math.random() }] };
      const r1 = await post(baseR, '/v1/chat/completions', req);
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('x-omnigate-cache'), null);
      appR.cache.map.clear();
      const r2 = await post(baseR, '/v1/chat/completions', req);
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('x-omnigate-cache'), 'exact');
      assert.ok(appR.cache.stats().l2Hits >= 1, '应从 Redis 命中');
    } finally {
      appR.server.close(); appR.ledger.close(); await appR.cache.closeRedis(); mockRedis.close();
    }
  });
  await test('catalog: 目录文件可读且字段完整（>=15 家、三类都有、含注册链接）', async () => {
    const c = loadCatalog();
    assert.ok(c.providers.length >= 15, '目录平台数应 >= 15，实际 ' + c.providers.length);
    for (const p of c.providers) {
      assert.ok(p.id && p.name && p.baseUrl && p.signup, '字段缺失: ' + p.id);
      assert.ok(/^https:\/\//.test(p.baseUrl), 'baseUrl 必须是 https: ' + p.id);
      assert.ok(['free', 'trial', 'paid'].includes(p.category), 'category 非法: ' + p.id);
    }
    const cats = new Set(c.providers.map((p) => p.category));
    assert.ok(cats.has('free') && cats.has('trial'), '至少要有 free 与 trial 两类');
  });
  await test('catalog: 条目转 provider 配置（免费优先、目录溯源、不丢模型）', async () => {
    const c = loadCatalog();
    const free = c.providers.find((p) => p.category === 'free');
    const paid = c.providers.find((p) => p.category === 'paid') || c.providers.find((p) => p.category === 'trial');
    const p1 = toProviderConfig(free, 'sk-test');
    assert.equal(p1.protocol, 'openai');
    assert.equal(p1.priority, 10);
    assert.equal(p1.catalogId, free.id);
    assert.equal(p1.pricing.input, 0);
    assert.ok(!p1.baseUrl.endsWith('/'));
    assert.ok(toProviderConfig(paid, 'k').priority > p1.priority, '付费/试用优先级应更靠后');
  });
  await test('admin: /admin/api/catalog 返回合并视图且不泄露 Key', async () => {
    const r = await fetch(base + '/admin/api/catalog');
    assert.equal(r.status, 200);
    const raw = await r.text();
    assert.ok(!raw.includes('"apiKey"'), '响应里不能出现 apiKey 字段');
    const j = JSON.parse(raw);
    assert.ok(j.count >= 15);
    assert.equal(j.providers.length, j.count);
    assert.equal(typeof j.configured, 'number');
    assert.ok(j.providers.every((p) => typeof p.hasKey === 'boolean' && typeof p.configured === 'boolean'));
    assert.ok(j.providers.some((p) => p.signup), '应带注册链接');
  });
  await test('setup: 向导 --list --json 可被脚本消费（>=15 家）', async () => {
    const r = spawnSync(process.execPath, ['scripts/setup.mjs', '--list', '--json'], { cwd: process.cwd(), encoding: 'utf8' });
    if (r.error || r.status === null) {
      throw new Skip(`子进程未能启动（${r.error?.code || 'status=null'}），多为受限沙箱拒绝 stdio 管道；单独跑 node scripts/setup.mjs --list --json 可判定`);
    }
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.ok(j.count >= 15);
    assert.equal(j.providers.length, j.count);
    assert.ok(j.providers[0].id && j.providers[0].signup);
  });
  await test('free-pool: 只收免费平台、按重置周期排序、trial/付费默认排除', async () => {
    const catalog = {
      providers: [
        { id: 'p-day', category: 'free', freeQuota: { period: 'day' }, models: ['m-day-flash'], preferred: ['m-day-flash'] },
        { id: 'p-5h', category: 'free', freeQuota: { period: '5h' }, models: ['m-5h-pro'], preferred: ['m-5h-pro'] },
        { id: 'p-trial', category: 'trial', billingRisk: true, freeQuota: { period: 'trial' }, models: ['m-trial-pro'], preferred: ['m-trial-pro'] },
        { id: 'p-paid', category: 'paid', freeQuota: { period: 'paid' }, models: ['m-paid-pro'], preferred: ['m-paid-pro'] },
        { id: 'p-nokey', category: 'free', freeQuota: { period: 'day' }, models: ['m-nokey-pro'], preferred: ['m-nokey-pro'] },
      ],
    };
    const providers = {
      'p-day': { apiKey: 'k', models: ['m-day-flash'] },
      'p-5h': { apiKey: 'k', models: ['m-5h-pro'] },
      'p-trial': { apiKey: 'k', models: ['m-trial-pro'] },
      'p-paid': { apiKey: 'k', models: ['m-paid-pro'] },
      'p-nokey': { apiKey: '', models: ['m-nokey-pro'] },
    };
    const pools = buildFreePools({ catalog, providers });
    const auto = pools['free/auto'].candidates.map((c) => c.model);
    assert.deepEqual(auto, ['m-5h-pro', 'm-day-flash'], '5 小时窗口应排每日之前，trial/paid/无 Key 不收');
    assert.deepEqual(pools['free/smart'].candidates.map((c) => c.provider), ['p-5h']);
    assert.deepEqual(pools['free/fast'].candidates.map((c) => c.provider), ['p-day']);
    assert.equal(modelTier('text-embedding-3-large'), null, '向量模型不进对话池');
    assert.equal(pools['free/auto'].synthesized, true);
  });
  await test('quota: 从上游错误解析重置时间（日期 / retry-after / 相对时间 / 类别兜底）', async () => {
    const now = new Date(2026, 10, 18, 2, 0, 0).getTime();
    const dated = parseResetAt({ message: '魔粒限制使用至 2026-11-24 20:25。详情…' }, now);
    assert.equal(dated, new Date(2026, 10, 24, 20, 25, 0).getTime());
    assert.equal(parseResetAt({ retryAfter: 30 }, now), now + 30000);
    assert.equal(parseResetAt({ message: 'rate limited, reset in 2 hours' }, now), now + 2 * 3600e3);
    assert.equal(parseResetAt({ message: '3 分钟后重试' }, now), now + 3 * 60e3);
    assert.equal(parseResetAt({ httpStatus: 429, message: 'rpm exhausted' }, now), now + 60e3);
    assert.equal(parseResetAt({ message: 'boom' }, now), 0, '认不出来就不冷却');
  });
  await test('router: 额度冷却跳过该模型、全冷却时软失败仍可尝试、成功即清除', async () => {
    const providers = {
      a: { id: 'a', models: ['cm'], capabilities: ['text'], priority: 1, pricing: { input: 0, output: 0 } },
      b: { id: 'b', models: ['cm'], capabilities: ['text'], priority: 2, pricing: { input: 0, output: 0 } },
    };
    const r = new Router({ providers, aliases: {}, settings: { router: { failureThreshold: 99, cooldownMs: 1000 } } });
    const until = Date.now() + 60000;
    r.report('a', false, undefined, { model: 'cm', until, reason: 'quota' });
    assert.equal(r.plan('cm')[0].providerId, 'b', '冷却中的 a 应被跳过');
    assert.equal(r.cooldownsView().length, 1);
    r.report('b', false, undefined, { model: 'cm', until, reason: 'quota' });
    const forced = r.plan('cm');
    assert.equal(forced.length, 2, '全冷却时仍返回候选（软失败）');
    assert.equal(forced[0].strategy, 'cooldown-forced');
    r.report('a', true, 12, { model: 'cm' });
    assert.equal(r.plan('cm')[0].providerId, 'a', '成功应清除冷却');
  });
  // ---------------- v0.3 智能路由与引导 ----------------
  await test('smart: 上下文上限/意图识别/Token 估算（中文比英文更吃 token）', async () => {
    assert.equal(smart.contextLimit('deepseek-v4-flash'), 1048576);
    assert.equal(smart.contextLimit('vendor/gemini-9-ultra'), 1048576);
    assert.equal(smart.contextLimit('some-unknown-model'), 32768);
    const cn = smart.estimateTokens({ messages: [{ role: 'user', parts: [{ type: 'text', text: '你好世界你好世界' }] }] });
    const en = smart.estimateTokens({ messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello world hello world' }] }] });
    assert.ok(cn > en, '中文估算应大于同长度英文');
    const ir = { messages: [{ role: 'user', parts: [{ type: 'text', text: '看这张图' }, { type: 'image' }] }], maxTokens: 256 };
    const a = smart.analyzeRequest(ir);
    assert.equal(a.hasImages, true);
    assert.equal(a.intent, 'vision');
    assert.deepEqual(a.needs, ['vision']);
    const code = smart.analyzeRequest({ messages: [{ role: 'user', parts: [{ type: 'text', text: '这段 TypeScript 报错怎么修？' }] }] });
    assert.equal(code.intent, 'code');
  });
  await test('smart: 超长请求自动排除小上下文模型（不再撞 400 context_length）', async () => {
    const providers = {
      tiny: { id: 'tiny', protocol: 'openai', baseUrl: 'http://x', apiKey: 'k', models: ['sensenova-u1-fast'], capabilities: ['text'], priority: 1, pricing: { input: 0, output: 0 } },
      large: { id: 'large', protocol: 'openai', baseUrl: 'http://y', apiKey: 'k', models: ['deepseek-v4-flash'], capabilities: ['text'], priority: 9, pricing: { input: 1, output: 2 } },
    };
    const router = new Router({ providers, aliases: { auto: { candidates: [{ provider: 'tiny', model: 'sensenova-u1-fast' }, { provider: 'large', model: 'deepseek-v4-flash' }] } }, settings: { router: {} } });
    const ir = { messages: [{ role: 'user', parts: [{ type: 'text', text: 'a'.repeat(40000 * 3.4) }] }], maxTokens: 100 };
    const plan = smart.rankSmart({ router, model: 'auto', ir });
    assert.equal(plan.decision.chosen.model, 'deepseek-v4-flash', '大上下文模型应胜出');
    assert.ok(plan.decision.excluded.some((x) => x.reason.includes('上下文不足')), '小模型应被排除并给出原因');
  });
  await test('smart: 图片请求只走视觉模型 + 非对话模型排除', async () => {
    const providers = {
      p: { id: 'p', protocol: 'openai', baseUrl: 'http://x', apiKey: 'k', models: ['minimax-m3', 'qwen3-vl-8b-instruct'], capabilities: ['text'], priority: 1, pricing: { input: 0, output: 0 } },
      q: { id: 'q', protocol: 'openai', baseUrl: 'http://y', apiKey: 'k', models: ['text-embedding-3-large'], capabilities: ['text'], priority: 1, pricing: { input: 0, output: 0 } },
    };
    const router = new Router({ providers, aliases: { auto: { candidates: [{ provider: 'p', model: 'minimax-m3' }, { provider: 'p', model: 'qwen3-vl-8b-instruct' }, { provider: 'q', model: 'text-embedding-3-large' }] } }, settings: { router: {} } });
    const plan = smart.rankSmart({ router, model: 'auto', ir: { messages: [{ role: 'user', parts: [{ type: 'text', text: '这是什么' }, { type: 'image' }] }], maxTokens: 128 } });
    assert.equal(plan.decision.chosen.model, 'qwen3-vl-8b-instruct');
    assert.ok(plan.decision.excluded.some((x) => x.reason.includes('图片')));
    const textOnly = smart.rankSmart({ router, model: 'auto', ir: { messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }], maxTokens: 64 } });
    assert.ok(!textOnly.decision.candidates.some((c) => c.model === 'text-embedding-3-large' || c.provider === 'q'), '嵌入模型不应进入对话候选');
  });
  await test('smart: 免费额度优先（同能力时免费平台压过付费低优先级）', async () => {
    const providers = {
      paid: { id: 'paid', protocol: 'openai', baseUrl: 'http://x', apiKey: 'k', models: ['glm-5.2'], capabilities: ['text'], priority: 1, pricing: { input: 1, output: 2 } },
      free: { id: 'free', protocol: 'openai', baseUrl: 'http://y', apiKey: 'k', models: ['glm-5.2'], capabilities: ['text'], priority: 5, pricing: { input: 0, output: 0 }, free: true },
    };
    const router = new Router({ providers, aliases: {}, settings: { router: {} } });
    const plan = smart.rankSmart({ router, model: 'glm-5.2', ir: { messages: [{ role: 'user', parts: [{ type: 'text', text: '你好' }] }], maxTokens: 128 } });
    assert.equal(plan.decision.chosen.provider, 'free');
    assert.equal(plan.decision.chosen.free, true);
  });
  await test('smart: 未配置价格不等于免费（unknown≠free）', async () => {
    const providers = {
      unknown: { id: 'unknown', protocol: 'openai', baseUrl: 'http://x', apiKey: 'k', models: ['glm-5.2'], capabilities: ['text'], priority: 1, pricing: null },
    };
    const router = new Router({ providers, aliases: {}, settings: { router: {} } });
    const plan = smart.rankSmart({ router, model: 'glm-5.2', ir: { messages: [{ role: 'user', parts: [{ type: 'text', text: '你好' }] }], maxTokens: 64 } });
    assert.equal(plan.decision.chosen.free, false, '未知价格不得标为免费');
    assert.ok(!plan.decision.why.includes('免费额度'), '未配价不应产生免费理由');
    const cat = loadCatalog();
    const paid = cat.providers.find((p) => p.category === 'paid');
    if (paid) assert.equal(toProviderConfig(paid, 'k').pricing, null, '付费平台未配价应为 null 而非 0');
  });
  await test('router: quota 策略用真实用量（setUsage 不再是死代码）', async () => {
    const providers = {
      a: { id: 'a', protocol: 'openai', baseUrl: 'http://x', apiKey: 'k', models: ['m'], capabilities: ['text'], priority: 1, pricing: { input: 0, output: 0 } },
      b: { id: 'b', protocol: 'openai', baseUrl: 'http://y', apiKey: 'k', models: ['m'], capabilities: ['text'], priority: 2, pricing: { input: 0, output: 0 } },
    };
    const r = new Router({ providers, aliases: {}, settings: { router: {} } });
    r.setUsage([{ provider: 'a', inp: 900, out: 100 }, { provider: 'b', inp: 10, out: 5 }]);
    assert.equal(r.score('a', 'quota'), 1000);
    assert.equal(r.score('b', 'quota'), 15);
    assert.equal(r.plan('m', { strategy: 'quota' })[0].providerId, 'b', '用得少的 b 应先选');
  });
  await test('e2e: 对话响应带智能路由解释头（决策可追踪）', async () => {
    const res = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'mock-gpt', messages: [{ role: 'user', content: 'ping' }] }) });
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-omnigate-decision'), '应有 x-omnigate-decision');
    assert.equal(res.headers.get('x-omnigate-intent'), 'chat');
    assert.ok(['light', 'standard', 'heavy'].includes(res.headers.get('x-omnigate-tier')));
    const decision = decodeURIComponent(res.headers.get('x-omnigate-decision'));
    assert.ok(decision.includes('mock-gpt'), '决策里应包含选中模型: ' + decision);
  });
  await test('smart: /v1/models 带上下文/视觉/编码元数据', async () => {
    const r = await fetch(base + '/v1/models');
    const j = await r.json();
    const m = j.data.find((x) => x.id === 'mock-gpt');
    assert.ok(m && m.meta, '模型应带 meta');
    assert.equal(typeof m.meta.context_length, 'number');
    assert.equal(typeof m.meta.vision, 'boolean');
    assert.equal(typeof m.meta.non_chat, 'boolean');
  });
  await test('admin: /admin/api/explain 给出候选/拒绝原因/选中理由', async () => {
    const r = await fetch(base + '/admin/api/explain?model=mock-gpt&prompt=' + encodeURIComponent('写个 TypeScript 函数'));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.decision.chosen.model, 'mock-gpt');
    assert.equal(j.analysis.intent, 'code');
    assert.ok(Array.isArray(j.decision.why) && j.decision.why.length > 0);
    assert.ok(Array.isArray(j.decision.candidates) && Array.isArray(j.decision.excluded));
    const bad = await fetch(base + '/admin/api/explain?model=no-such-model-xyz');
    assert.equal(bad.status, 404);
  });
  await test('onboarding: 客户端片段/体检/进度/建议四件套可用', async () => {
    const clients = buildClients({ baseUrl: 'http://127.0.0.1:8123', apiKey: 'sk-test', model: 'free/auto' });
    assert.equal(clients.length, 9);
    for (const c of clients) assert.ok(c.snippet && c.snippet.includes('http://127.0.0.1:8123'), c.id + ' 片段应含本地地址');
    assert.ok(clients.find((c) => c.id === 'claudecode').snippet.includes('ANTHROPIC_BASE_URL'));
    const diag = buildDiagnose({ providers: [], pools: {}, keyCount: 0, requestCount: 0, modelCount: 0, authEnabled: false, adminTokenSet: false, loopback: false, ledgerOk: true, cacheEnabled: false, catalogOk: false, routeSample: null, stats: { total: 0 }, cooldowns: [] });
    assert.equal(diag.checks.length, 11);
    assert.ok(diag.checks.find((c) => c.id === 'upstream'), '体检应包含上游实际可用性');
    assert.equal(diag.ok, false);
    assert.ok(diag.checks.every((c) => ['pass', 'warn', 'fail'].includes(c.status)));
    const diagUp = buildDiagnose({
      providers: [{ hasKey: true, models: ['m1'] }], pools: { free: { total: 2 } }, keyCount: 1, requestCount: 10, modelCount: 1,
      authEnabled: true, adminTokenSet: true, loopback: true, ledgerOk: true, cacheEnabled: true, catalogOk: true,
      routeSample: { chosen: { provider: 'p', model: 'm1' } }, stats: { n: 10, errors: 7 }, cooldowns: [{ provider: 'p', model: 'm1' }],
    });
    assert.equal(diagUp.checks.find((c) => c.id === 'upstream').status, 'fail');
    assert.equal(diagUp.ok, false, '失败率过高时不能报“可用”');
    const ob = buildOnboarding({ providers: [], pools: {}, keyCount: 0, requestCount: 0, modelCount: 0, authEnabled: false, adminTokenSet: false, loopback: true, ledgerOk: true, cacheEnabled: true, catalogOk: true, routeSample: null, stats: { total: 0 }, cooldowns: [], diagnoseOk: false });
    assert.equal(ob.steps.length, 5);
    assert.equal(ob.steps[0].current, true, '未完成的第一步应标记 current');
    assert.equal(typeof ob.percent, 'number');
    const advice = buildAdvice({ providers: [], pools: {}, keyCount: 0, requestCount: 0, modelCount: 0, authEnabled: false, adminTokenSet: false, loopback: true, ledgerOk: true, cacheEnabled: true, catalogOk: true, routeSample: null, stats: { total: 0 }, cooldowns: [] });
    assert.ok(advice.length > 0 && advice[0].id && advice[0].title);
  });
  await test('admin: /admin/api/{clients,onboarding,diagnose,advice} 返回真实端口与结构', async () => {
    const c = await (await fetch(base + '/admin/api/clients')).json();
    assert.equal(c.clients.length, 9);
    assert.ok(c.baseUrl.includes(String(new URL(base).port)), 'baseUrl 应用真实监听端口: ' + c.baseUrl);
    const o = await (await fetch(base + '/admin/api/onboarding')).json();
    assert.equal(o.steps.length, 5);
    assert.ok(o.baseUrl.includes(':'));
    const d = await (await fetch(base + '/admin/api/diagnose')).json();
    assert.equal(d.checks.length, 11);
    assert.ok(Number.isInteger(d.counts.fail) && Number.isInteger(d.counts.pass));
    const a = await (await fetch(base + '/admin/api/advice')).json();
    assert.ok(Array.isArray(a.advice));
  });
  await test('admin: 配置了 admin token 后无 token 一律 401', async () => {
    const app6 = createApp({ config: makeConfig({ settings: { admin: { token: 'adm-test-123' } } }) });
    const base6 = await listen(app6.server);
    try {
      const no = await fetch(base6 + '/admin/api/stats');
      assert.equal(no.status, 401);
      const wrong = await fetch(base6 + '/admin/api/stats', { headers: { 'x-admin-token': 'nope' } });
      assert.equal(wrong.status, 401);
      const okHeader = await fetch(base6 + '/admin/api/stats', { headers: { 'x-admin-token': 'adm-test-123' } });
      assert.equal(okHeader.status, 200);
      const okQuery = await fetch(base6 + '/admin/api/diagnose?token=adm-test-123');
      assert.equal(okQuery.status, 200);
      assert.equal((await fetch(base6 + '/v1/models')).status, 200, '/v1 不应被 admin token 拦');
    } finally { app6.server.close(); app6.ledger.close(); }
  });
  await test('security: 管理 API 拒绝跨站 Origin 且不返回通配 CORS', async () => {
    const evil = await fetch(base + '/admin/api/stats', { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.status, 403, '跨站 Origin 的管理请求应被拒绝');
    assert.equal(evil.headers.get('access-control-allow-origin'), null, '管理响应不得带通配 CORS');
    const same = await fetch(base + '/admin/api/stats', { headers: { origin: new URL(base).origin } });
    assert.equal(same.status, 200, '同源 Origin 仍可用');
    assert.equal(same.headers.get('access-control-allow-origin'), null, '同源不需要 ACAO，也不应回显通配');
    const health = await fetch(base + '/health');
    assert.equal(health.headers.get('access-control-allow-origin'), '*', 'OpenAI 兼容入口保留 CORS');
    const live = await fetch(base + '/livez');
    assert.equal(live.status, 200, 'livez 必须存活');
    const lj = await live.json();
    assert.equal(lj.ok, true);
    assert.equal(lj.version, VERSION);
    const ready = await fetch(base + '/healthz');
    assert.equal(ready.status, 200, 'healthz 必须就绪');
    const rj = await ready.json();
    assert.equal(rj.ok, true);
    assert.equal(rj.db, 'ok', 'healthz 必须探测 SQLite');
    assert.equal(rj.version, VERSION);
    assert.ok(rj.providers > 0, 'healthz 应报告供应商数');
  });

  await test('security: Host 白名单挡住 DNS 重绑定，且控制台带 CSP', async () => {
    const u = new URL(base);
    const raw = (path, headers) => new Promise((resolve, reject) => {
      const req = http.request({ hostname: u.hostname, port: u.port, path, method: 'GET', headers }, (res) => {
        let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      req.on('error', reject); req.end();
    });
    const evil = await raw('/health', { host: 'evil.example' });
    assert.equal(evil.status, 403, 'Host: evil.example 必须被拒绝');
    assert.ok(evil.body.includes('HOST_NOT_ALLOWED'));
    const good = await raw('/health', { host: '127.0.0.1:' + u.port });
    assert.equal(good.status, 200);
    const page = await raw('/', { host: '127.0.0.1:' + u.port });
    assert.equal(page.status, 200);
    assert.ok(String(page.headers['content-security-policy']).includes("default-src 'self'"));
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    // 显式白名单放行自定义域名
    const app8 = createApp({ config: makeConfig({ settings: { security: { allowedHosts: ['gateway.local'] } } }) });
    const base8 = await listen(app8.server);
    try {
      const u8 = new URL(base8);
      const okHost = await new Promise((resolve, reject) => {
        const req = http.request({ hostname: u8.hostname, port: u8.port, path: '/health', method: 'GET', headers: { host: 'gateway.local' } }, (res) => {
          let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode }));
        });
        req.on('error', reject); req.end();
      });
      assert.equal(okHost.status, 200, '白名单里的 Host 应放行');
    } finally { app8.server.close(); app8.ledger.close(); }
  });
  await test('ledger: 路由决策落库（route_json + strategy 可回放）', async () => {
    const r = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'mock-gpt', messages: [{ role: 'user', content: '存一条路由决策' }] }) });
    assert.equal(r.status, 200);
    const logs = await (await fetch(base + '/admin/api/logs?limit=1')).json();
    const row = logs.logs[0];
    assert.ok(row.route_json, '最近一条请求应带 route_json');
    const d = JSON.parse(row.route_json);
    assert.ok(d.chosen && d.chosen.provider, 'route_json 应含选中平台');
    assert.ok(['priority', 'latency', 'cost', 'quota', 'round_robin'].includes(row.strategy));
  });
  await test('router: OMNIGATE_ROUTE_LEGACY=1 可一键回退 v0.2 路由', async () => {
    process.env.OMNIGATE_ROUTE_LEGACY = '1';
    const app9 = createApp({ config: makeConfig() });
    try {
      assert.equal(app9.smartEnabled, false, '环境变量应关闭 smart 路由');
    } finally { app9.ledger.close(); }
    delete process.env.OMNIGATE_ROUTE_LEGACY;
    const app10 = createApp({ config: makeConfig() });
    try { assert.equal(app10.smartEnabled, true); } finally { app10.ledger.close(); }
  });
  // ---------------- v0.4 兼容层 / 管理 API / 尝试链 ----------------
  await test('models: /v1/models 含别名与元数据，单模型可查', async () => {
    const list = await (await fetch(base + '/v1/models')).json();
    assert.equal(list.object, 'list');
    const gpt = list.data.find((m) => m.id === 'mock-gpt');
    assert.ok(gpt, '应包含 mock-gpt');
    assert.ok(gpt.meta.context_length > 0);
    assert.equal(typeof gpt.meta.vision, 'boolean');
    assert.ok(list.data.find((m) => m.id === 'fb').meta.alias === true, '别名带 alias 标记');
    const one = await fetch(base + '/v1/models/mock-gpt');
    assert.equal(one.status, 200);
    assert.equal((await one.json()).id, 'mock-gpt');
    assert.equal((await fetch(base + '/v1/models/nope-xyz')).status, 404);
  });

  await test('compat: /v1/responses 非流式与流式事件', async () => {
    const r = await post(base, '/v1/responses', { model: 'mock-gpt', input: 'say hi', max_output_tokens: 32 });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.object, 'response');
    assert.ok(j.output_text.length > 0);
    assert.ok(j.usage.input_tokens >= 0);
    const s = await post(base, '/v1/responses', { model: 'mock-gpt', input: 'stream', stream: true });
    assert.equal(s.status, 200);
    assert.ok(String(s.headers.get('content-type')).includes('text/event-stream'));
    const txt = await s.text();
    assert.ok(txt.includes('response.created'));
    assert.ok(txt.includes('response.completed'));
    assert.ok(txt.includes('response.output_text.delta'));
  });

  await test('compat: /v1/completions 与 /v1/usage 报表', async () => {
    const r = await post(base, '/v1/completions', { model: 'mock-gpt', prompt: 'hello', max_tokens: 16 });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.object, 'text_completion');
    assert.ok(j.choices[0].text.length > 0);
    const u = await (await fetch(base + '/v1/usage?days=7')).json();
    assert.equal(u.object, 'usage');
    assert.ok(u.total.requests >= 1);
    assert.ok(Array.isArray(u.by_provider));
  });

  await test('compat: Gemini countTokens / Ollama 模型面 / MCP', async () => {
    const ct = await post(base, '/v1beta/models/mock-gemini:countTokens', { contents: [{ parts: [{ text: '你好世界' }] }] });
    assert.equal(ct.status, 200);
    assert.ok((await ct.json()).totalTokens > 0);
    const ver = await (await fetch(base + '/api/version')).json();
    assert.equal(ver.version, VERSION, '/api/version 不得硬编码旧版本');
    const tags = await (await fetch(base + '/api/tags')).json();
    assert.ok(Array.isArray(tags.models) && tags.models.length > 0);
    assert.ok(tags.models[0].name && tags.models[0].details);
    const chat = await post(base, '/api/chat', { model: 'mock-gpt', stream: false, messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(chat.status, 200);
    const cj = await chat.json();
    assert.equal(cj.done, true);
    assert.ok(cj.message.content.length > 0);
    const gen = await post(base, '/api/generate', { model: 'mock-gpt', stream: false, prompt: 'hi' });
    assert.equal(gen.status, 200);
    assert.equal((await gen.json()).done, true);
    const init = await (await post(base, '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).json();
    assert.equal(init.result.serverInfo.name, 'omnigate');
    assert.ok(init.result.protocolVersion);
    const tools = await (await post(base, '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    assert.ok(tools.result.tools.some((t) => t.name === 'list_models'));
    const call = await (await post(base, '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_models', arguments: {} } })).json();
    assert.ok(call.result.content[0].text.includes('mock-gpt'));
  });

  await test('compat: /v1/search 未配置 501，/v1/rerank 本地 BM25 兜底', async () => {
    const r = await post(base, '/v1/search', { query: 'omnigate' });
    assert.equal(r.status, 501);
    const j = await r.json();
    assert.equal(j.error.code, 'SEARCH_NOT_CONFIGURED');
    const engines = await (await fetch(base + '/v1/search/engines')).json();
    assert.deepEqual(engines.engines, []);
    const rr = await post(base, '/v1/rerank', { query: '存储', documents: ['存储引擎', '网络协议', '数据库存储'] });
    assert.equal(rr.status, 200);
    const rj = await rr.json();
    assert.equal(rj.results[0].index, 0);
    assert.equal(rj.meta.engine, 'local-bm25');
  });

  await test('admin: /api overview / keys / profiles / routing / settings / models', async () => {
    const ov = await (await fetch(base + '/api/overview')).json();
    assert.ok(ov.stats && ov.providers >= 3);
    assert.ok(ov.version);
    const created = await post(base, '/api/keys', { provider: 'mockoa', label: 'k1', key: 'sk-test-abc-123456' });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).count, 1);
    const keys = await (await fetch(base + '/api/keys')).json();
    assert.ok(keys.keys.length >= 1);
    assert.ok(!JSON.stringify(keys.keys).includes('sk-test-abc-123456'), '列表不得回显明文 Key');
    const prof = await (await fetch(base + '/api/profiles')).json();
    assert.ok(prof.profiles.length >= 6);
    const act = await post(base, '/api/profiles/active', { id: 'balanced' });
    assert.equal((await act.json()).active, 'balanced');
    const routing = await (await fetch(base + '/api/routing')).json();
    assert.equal(routing.active, 'balanced');
    const put = await fetch(base + '/api/settings/routing', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: { strategy: 'cost' } }) });
    assert.equal(put.status, 200);
    const badSetting = await fetch(base + '/api/settings/not_a_key');
    assert.equal(badSetting.status, 404);
    const models = await (await fetch(base + '/api/models')).json();
    assert.ok(models.data.length >= 4);
    const h = await (await fetch(base + '/api/health')).json();
    assert.equal(h.ok, true);
    assert.ok(h.profiles >= 6);
  });

  await test('admin: 备份创建/列表/下载/删除 + 压缩预览 + 用量报表', async () => {
    const c = await post(base, '/api/backups', { label: 'selftest' });
    assert.equal(c.status, 201);
    const meta = (await c.json()).backup;
    assert.ok(meta.file.endsWith('.db'));
    const list = await (await fetch(base + '/api/backups')).json();
    assert.ok(list.backups.some((b) => b.file === meta.file));
    const dl = await fetch(base + '/api/backups/' + encodeURIComponent(meta.file) + '/download');
    assert.equal(dl.status, 200);
    assert.ok((await dl.arrayBuffer()).byteLength > 0);
    const prev = await post(base, '/api/compression/preview', { config: { triggerTokens: 10, keepLastMessages: 2 }, messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'a'.repeat(4000) },
      { role: 'assistant', content: 'b'.repeat(4000) },
      { role: 'user', content: 'latest question' },
    ] });
    assert.equal(prev.status, 200);
    const pj = await prev.json();
    assert.equal(pj.stats.compressed, true);
    assert.ok(pj.stats.saved > 0);
    const usage = await (await fetch(base + '/api/usage?days=7')).json();
    assert.equal(usage.object, 'usage');
    assert.ok(usage.total.requests >= 1);
    const del = await fetch(base + '/api/backups/' + encodeURIComponent(meta.file), { method: 'DELETE' });
    assert.equal(del.status, 200);
  });

  await test('admin: URL 令牌签发、/v1/t 入口与无效令牌 401', async () => {
    const c = await post(base, '/api/url-tokens', { name: 't1' });
    assert.equal(c.status, 201);
    const t = (await c.json()).token;
    assert.ok(t.startsWith('ut_'));
    const r = await post(base, '/v1/t/' + t + '/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'via token' }] });
    assert.equal(r.status, 200);
    const bad = await post(base, '/v1/t/ut_bogus/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'x' }] });
    assert.equal(bad.status, 401);
    const tokens = await (await fetch(base + '/api/url-tokens')).json();
    assert.ok(tokens.tokens.length >= 1);
  });

  await test('ledger: attempts 逐跳落库并可通过 /api/analytics/requests/:id 回放', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'trace me' }] });
    assert.equal(r.status, 200);
    const logs = await (await fetch(base + '/api/logs?limit=1')).json();
    const row = logs.logs[0];
    assert.ok(row && row.id);
    const detail = await (await fetch(base + '/api/analytics/requests/' + row.id)).json();
    assert.ok(detail.request);
    assert.ok(Array.isArray(detail.attempts) && detail.attempts.length >= 1, '应至少有一条 attempt');
    assert.ok(detail.attempts[0].provider);
  });

  await test('models: auto 档位在 /v1/models 与管理面路由表可见', async () => {
    const body = await (await fetch(base + '/v1/models')).json();
    const ids = body.data.map((m) => m.id);
    for (const id of ['auto', 'auto/fast', 'auto/cheap', 'auto/coding', 'auto/offline', 'auto/smart', 'auto/lkgp', 'auto/free']) {
      assert.ok(ids.includes(id), '缺少自动档位 ' + id);
    }
    const autoCard = body.data.find((m) => m.id === 'auto');
    assert.equal(autoCard.meta.auto, true);
    const one = await (await fetch(base + '/v1/models/auto')).json();
    assert.equal(one.id, 'auto');
    const r = await (await fetch(base + '/api/routing')).json();
    assert.ok(Array.isArray(r.autoModels) && r.autoModels.length >= 8);
    assert.ok(Array.isArray(r.strategies) && r.strategies.length >= 12);
  });

  await test('routing: model=auto 自动挑选上游，策略可被请求头覆盖', async () => {
    const r = await post(base, '/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'pick anyone' }] });
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('x-omnigate-provider'), '应回传选中的平台');
    const j = await r.json();
    assert.ok(j.choices && j.choices[0].message.content);
    const r2 = await post(base, '/v1/chat/completions', { model: 'auto/fast', messages: [{ role: 'user', content: 'fast please' }] }, { 'x-omnigate-strategy': 'latency' });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('x-omnigate-strategy'), 'latency');
    const r3 = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'p2c please' }] }, { 'x-omnigate-strategy': 'p2c' });
    assert.equal(r3.status, 200);
    assert.equal(r3.headers.get('x-omnigate-strategy'), 'p2c');
  });

  await test('routing: 未知模型可配置回落 auto，严格模式仍 404', async () => {
    const put = (value) => fetch(base + '/api/settings/unknown_model', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }),
    });
    const putRouting = (value) => fetch(base + '/api/routing', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unknownModel: value }),
    });
    assert.equal((await putRouting('auto')).status, 200);
    assert.equal((await (await fetch(base + '/api/routing')).json()).unknownModel, 'auto');
    const r = await post(base, '/v1/chat/completions', { model: '自己的', messages: [{ role: 'user', content: 'works?' }] });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-omnigate-model-fallback'), 'auto');
    assert.equal(decodeURIComponent(r.headers.get('x-omnigate-model-requested') || ''), '自己的');
    const foreign = await post(base, '/v1/chat/completions', { model: 'gpt-4o', messages: [{ role: 'user', content: 'foreign id' }] });
    assert.equal(foreign.status, 200);
    assert.equal(foreign.headers.get('x-omnigate-model-fallback'), 'auto');
    assert.equal(decodeURIComponent(foreign.headers.get('x-omnigate-model-requested') || ''), 'gpt-4o');
    const rr = await post(base, '/v1/responses', { model: '自己的', input: 'works?' });
    assert.equal(rr.status, 200);
    const streamed = await post(base, '/v1/chat/completions', { model: '自己的', stream: true, messages: [{ role: 'user', content: 'works?' }] });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get('x-omnigate-model-fallback'), 'auto');
    assert.equal(decodeURIComponent(streamed.headers.get('x-omnigate-model') || ''), '自己的');
    assert.match(await streamed.text(), /^data: /);
    assert.equal((await put('reject')).status, 200);
    assert.equal((await post(base, '/v1/responses', { model: '自己的', input: 'works?' })).status, 404);
    const strict = await post(base, '/v1/chat/completions', { model: '自己的', messages: [{ role: 'user', content: 'works?' }] });
    assert.equal(strict.status, 404);
    assert.equal((await strict.json()).error.code, 'MODEL_NOT_FOUND');
  });

  await test('guardrails: 模型黑名单/输入规则/PII 脱敏与管理面可配', async () => {
    const g0 = await (await fetch(base + '/api/guardrails')).json();
    assert.equal(g0.summary.enabled, false);
    const put = (body) => fetch(base + '/api/guardrails', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const set = await put({ enabled: true, denyModels: ['mock-gpt'], blockPatterns: ['secret-project-x'], pii: true, maxInputChars: 10000 });
    assert.equal(set.status, 200);
    const sj = await set.json();
    assert.equal(sj.summary.denyModels, 1);

    const denied = await post(base, '/v1/chat/completions', { model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error.code, 'GUARDRAIL_MODEL_DENIED');

    const blocked = await post(base, '/v1/chat/completions', { model: 'mock-claude', messages: [{ role: 'user', content: '请处理 secret-project-x 的资料' }] });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).error.code, 'GUARDRAIL_INPUT_BLOCKED');

    const okr = await post(base, '/v1/chat/completions', { model: 'mock-claude', messages: [{ role: 'user', content: '联系我 test@example.com' }] });
    assert.equal(okr.status, 200);
    assert.ok(Number(okr.headers.get('x-omnigate-redactions')) >= 1, '应回传脱敏计数');
    await okr.json();

    await put({ enabled: false });
    const off = await (await fetch(base + '/api/guardrails')).json();
    assert.equal(off.summary.enabled, false);
  });

  await test('routing: 模型偏好优先于评测分，排行榜可手动导入并影响 auto', async () => {
    const putPref = (preferences) => fetch(base + '/api/model-preferences', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preferences }),
    });
    assert.equal((await putPref([{ pattern: 'mock-claude' }, { pattern: 'mock-gemini' }])).status, 200);
    const pv = await (await fetch(base + '/api/model-preferences')).json();
    assert.equal(pv.preferences.length, 2);
    assert.ok(pv.resolved[0].hits.some((h) => h.model === 'mock-claude'), '偏好应命中本地模型');

    const prefer = await post(base, '/v1/chat/completions', { model: 'auto/prefer', messages: [{ role: 'user', content: 'prefer?' }] });
    assert.equal(prefer.status, 200);
    assert.equal(prefer.headers.get('x-omnigate-provider'), 'mockan');
    await prefer.json();

    const imp = await fetch(base + '/api/leaderboard/refresh', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ id: 'mock-bad-1', name: 'Mock Bad 1', score: 99 }, { id: 'mock-bad-2', name: 'Mock Bad 2', score: 98 }, { id: 'mock-bad-3', name: 'Mock Bad 3', score: 97 }, { id: 'mock-claude', name: 'Mock Claude', score: 90, intelligence: 90 }, { id: 'mock-best', name: 'Mock Best', score: 95, intelligence: 95 }, { id: 'mock-gemini', name: 'Mock Gemini', score: 20, intelligence: 20 }] }),
    });
    assert.equal(imp.status, 200);
    const impj = await imp.json();
    assert.equal(impj.count, 6);
    assert.equal(impj.status.enabled, false, '测试配置应关闭自动刷新，避免联网');
    const lb = await (await fetch(base + '/api/leaderboard?limit=5')).json();
    assert.equal(lb.rows[0].id, 'mock-bad-1');
    assert.equal(lb.rows[0].rank, 1);
    assert.ok((lb.matched || []).some((x) => x.model === 'mock-claude'), '应回传本地匹配');

    // auto/bench 必须遍历同一平台的全部模型：旧实现每平台只看 models[0]（mock-gpt 无分），会错选 mockan。
    const bench = await post(base, '/v1/chat/completions', { model: 'auto/bench', messages: [{ role: 'user', content: 'bench?' }] });
    assert.equal(bench.status, 200);
    assert.equal(bench.headers.get('x-omnigate-provider'), 'mockoa');
    assert.equal(bench.headers.get('x-omnigate-upstream-model'), 'mock-best');
    await bench.json();

    // 长上下文是请求属性，不是平台能力：曾经因为 caps 里塞了 long，所有平台被硬过滤成 NO_CANDIDATE。
    const longReq = await post(base, '/v1/chat/completions', { model: 'auto/bench', messages: [{ role: 'user', content: '长'.repeat(21000) }], max_tokens: 8 });
    assert.equal(longReq.status, 200, '长上下文不应被当成平台能力缺失');
    assert.ok(Number(longReq.headers.get('x-omnigate-candidates')) > 0);
    await longReq.json();

    // 图片请求必须有视觉平台候选：不能因为平台能力只写 text 而 422/404。
    const visionReq = await post(base, '/v1/chat/completions', { model: 'auto/bench', messages: [{ role: 'user', content: [{ type: 'text', text: '描述这张图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } }] }] });
    assert.equal(visionReq.status, 200, '图片请求应路由到视觉平台');
    assert.ok(['mockoa', 'mockan', 'mockgm'].includes(visionReq.headers.get('x-omnigate-provider')));
    await visionReq.json();

    await putPref([{ pattern: 'mock-gemini' }]);
    const prefer2 = await post(base, '/v1/chat/completions', { model: 'auto/prefer', messages: [{ role: 'user', content: 'prefer2?' }] });
    assert.equal(prefer2.headers.get('x-omnigate-provider'), 'mockgm');
    await prefer2.json();

    await fetch(base + '/api/leaderboard', { method: 'DELETE' });
    await putPref([]);
  });

  await test('free-nodes: 免登录节点可添加/探活/接入路由，删除后收起', async () => {
    const put = (p, body) => fetch(base + p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const on = await put('/api/free-nodes/settings', { enabled: true });
    assert.equal(on.status, 200);
    const added = await post(base, '/api/free-nodes', {
      id: 'mockfree', name: 'Mock Free', baseUrl: MOCK + '/openai', modelsUrl: MOCK + '/models',
      keyless: true, models: ['free-gpt'], protocol: 'openai',
    });
    assert.equal(added.status, 201);
    const j = await added.json();
    assert.equal(j.node.status, 'ok');
    assert.ok(j.merged.includes('mockfree'), '应并入 providers');
    const list = await (await fetch(base + '/api/free-nodes')).json();
    assert.equal(list.enabled, true);
    assert.ok(list.nodes.some((n) => n.id === 'mockfree'));
    const models = await (await fetch(base + '/v1/models')).json();
    assert.ok(models.data.some((m) => m.id === 'free-gpt'), '免费节点模型应出现在 /v1/models');
    const chat = await post(base, '/v1/chat/completions', { model: 'free-gpt', messages: [{ role: 'user', content: 'free?' }] });
    assert.equal(chat.status, 200);
    assert.equal(chat.headers.get('x-omnigate-provider'), 'mockfree');
    await chat.json();
    const del = await fetch(base + '/api/free-nodes/mockfree', { method: 'DELETE' });
    assert.equal(del.status, 200);
    const models2 = await (await fetch(base + '/v1/models')).json();
    assert.ok(!models2.data.some((m) => m.id === 'free-gpt'));
    await put('/api/free-nodes/settings', { enabled: false });
  });

  await test('free-nodes: 周期设置/独立权重/免费档预设目录', async () => {
    const put = (p, body) => fetch(base + p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const settings = await put('/api/free-nodes/settings', { enabled: true, intervalMin: 30 });
    assert.equal(settings.status, 200);
    const sj = await settings.json();
    assert.equal(sj.intervalMin, 30);
    assert.ok(sj.scheduler && sj.scheduler.nextAt > Date.now(), '启用后应安排周期探活');
    const clamped = await (await put('/api/free-nodes/settings', { intervalMin: 0 })).json();
    assert.equal(clamped.intervalMin, 1);
    const restored = await (await put('/api/free-nodes/settings', { intervalMin: 15 })).json();
    assert.equal(restored.intervalMin, 15);

    const added = await post(base, '/api/free-nodes', {
      id: 'mockweight', name: 'Mock Weight', baseUrl: MOCK + '/openai', modelsUrl: MOCK + '/models',
      keyless: true, models: ['free-weighted'], protocol: 'openai', weight: 9,
    });
    assert.equal(added.status, 201);
    const list = await (await fetch(base + '/api/free-nodes')).json();
    const node = list.nodes.find((n) => n.id === 'mockweight');
    assert.equal(node.weight, 9);
    assert.ok(list.weighted >= 9, 'summary 应累计权重');
    const providers = await (await fetch(base + '/admin/api/providers')).json();
    const pv = providers.providers.find((p) => p.id === 'mockweight');
    assert.equal(pv.priority, 10, 'weight 9 应映射 priority 10');
    const up = await (await put('/api/free-nodes/mockweight', { weight: 2 })).json();
    assert.equal(up.node.weight, 2);
    const providers2 = await (await fetch(base + '/admin/api/providers')).json();
    assert.equal(providers2.providers.find((p) => p.id === 'mockweight').priority, 80);
    const clampW = await (await put('/api/free-nodes/mockweight', { weight: 99 })).json();
    assert.equal(clampW.node.weight, 10);

    const presets = await (await fetch(base + '/api/free-nodes/presets')).json();
    assert.ok(Array.isArray(presets.presets) && presets.presets.length >= 15, '预设目录至少 15 家');
    const groq = presets.presets.find((p) => p.id === 'groq');
    assert.ok(groq && /^https:\/\//.test(groq.baseUrl) && groq.quota, '预设应含 baseUrl 与免费额度');
    assert.ok(presets.presets.some((p) => p.id === 'cloudflare' && p.requiresAccountId), 'Cloudflare 需 Account ID');
    const noKey = await post(base, '/api/free-nodes', { presetId: 'groq' });
    assert.equal(noKey.status, 400, '缺 Key 的免费档应拒绝');
    const badPreset = await post(base, '/api/free-nodes', { presetId: 'nope', apiKey: 'x' });
    assert.equal(badPreset.status, 404);

    await fetch(base + '/api/free-nodes/mockweight', { method: 'DELETE' });
    await put('/api/free-nodes/settings', { enabled: false });
  });

  await test('free-nodes: 全网发现自动启用免 Key 节点，需 Key 端点禁用收录并可补 Key 启用', async () => {
    const put = (p, body) => fetch(base + p, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await put('/api/free-nodes/settings', { enabled: true });

    const meta = await (await fetch(base + '/api/free-nodes/discovery')).json();
    assert.ok(meta.catalog >= 30, '内置候选目录应覆盖 FreeLLMAPI/cool-ai-stuff 端点');
    assert.equal(meta.allowPrivate, false, '默认必须拒绝内网地址');
    assert.equal(meta.includeNeedsKey, true, '默认应收录需 Key 端点');

    const res = await post(base, '/api/free-nodes/discover', {
      sources: [MOCK + '/discovery'], search: false, includeCatalog: false,
      maxProbe: 5, concurrency: 2, allowPrivate: true, autoAdd: true, includeNeedsKey: true,
    });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.ok(j.counts.candidates >= 2, '清单里应提取出候选端点');
    assert.ok(j.counts.ok >= 1, '应有匿名可用节点');
    assert.ok(j.counts.needsKey >= 1, '应识别出 401 的需 Key 端点');
    assert.ok(j.counts.needsKeyAdded >= 1, '需 Key 端点应被禁用收录');
    const open = j.added.find((a) => !a.needsKey);
    const locked = j.added.find((a) => a.needsKey);
    assert.ok(open && open.enabled === true, '免 Key 可用节点应直接启用');
    assert.ok(locked && locked.enabled === false, '需 Key 端点应收录为禁用');
    assert.ok(/^web-/.test(open.id) && /^web-/.test(locked.id), '发现节点应有独立 id');

    const list = await (await fetch(base + '/api/free-nodes')).json();
    const openNode = list.nodes.find((n) => n.id === open.id);
    const lockedNode = list.nodes.find((n) => n.id === locked.id);
    assert.ok(openNode && openNode.status === 'ok', '免 Key 节点应落库并标 ok');
    assert.ok(lockedNode && lockedNode.status === 'needsKey' && lockedNode.enabled === false, '需 Key 节点应禁用待填');
    assert.equal(lockedNode.hasKey, false);
    assert.equal('apiKey' in lockedNode, false, '对外不得泄露 apiKey');
    assert.ok(list.discovery && list.discovery.lastRun && list.discovery.lastRun.counts.added >= 2, '应记录上次发现结果');

    const picked = await (await put('/api/free-nodes/' + encodeURIComponent(locked.id), { apiKey: 'test-key', keyless: false })).json();
    assert.equal(picked.node.hasKey, true, '补 Key 后应标记 hasKey');
    assert.equal('apiKey' in picked.node, false, '响应不得回显 Key');
    const probed = await (await post(base, '/api/free-nodes/' + encodeURIComponent(locked.id) + '/probe', {})).json();
    assert.equal(probed.node.status, 'ok', '补 Key 后探活应通过');
    assert.ok((probed.node.models || []).includes('secure-gpt'), '应探到需 Key 端点的模型');
    await put('/api/free-nodes/' + encodeURIComponent(locked.id), { enabled: true });

    const models = await (await fetch(base + '/v1/models')).json();
    assert.ok(models.data.some((m) => m.id === 'free-gpt'), '免 Key 发现节点应并入模型列表');
    assert.ok(models.data.some((m) => m.id === 'secure-gpt'), '补 Key 启用的节点应并入模型列表');
    const chat = await post(base, '/v1/chat/completions', { model: 'free-gpt', messages: [{ role: 'user', content: 'discovered?' }] });
    assert.equal(chat.status, 200);
    assert.equal(chat.headers.get('x-omnigate-provider'), open.id);
    await chat.json();
    const chat2 = await post(base, '/v1/chat/completions', { model: 'secure-gpt', messages: [{ role: 'user', content: 'keyed?' }] });
    assert.equal(chat2.status, 200);
    assert.equal(chat2.headers.get('x-omnigate-provider'), locked.id);
    await chat2.json();

    for (const a of j.added) await fetch(base + '/api/free-nodes/' + encodeURIComponent(a.id), { method: 'DELETE' });
    await put('/api/free-nodes/settings', { enabled: false });
  });
  await test('free-nodes: 已知免费模型节点不可用时不静默换模型', async () => {
    app.store.saveFreeNode({ id: 'down-free-test', name: 'down free', baseUrl: 'https://example.invalid/v1', models: ['down-only-model'], keyless: true, status: 'down', enabled: true, detail: 'chat HTTP 429' });
    try {
      const r = await post(base, '/v1/chat/completions', { model: 'down-only-model', messages: [{ role: 'user', content: 'hi' }] });
      assert.equal(r.status, 503);
      const body = await r.json();
      assert.equal(body.error.code, 'FREE_NODE_UNAVAILABLE');
      assert.equal(r.headers.get('x-omnigate-free-node'), 'down-free-test');
      assert.equal(r.headers.get('x-omnigate-free-node-status'), 'down');
    } finally {
      app.store.removeFreeNode('down-free-test');
    }
  });

  await test('free-nodes: 内置种子覆盖 BlockRun/Vireonix/ch.at 与刷新后的 Kilo 免费模型', async () => {
    const seeds = new Map(FREE_NODE_SEEDS.map((s) => [s.id, s]));
    for (const id of ['pollinations', 'llm7', 'ovh-ai', 'ovh-vision', 'blockrun', 'vireonix', 'chat-at', 'kilo', 'opencode-free']) {
      assert.ok(seeds.has(id), '缺少内置免登录种子: ' + id);
    }
    assert.deepEqual(seeds.get('blockrun').models, ['nvidia/nemotron-3.5-lightning', 'nvidia/nemotron-3.5-bolt', 'poolside/laguna-xs-2.1']);
    assert.deepEqual(seeds.get('vireonix').models, ['auto']);
    assert.equal(seeds.get('vireonix').weight, 6);
    assert.equal(seeds.get('chat-at').baseUrl, 'https://ch.at/v1');
    assert.deepEqual(seeds.get('chat-at').models, ['auto']);
    assert.ok(seeds.get('kilo').models.includes('kilo-auto/free'), 'Kilo 应包含 kilo-auto/free');
    assert.ok(seeds.get('kilo').models.includes('nvidia/nemotron-3.5-lightning:free'), 'Kilo 应包含刷新后的 lightning:free');
    assert.ok(seeds.get('kilo').models.includes('openrouter/free'), 'Kilo 应包含 openrouter/free');
    assert.equal(seeds.get('kilo').meta.seedRev, 3);
    // OpenCode Zen 的免密车道：模型可列、推理可能 429；至少要保证接口与指纹形态接对。
    const oc = seeds.get('opencode-free');
    assert.equal(oc.baseUrl, 'https://opencode.ai/zen/v1');
    assert.equal(oc.meta.style, 'opencode-free');
    assert.equal(oc.meta.probeChat, true);
    const ocProvider = freeNodeProvider(oc);
    assert.equal(oc.models.length, 11);
    assert.equal(oc.meta.seedRev, 2);
    assert.ok(oc.models.includes('big-pickle'), 'OpenCode 应收录 big-pickle（0 价默认模型）');
    assert.equal(ocProvider.headers.authorization, 'Bearer public');
    assert.equal(ocProvider.freeStyle, 'opencode-free');
    const ocBody = applyFreeNodeBody(ocProvider, { messages: [{ role: 'user', content: 'ping' }] });
    assert.deepEqual(ocBody.tools.map((t) => t.function.name).sort(), ['bash', 'glob', 'grep', 'read']);
    assert.equal(ocBody.tool_choice, 'none');
    const ocHeaders = applyFreeNodeHeaders(ocProvider, {}, 'req_test');
    assert.match(ocHeaders['x-opencode-session'], /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    assert.match(ocHeaders['x-opencode-request'], /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
    assert.equal(ocHeaders['x-opencode-client'], 'desktop');
  });

  // ---------------- 单 Key 自动发现（discover）----------------
  await test('discover: mock 上游能摸出全部可对话模型', async () => {
    const r = await discoverModels({ baseUrl: MOCK + '/openai', apiKey: 'test-key', protocol: 'openai', maxChatProbes: 6 });
    assert.equal(r.ok, true);
    assert.equal(r.listStatus, 200);
    assert.ok(r.total >= 2, '应拿到 >=2 个模型，实际 ' + r.total);
    assert.ok(r.verifiedModels.includes('free-gpt'), 'verifed 应含 free-gpt：' + r.verifiedModels.join(','));
    assert.ok(r.verifiedModels.includes('free-gpt-2'));
    assert.equal(r.verified.length, 2, '两个都应实测通过');
    // 关键不变量：verified 里每一个都必须来自真实 200，不能凭空塞 ``unverified`` 冒充可用
    assert.equal(r.unverifiedModels.length, 0, '两个都试过了，不该有未验证项');
  });

  await test('discover: 非聊天模型被分到 nonChat，不进对话候选', async () => {
    // mock 的 /models 只回两个聊天模型；这里直接给一个带 embedding 的名字验证过滤规则
    const r = await discoverModels({ baseUrl: MOCK + '/secure/v1', apiKey: 'test-key', protocol: 'openai', maxChatProbes: 2 });
    assert.equal(r.listStatus, 200);
    assert.ok(r.chatCandidates.includes('secure-gpt'), 'secure-gpt 应在候选：' + r.chatCandidates.join(','));
  });

  await test('discover: Key 无效时判 401 且不谎报可用', async () => {
    const r = await discoverModels({ baseUrl: MOCK + '/secure/v1', apiKey: 'wrong', protocol: 'openai', maxChatProbes: 4 });
    assert.equal(r.ok, false, '400/401 时不能报 ok');
    assert.ok(r.listStatus === 401 || r.listStatus === 403 || r.listStatus === 400, '列表应被判鉴权失败，实际 ' + r.listStatus);
    assert.match(r.diagnosis, /401|403|无效|无权限|未拿到/);
  });

  await test('discover: Base URL 非法时立刻拒绝，不发任何请求', async () => {
    const r = await discoverModels({ baseUrl: 'ftp://nope', apiKey: 'k' });
    assert.equal(r.ok, false);
    assert.match(r.error, /http|https/);
    assert.equal(r.steps.length, 0, '非法 URL 不该产生探测步骤');
  });

  await test('discover: 网络不可达给出可读诊断而不是抛异常', async () => {
    const r = await discoverModels({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', timeoutMs: 3000, maxChatProbes: 1 });
    assert.equal(r.ok, false);
    assert.equal(r.total, 0);
    assert.match(r.diagnosis, /未拿到|不可达|fetch/);
  });

  await test('discover 端点: 无 Key 时 400 NO_API_KEY，不静默保存', async () => {
    const cfg = makeConfig();
    cfg.providers = {};
    cfg.aliases = {};
    const appD = createApp({ config: cfg });
    const baseD = await listen(appD.server);
    try {
      const r = await post(baseD, '/admin/api/providers/discover', { baseUrl: MOCK + '/openai', protocol: 'openai' });
      assert.equal(r.status, 400);
      const j = await r.json();
      assert.equal(j.error.code, 'NO_API_KEY');
      const list = await (await fetch(baseD + '/admin/api/providers')).json();
      assert.equal(list.providers.length, 0, '被拒时不该凭空造出平台');
    } finally { appD.server.close(); appD.ledger.close(); }
  });

  await test('discover 端点: 只探测不写盘（providers 数量不变）', async () => {
    const cfg = makeConfig();
    const appD = createApp({ config: cfg });
    const baseD = await listen(appD.server);
    try {
      const before = (await (await fetch(baseD + '/admin/api/providers')).json()).providers.length;
      const r = await post(baseD, '/admin/api/providers/discover', {
        baseUrl: MOCK + '/openai', apiKey: 'test-key', protocol: 'openai', maxChatProbes: 2,
      });
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.ok(j.allModels.length >= 2);
      const after = (await (await fetch(baseD + '/admin/api/providers')).json()).providers.length;
      assert.equal(after, before, '自动搜索不允许副作用写盘');
    } finally { appD.server.close(); appD.ledger.close(); }
  });

  await test('discover 端点: 已存 Key 可被回查（不被目录空 Key 覆盖）', async () => {
    // 回归：toProviderConfig(catEntry,"") 的 apiKey 恒为空串，
    // 若合并顺序写成 {...existing, ...base} 会把已配好的 Key 抹成空，
    // 表现为「明明配过却报 NO_API_KEY」——这是实现过程中真实踩到并修掉的 bug。
    const cfg = makeConfig();
    cfg.providers = { mc: { baseUrl: MOCK + '/openai', protocol: 'openai', apiKey: 'stored-key', models: [] } };
    cfg.aliases = {};
    const appD = createApp({ config: cfg });
    const baseD = await listen(appD.server);
    try {
      const r = await post(baseD, '/admin/api/providers/discover', { id: 'mc', protocol: 'openai', maxChatProbes: 2 });
      assert.equal(r.status, 200, '存量 Key 应能回查却报 400 说明 Key 被覆盖了');
      const j = await r.json();
      assert.ok(j.allModels.length >= 2, '应拿回模型清单，实际 ' + j.allModels.length);
    } finally { appD.server.close(); appD.ledger.close(); }
  });

  // ---------------- 汇总 ----------------
  console.log('\n' + '='.repeat(60));
  const total = passed + skipped + failures.length;
  console.log(`通过 ${passed} / ${total}` + (skipped ? `（跳过 ${skipped}：环境受限未判定）` : ''));
  if (skipped) console.log(`跳过 ${skipped} 条，均因运行环境不可判定，不代表用例不成立`);
  if (failures.length) {
    console.log('失败用例：');
    for (const f of failures) console.log(` - ${f.name}\n   ${f.error.stack?.split('\n').slice(0, 4).join('\n   ')}`);
  }
  app.server.close(); app2.server.close(); mock.close(); app.ledger.close(); app2.ledger.close();
  process.exit(failures.length ? 1 : 0);
}

run().catch((e) => { console.error('FATAL', e); process.exit(2); });
