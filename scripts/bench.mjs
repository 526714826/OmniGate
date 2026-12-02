// 并发压测：吞吐 / 延迟分位 / 错误率 / 账本一致性（真实进程 + 真实 HTTP）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const PORT = Number(process.env.BENCH_PORT ?? 8898);
const MOCK_PORT = Number(process.env.BENCH_MOCK_PORT ?? 9203);
const CONC = Number(process.env.BENCH_CONC ?? 24);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 12); // 总请求数 = CONC * ROUNDS
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (n) => new Promise((r) => setTimeout(r, n));

fs.mkdirSync('.tmp', { recursive: true });
const DB = '.tmp/bench-' + process.pid + '-' + Date.now() + '.db';
const cfg = path.join('.tmp', 'bench.config.json');
fs.writeFileSync(cfg, JSON.stringify({
  settings: {
    auth: { enabled: false },
    cache: { enabled: false },
    ledger: { enabled: true, path: DB },
    log: { requestBodies: false },
    router: { timeoutMs: 30000 },
  },
  aliases: { 'bench-openai': { provider: 'mock', model: 'mock-gpt' }, 'bench-cross': { provider: 'mockan', model: 'mock-claude' } },
  providers: {
    mock: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/openai`, protocol: 'openai', apiKey: 'k', models: ['mock-gpt'], priority: 10 },
    mockan: { baseUrl: `http://127.0.0.1:${MOCK_PORT}/anthropic`, protocol: 'anthropic', apiKey: 'k', models: ['mock-claude'], priority: 20 },
  },
}, null, 2));
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.rmSync(f, { force: true }); } catch {} }

const mock = spawn(process.execPath, ['scripts/mock-run.mjs'], { env: { ...process.env, MOCK_PORT: String(MOCK_PORT) } });
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: { ...process.env, OMNIGATE_CONFIG: cfg, OMNIGATE_PORT: String(PORT), OMNIGATE_LEDGER: DB },
});

async function waitUp(url) {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(url)).ok) return true; } catch {} await sleep(100); }
  return false;
}

const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : 0;

async function main() {
  if (!(await waitUp(`http://127.0.0.1:${MOCK_PORT}/__last`))) throw new Error('mock not up');
  if (!(await waitUp(BASE + '/health'))) throw new Error('server not up');

  console.log(`OmniGate bench: concurrency=${CONC} total=${CONC * ROUNDS}`);

  // 1) 非流式混合负载
  const lat = [];
  let errors = 0;
  const t0 = Date.now();
  const tasks = [];
  for (let i = 0; i < CONC * ROUNDS; i++) {
    tasks.push((async () => {
      const model = i % 3 === 0 ? 'bench-cross' : 'bench-openai';
      const s = Date.now();
      try {
        const r = await fetch(BASE + '/v1/chat/completions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'bench ' + i }] }),
        });
        const j = await r.json();
        if (!r.ok || !j.choices?.[0]?.message) errors++;
        lat.push(Date.now() - s);
      } catch { errors++; lat.push(Date.now() - s); }
    })());
    if (tasks.length % CONC === 0) { await Promise.all(tasks.splice(0)); }
  }
  await Promise.all(tasks);
  const wall = Date.now() - t0;
  lat.sort((a, b) => a - b);

  console.log('\n[非流式]');
  console.log(`  总请求      ${CONC * ROUNDS}`);
  console.log(`  墙钟        ${wall} ms`);
  console.log(`  吞吐        ${(CONC * ROUNDS / (wall / 1000)).toFixed(1)} req/s`);
  console.log(`  延迟 p50    ${pct(lat, 50)} ms`);
  console.log(`  延迟 p95    ${pct(lat, 95)} ms`);
  console.log(`  延迟 p99    ${pct(lat, 99)} ms`);
  console.log(`  最大        ${lat[lat.length - 1]} ms`);
  console.log(`  错误        ${errors}`);

  // 2) 流式吞吐
  const s0 = Date.now();
  let sErr = 0;
  const stasks = [];
  for (let i = 0; i < CONC * 4; i++) {
    stasks.push((async () => {
      try {
        const r = await fetch(BASE + '/v1/chat/completions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: i % 2 ? 'bench-cross' : 'bench-openai', stream: true, messages: [{ role: 'user', content: 'stream ' + i }] }),
        });
        const t = await r.text();
        if (!r.ok || !t.includes('[DONE]')) sErr++;
      } catch { sErr++; }
    })());
  }
  await Promise.all(stasks);
  console.log('\n[流式]');
  console.log(`  总请求      ${CONC * 4}`);
  console.log(`  墙钟        ${Date.now() - s0} ms`);
  console.log(`  错误        ${sErr}`);

  // 3) 账本一致性
  const stats = await (await fetch(BASE + '/admin/api/stats')).json();
  const expected = CONC * ROUNDS + CONC * 4;
  const actual = stats.stats.n;
  console.log('\n[账本]');
  console.log(`  记录数      ${actual} (期望 ${expected})`);
  console.log(`  一致        ${actual === expected ? 'YES' : 'NO'}`);
  console.log(`  平均延迟    ${Math.round(stats.stats.avg_latency)} ms`);
  console.log(`  累计成本    $${Number(stats.stats.cost).toFixed(6)}`);

  const ok = errors === 0 && sErr === 0 && actual === expected;
  console.log('\n' + (ok ? 'BENCH PASS' : 'BENCH FAIL'));
  return ok ? 0 : 1;
}

let code = 2;
try { code = await main(); } catch (e) { console.error('BENCH FATAL', e); }
mock.kill(); server.kill();
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.rmSync(f, { force: true }); } catch {} }
process.exit(code);
