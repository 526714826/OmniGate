// 进程级冒烟测试：真实启动 mock 上游 + OmniGate 进程，走真实 HTTP
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT ?? 8899);
const MOCK_PORT = Number(process.env.SMOKE_MOCK_PORT ?? 9201);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.join(ROOT, '.tmp');

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok, extra });
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${extra ? '  ' + extra : ''}`);
}
const sleep = (n) => new Promise((r) => setTimeout(r, n));

async function waitUp(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(100);
  }
  return false;
}

fs.mkdirSync(TMP, { recursive: true });
const DB = path.join(TMP, 'smoke-' + process.pid + '-' + Date.now() + '.db');
const cfgPath = path.join(TMP, 'smoke.config.json');
fs.writeFileSync(cfgPath, JSON.stringify({
  settings: {
    auth: { enabled: false },
    cache: { enabled: true, ttlSeconds: 60 },
    ledger: { enabled: true, path: DB },
    log: { requestBodies: true },
  },
  aliases: {
    'smoke-auto': { provider: 'mock', model: 'mock-gpt' },
    'smoke-anthropic': { provider: 'mockan', model: 'mock-claude' },
  },
  providers: {
    mock: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/openai`, protocol: 'openai', apiKey: 'k', models: ['mock-gpt'] },
    mockan: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/anthropic`, protocol: 'anthropic', apiKey: 'k', models: ['mock-claude'] },
  },
}, null, 2));

for (const f of [DB, DB + '-wal', DB + '-shm']) {
  try { fs.rmSync(f, { force: true }); } catch {}
}

const mock = spawn(process.execPath, ['scripts/mock-run.mjs'], { cwd: ROOT, env: { ...process.env, MOCK_PORT: String(MOCK_PORT) }, stdio: 'inherit' });
const server = spawn(process.execPath, ['src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, OMNIGATE_CONFIG: cfgPath, OMNIGATE_PORT: String(PORT), OMNIGATE_LEDGER: DB },
  stdio: 'inherit',
});

let exitCode = 0;
let launcher = null;
try {
  check('mock 上游就绪', await waitUp(`http://127.0.0.1:${MOCK_PORT}/__last`));

  const up = await waitUp(BASE + '/health');
  check('OmniGate 进程启动并响应 /health', up);
  if (!up) throw new Error('server did not start');

  const health = await (await fetch(BASE + '/health')).json();
  check('health 报告供应商数量', health.providers === 2, JSON.stringify(health));

  const models = await (await fetch(BASE + '/v1/models')).json();
  check('/v1/models 列出别名与模型', models.data.some((m) => m.id === 'smoke-auto') && models.data.some((m) => m.id === 'mock-claude'));

  const ui = await fetch(BASE + '/');
  const uiText = await ui.text();
  // 产品名 2026-12 由 OmniGate 改为 Gate33（显示层），断言两者皆可
  const BRAND_OK = (s) => uiText.includes('Gate33') || uiText.includes('OmniGate');
  check('控制台首页返回 HTML（新版产品化控制台）', ui.ok && BRAND_OK() && ['快速接入', '分析与额度', '请求日志', '上游密钥', '调试台', '设置与备份'].every((s) => uiText.includes(s)));

  // 内联脚本必须能被解析：防止模板字符串转义被写坏后"页面能开、按钮全废"
  let uiScriptOk = false;
  let uiScriptErr = '';
  const sm = /<script>([\s\S]*?)<\/script>/.exec(uiText);
  if (sm) {
    try { new Function(sm[1]); uiScriptOk = true; } catch (e) { uiScriptErr = e.message; }
  }
  check('控制台内联脚本语法有效', uiScriptOk, uiScriptErr);

  const chat = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'smoke-auto', messages: [{ role: 'user', content: 'ping' }] }),
  });
  const chatJson = await chat.json();
  check('非流式对话可用', chat.ok && chatJson.choices?.[0]?.message?.content === 'echo: ping', JSON.stringify(chatJson.usage));

  const an = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'smoke-anthropic', messages: [{ role: 'user', content: '跨协议' }] }),
  });
  const anJson = await an.json();
  check('OpenAI 入口 → Anthropic 上游翻译', an.ok && anJson.choices?.[0]?.message?.content === 'echo: 跨协议');

  const streamRes = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'smoke-anthropic', stream: true, messages: [{ role: 'user', content: 'sse' }] }),
  });
  const streamText = await streamRes.text();
  let streamed = '';
  for (const block of streamText.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data || data === '[DONE]') continue;
    try { streamed += JSON.parse(data).choices?.[0]?.delta?.content ?? ''; } catch {}
  }
  check('流式 SSE 转发（增量拼接 + [DONE]）',
    streamRes.ok && streamText.includes('data: [DONE]') && streamed.trim() === 'echo: sse',
    JSON.stringify(streamed));

  const metrics = await (await fetch(BASE + '/metrics')).text();
  check('/metrics 输出 Prometheus 指标', metrics.includes('omnigate_requests_total'));

  const stats = await (await fetch(BASE + '/admin/api/stats')).json();
  check('账本记录请求数 >= 3', stats.stats.n >= 3, 'n=' + stats.stats.n);

  const logs = await (await fetch(BASE + '/admin/api/logs?limit=5')).json();
  check('日志含请求体（可回放）', logs.logs.some((l) => l.body_preview));

  const replayTarget = logs.logs.find((l) => l.body_preview && l.status === 'ok');
  if (replayTarget) {
    const rp = await fetch(BASE + '/admin/api/replay/' + replayTarget.id, { method: 'POST' });
    check('回放接口可用', rp.ok);
  }

  const emb = await fetch(BASE + '/v1/embeddings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'smoke-auto', input: 'embed me' }),
  });
  const embJson = await emb.json();
  check('/v1/embeddings 透传可用', emb.ok && Array.isArray(embJson.data?.[0]?.embedding), JSON.stringify(embJson).slice(0, 120));

  const created = await (await fetch(BASE + '/admin/api/keys', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'smoke' }),
  })).json();
  check('管理 API 可签发 Key（明文只回一次）', /^og-/.test(created.key?.key ?? ''));

  // 桌面启动器：spawn 后自等健康检查，再给出控制台地址（--no-open 避免弹窗）
  const launchPort = PORT + 1;
  launcher = spawn(process.execPath, ['scripts/launch.mjs', '--no-open', '--port', String(launchPort)], {
    cwd: ROOT,
    env: { ...process.env, OMNIGATE_CONFIG: cfgPath, OMNIGATE_PORT: String(launchPort) },
    stdio: 'ignore',
  });
  const launchOk = await waitUp(`http://127.0.0.1:${launchPort}/health`, 150);
  check('桌面启动器拉起网关并通过健康检查', launchOk);
} catch (e) {
  console.error('SMOKE FATAL', e);
  exitCode = 2;
} finally {
  mock.kill();
  server.kill();
  if (launcher) launcher.kill();
  setTimeout(() => {
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.rmSync(f, { force: true }); } catch {} }
  }, 500).unref();
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + '='.repeat(60));
console.log(`冒烟通过 ${results.length - failed.length} / ${results.length}`);
if (failed.length) { console.log('失败：' + failed.map((f) => f.name).join('; ')); exitCode = 1; }
process.exit(exitCode);