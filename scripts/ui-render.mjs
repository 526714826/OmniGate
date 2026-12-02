// 控制台真机渲染校验：启动 mock + 网关，用无头浏览器执行页面 JS 并 dump DOM（总览 / 接入指引 / 供应商 三页）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.UI_PORT ?? 8901);
const MOCK_PORT = Number(process.env.UI_MOCK_PORT ?? 9203);
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = path.join(ROOT, '.tmp');
const BROWSERS = [
  process.env.UI_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);

const results = [];
function check(name, ok, extra) {
  results.push({ name, ok: !!ok });
  console.log((ok ? '  ok  ' : '  FAIL') + ' ' + name + (extra ? '  ' + extra : ''));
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
const DB = path.join(TMP, 'ui-' + process.pid + '-' + Date.now() + '.db');
const cfgPath = path.join(TMP, 'ui.config.json');
fs.writeFileSync(cfgPath, JSON.stringify({
  settings: { auth: { enabled: false }, cache: { enabled: true, ttlSeconds: 60 }, ledger: { enabled: true, path: DB }, log: { requestBodies: true } },
  aliases: { 'ui-auto': { provider: 'mock', model: 'mock-gpt' } },
  providers: { mock: { baseUrl: 'http://127.0.0.1:' + MOCK_PORT + '/openai', protocol: 'openai', apiKey: 'k', models: ['mock-gpt'] } },
}, null, 2));

const mock = spawn(process.execPath, ['scripts/mock-run.mjs'], { cwd: ROOT, env: { ...process.env, MOCK_PORT: String(MOCK_PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });
const server = spawn(process.execPath, ['src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, OMNIGATE_CONFIG: cfgPath, OMNIGATE_PORT: String(PORT), OMNIGATE_LEDGER: DB },
  stdio: ['ignore', 'ignore', 'inherit'],
});

let exitCode = 0;
try {
  if (!(await waitUp('http://127.0.0.1:' + MOCK_PORT + '/__last'))) throw new Error('mock 未启动');
  if (!(await waitUp(BASE + '/health'))) throw new Error('网关未启动');

  for (const text of ['ui-one', 'ui-two', 'ui-three']) {
    await fetch(BASE + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ui-auto', messages: [{ role: 'user', content: text }] }),
    });
  }

  await fetch(BASE + '/api/model-preferences', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ preferences: [{ pattern: 'mock-gpt', note: 'UI 断言' }] }),
  });
  await fetch(BASE + '/api/leaderboard/refresh', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'mock-gpt', name: 'Mock GPT', score: 42, intelligence: 42, coding: 40 }] }),
  });

  const browser = BROWSERS.find((b) => fs.existsSync(b));
  if (!browser) {
    console.log('  skip 未找到 Edge/Chrome，跳过真实渲染校验（其余套件不受影响）');
  } else {
    async function dumpDom(hash, tag) {
      const profile = path.join(TMP, 'ui-profile-' + process.pid + '-' + tag);
      const url = BASE + '/' + hash;
      const dom = await new Promise((resolve, reject) => {
        const p = spawn(browser, [
          '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
          '--user-data-dir=' + profile, '--virtual-time-budget=7000', '--dump-dom', url,
        ], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        p.stdout.on('data', (d) => { out += d; });
        p.on('error', reject);
        p.on('exit', () => resolve(out));
        setTimeout(() => { try { p.kill(); } catch {} resolve(out); }, 30000).unref();
      });
      try { fs.writeFileSync(path.join(TMP, 'ui-dom-' + tag + '.html'), dom); } catch {}
      try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
      return dom;
    }

    // ---------- 总览 ----------
    const dom = await dumpDom('', 'overview');
    const view = dom.replace(/<script[\s\S]*?<\/script>/gi, '');
    check('无头浏览器执行页面脚本后返回 DOM', dom.length > 8000, String(dom.length) + ' bytes');
    check('可见区没有字面美元花括号占位符', !/\$\{(esc|[a-zA-Z_])/.test(view));
    check('今日请求 KPI 渲染出具体数值且 >= 3', (() => {
      const m = /id="kpiReq"[^>]*>\s*(\d+)/.exec(view);
      return m && Number(m[1]) >= 3;
    })(), (view.match(/id="kpiReq"[^>]*>\s*\d+/) || [''])[0]);
    check('接口地址渲染为本机 /v1 地址', /id="ovBase"[^>]*>http:\/\/127\.0\.0\.1:\d+\/v1/.test(view),
      (view.match(/id="ovBase"[^>]*>[^<]*/) || [''])[0]);
    check('curl 示例包含真实地址与 free/auto', /id="ovCurl"[^>]*>[\s\S]{0,400}?free\/auto/.test(view));
    check('最近调用表渲染出刚造的流量', /ui-auto|mock-gpt/.test(view));
    check('十个导航页齐备', (view.match(/data-page="/g) || []).length === 10,
      'nav=' + (view.match(/data-page="/g) || []).length);
    check('v0.4 新页面渲染壳存在', ['models', 'routing', 'analytics', 'settings'].every(function (p) { return view.indexOf('id="page-' + p + '"') >= 0; }));
    check('总览渲染免费池区块（非空壳）', /id="poolList"/.test(view) && /(还没有可用免费池|个候选)/.test(view));

    // ---------- 接入指引 ----------
    const gdom = await dumpDom('#guide', 'guide');
    const gview = gdom.replace(/<script[\s\S]*?<\/script>/gi, '');
    check('hash 深链打开接入指引，仅该页可见',
      /<section class="page on" id="page-guide"/.test(gdom) && /<section class="page" id="page-overview"/.test(gdom),
      (gdom.match(/<section[^>]*id="page-guide"[^>]*>/) || [''])[0]);
    check('指引渲染 17 家平台卡片', (gview.match(/data-save="/g) || []).length >= 17,
      'cards=' + (gview.match(/data-save="/g) || []).length);
    check('商汤卡片有编号步骤与注册入口',
      /platform\.sensenova\.cn/.test(gview) && /class="psteps"/.test(gview) && /data-save="sensenova"/.test(gview));
    check('指引统计行渲染出总数（已接入 N 家）', /家 · 已接入 \d+/.test(gview));
    check('自定义平台表单已渲染', /id="npSave"/.test(gview) && /id="npUrl"/.test(gview));

    // ---------- 供应商 ----------
    const pdom = await dumpDom('#providers', 'providers');
    const pview = pdom.replace(/<script[\s\S]*?<\/script>/gi, '');
    check('供应商页渲染出 mock 行与编辑/测试/删除按钮',
      /id="provBody"/.test(pview) && /data-pedit="mock"/.test(pview) && /data-ptest="mock"/.test(pview) && /data-pdel="mock"/.test(pview));
    check('供应商页显示协议与 Key 状态', /openai/i.test(pview) && /(有|缺)/.test(pview));
    check('新增供应商表单存在目录下拉与协议选择',
      /id="pfCatalog"/.test(pview) && /id="pfProto"/.test(pview) && /id="pfSave"/.test(pview));
    check('深链进非总览页时侧栏状态也显示已就绪（不再卡在连接中）',
      /id="sideState"[^>]*>http:\/\/127\.0\.0\.1:\d+\/v1 · \d+ 个平台就绪/.test(pview),
      ((pview.match(/id="sideState"[^>]*>[^<]*/) || [''])[0]));

    // ---------- v0.4 新页面 ----------
    const v4 = [
      { tag: 'models', hash: '#models', probe: /id="mdBody"[\s\S]*?mock-gpt/ },
      { tag: 'routing', hash: '#routing', probe: /(?=[\s\S]*id="rtProfile"[\s\S]*?value="balanced")(?=[\s\S]*auto\/fast)(?=[\s\S]*二选一)(?=[\s\S]*id="rtUnknownModel")(?=[\s\S]*id="prefList"[\s\S]*?mock-gpt)(?=[\s\S]*id="lbBody"[\s\S]*?42\.0)/ },
      { tag: 'analytics', hash: '#analytics', probe: /id="anModels"[\s\S]*?ui-auto/ },
      { tag: 'settings', hash: '#settings', probe: /(?=[\s\S]*id="stHealth"[^>]*>运行正常)(?=[\s\S]*id="stGrDeny")(?=[\s\S]*id="stFreeOn")(?=[\s\S]*id="stFreeEvery")(?=[\s\S]*id="stFreePreset")(?=[\s\S]*id="stFreeDiscover")(?=[\s\S]*id="stFreeDiscoverState")(?=[\s\S]*id="stFreeDiscoverNeedsKey")(?=[\s\S]*data-free-weight)(?=[\s\S]*id="stFreeBody"[\s\S]*pollinations)/ }
    ];
    for (const item of v4) {
      const d = await dumpDom(item.hash, item.tag);
      const v = d.replace(/<script[\s\S]*?<\/script>/gi, '');
      check('v0.4 页面 ' + item.tag + ' 正常渲染（无报错提示）', !/(加载失败|读取失败|操作失败)/.test(v) && v.length > 8000, String(v.length) + ' bytes');
      check('v0.4 页面 ' + item.tag + ' 动态数据已填充', item.probe.test(v));
    }
  }
} catch (e) {
  console.error('UI FATAL', e);
  exitCode = 2;
} finally {
  mock.kill(); server.kill();
  setTimeout(() => {
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.rmSync(f, { force: true }); } catch {} }
    try { fs.rmSync(cfgPath, { force: true }); } catch {}
  }, 500).unref();
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + '='.repeat(60));
console.log('控制台渲染 ' + (results.length - failed.length) + ' / ' + results.length);
if (failed.length) { console.log('失败：' + failed.map((f) => f.name).join('; ')); exitCode = 1; }
process.exit(exitCode);
