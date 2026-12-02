// 一键同步面板 + 日志实际模型 —— 真浏览器断言（CDP，无头 Edge）
// 自带 mock 上游与网关，跑完自清理。不改真实 ~/.dsh / ~/.workbuddy。
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 8931, MOCK_PORT = 9231, DEBUG_PORT = 9341;
const BASE = 'http://127.0.0.1:' + PORT;
const sleep = (n) => new Promise((r) => setTimeout(r, n));
fs.mkdirSync('.tmp', { recursive: true });

// 沙箱 HOME：同步测试不许碰真配置
const HOME_DIR = fs.realpathSync('.tmp') + '/syncui-home-' + process.pid;
fs.mkdirSync(HOME_DIR + '/.dsh/profiles/desktop', { recursive: true });
fs.mkdirSync(HOME_DIR + '/.workbuddy', { recursive: true });
fs.writeFileSync(HOME_DIR + '/.workbuddy/models.json', JSON.stringify([{ id: 'keep-me', name: '原有条目', vendor: 'X', url: 'https://x/y', apiKey: 'k1' }], null, 2));
fs.writeFileSync(HOME_DIR + '/.dsh/profiles/desktop/cordis.patch.yml', [
  '- id: llm-pi-ai', '  config:', '    providers:', '      daylight:',
  '        displayName: Daylight', '        api: openai-completions',
  '        baseURL: http://127.0.0.1:8001/v1', '        apiKeyEnv: DAYLIGHT_API_KEY',
  '        models:', '          - id: day-a', '            name: Day A',
  '- id: agent-default-model', '  config:', '    provider: daylight', '    model: day-a', '',
].join('\n'));
fs.writeFileSync(HOME_DIR + '/.dsh/.credentials.yaml', 'version: 1\nrefs:\n  DAYLIGHT_API_KEY: dk-123\n');

const cfgPath = '.tmp/syncui.config.json';
fs.writeFileSync(cfgPath, JSON.stringify({
  settings: { auth: { enabled: false }, cache: { enabled: false }, ledger: { enabled: true, path: '.tmp/syncui.db' }, log: { requestBodies: false } },
  aliases: { 'mock-gpt': { provider: 'mockoa', model: 'mock-gpt' } },
  providers: { mockoa: { baseUrl: 'http://127.0.0.1:' + MOCK_PORT + '/openai', protocol: 'openai', apiKey: 'test-key', models: ['free-gpt', 'free-gpt-2'], capabilities: ['text'], priority: 10 } },
}, null, 2));
try { fs.rmSync('.tmp/syncui.db', { force: true }); } catch {}

const env = { ...process.env, USERPROFILE: HOME_DIR, HOME: HOME_DIR, MOCK_PORT: String(MOCK_PORT) };
const mock = spawn(process.execPath, ['scripts/mock-run.mjs'], { cwd: process.cwd(), env, stdio: 'ignore' });
const srv = spawn(process.execPath, ['src/server.mjs'], { cwd: process.cwd(), env: { ...env, OMNIGATE_CONFIG: cfgPath, OMNIGATE_PORT: String(PORT) }, stdio: 'ignore' });

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((b) => fs.existsSync(b));
let browser, ws, exitCode = 0;
const res = [];
const ck = (n, ok, x) => { res.push({ n, ok: !!ok }); console.log((ok ? '  ok   ' : '  FAIL ') + n + (x ? '  ' + x : '')); };

function cdp(u) {
  const w = new WebSocket(u); let q = 0; const p = new Map();
  const ready = new Promise((r, j) => { w.onopen = () => r(); w.onerror = () => j(new Error('ws failed')); });
  w.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.id && p.has(m.id)) { const x = p.get(m.id); p.delete(m.id); m.error ? x.j(new Error(m.error.message)) : x.r(m.result); } };
  return { ready, send(method, params) { const id = ++q; return new Promise((r, j) => { p.set(id, { r, j }); w.send(JSON.stringify({ id, method, params: params || {} })); }); }, close() { try { w.close(); } catch {} } };
}
async function up(u, n = 140) { for (let i = 0; i < n; i++) { try { const r = await fetch(u); if (r.ok) return true; } catch {} await sleep(100); } return false; }

let _id = 0;
async function ev(expr) {
  const r = await ws.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || ''));
  return r.result.value;
}

try {
  if (!BROWSERS) throw new Error('没找到 Edge/Chrome');
  if (!(await up(BASE + '/')) ) throw new Error('网关没起来');
  if (!(await up('http://127.0.0.1:' + MOCK_PORT + '/openai/models'))) throw new Error('mock 没起来');

  // 先制造一条真实请求，供日志页断言
  await fetch(BASE + '/v1/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'mock-gpt', messages: [{ role: 'user', content: 'hi' }], max_tokens: 32 }),
  });

  browser = spawn(BROWSERS, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=' + DEBUG_PORT,
    '--user-data-dir=' + (process.cwd() + '/.tmp/syncui-prof-' + process.pid).replace(/\\/g, '/'),
    'about:blank',
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 120 && !target; i++) {
    try { const j = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json(); target = (j || []).find((t) => t.type === 'page'); } catch {}
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('浏览器 CDP 没就绪');
  ws = cdp(target.webSocketDebuggerUrl); await ws.ready;
  await ws.send('Runtime.enable');
  await ws.send('Page.enable');

  const nav = async (url, waitSel) => {
    await ws.send('Page.navigate', { url });
    for (let i = 0; i < 160; i++) {
      await sleep(150);
      if (waitSel) { const ok = await ev('!!document.querySelector(' + JSON.stringify(waitSel) + ')').catch(() => false); if (ok) return true; }
      else { const st = await ev('document.readyState').catch(() => ''); if (st === 'complete') return true; }
    }
    return false;
  };

  // ============ 一、一键同步面板 ============
  await nav(BASE + '/', '#heroSync');

  ck('概览页出现「一键同步到客户端」按钮', await ev("!!document.querySelector('#heroSync')"));
  ck('同步面板默认收起', await ev("document.querySelector('#syncPanel').hidden === true"));

  await ev("document.querySelector('#heroSync').click()");
  await sleep(900);
  ck('点按钮后同步面板展开', await ev("document.querySelector('#syncPanel').hidden === false"));

  const cards = await ev("Array.from(document.querySelectorAll('#syncGrid [data-sync-apply]')).map(b=>b.getAttribute('data-sync-apply'))");
  ck('面板里列出两个客户端', Array.isArray(cards) && cards.length === 2, JSON.stringify(cards));
  ck('两个客户端分别是 dsh 与 workbuddy',
    Array.isArray(cards) && cards.includes('dsh') && cards.includes('workbuddy'), JSON.stringify(cards));

  const paths = await ev("Array.from(document.querySelectorAll('#syncGrid .si-path')).map(e=>e.textContent)");
  ck('卡片显示真实配置文件路径', Array.isArray(paths) && paths.some((p) => p.indexOf('cordis.patch.yml') >= 0) && paths.some((p) => p.indexOf('models.json') >= 0));

  ck('同步面板显示统一入口地址', await ev("(document.querySelector('#syncFoot')||{}).textContent.indexOf('/v1') >= 0"));

  // 预览
  await ev("document.querySelector('[data-sync-preview=\"workbuddy\"]').click()");
  await sleep(1100);
  const pv = await ev("(document.querySelector('[data-sync-out=\"workbuddy\"]')||{}).textContent||''");
  ck('点预览后输出改动说明', pv.length > 10, JSON.stringify(pv.slice(0, 60)));

  // 真同步 workbuddy
  await ev("document.querySelector('[data-sync-apply=\"workbuddy\"]').click()");
  await sleep(1400);
  const ap = await ev("(document.querySelector('[data-sync-out=\"workbuddy\"]')||{}).textContent||''");
  ck('点一键同步后报告写入与备份', ap.indexOf('已写入') >= 0 && ap.indexOf('备份') >= 0, JSON.stringify(ap.slice(0, 80)));
  const wbFile = JSON.parse(fs.readFileSync(HOME_DIR + '/.workbuddy/models.json', 'utf8'));
  ck('WorkBuddy 配置文件真被写入', Array.isArray(wbFile) && wbFile.some((x) => x.id === 'omnigate-auto') && wbFile.length === 2, JSON.stringify(wbFile.map((x) => x.id)));

  // 真同步 dsh
  await ev("document.querySelector('[data-sync-apply=\"dsh\"]').click()");
  await sleep(1600);
  const apd = await ev("(document.querySelector('[data-sync-out=\"dsh\"]')||{}).textContent||''");
  ck('DSH 同步后提示需要重启', apd.indexOf('重启') >= 0 || apd.indexOf('重新加载') >= 0, JSON.stringify(apd.slice(0, 90)));
  const dshTxt = fs.readFileSync(HOME_DIR + '/.dsh/profiles/desktop/cordis.patch.yml', 'utf8');
  ck('DSH 配置文件真被写入 provider 段', /\n      omnigate:\n/.test(dshTxt));
  ck('DSH 原有顶层条目未被破坏', /\n- id: agent-default-model\n/.test(dshTxt));

  // 面板刷新后状态变已同步
  await sleep(400);
  const badges = await ev("Array.from(document.querySelectorAll('#syncGrid [data-sync-apply]')).map(b=>b.textContent)");
  ck('同步后面板刷新按钮文案', Array.isArray(badges) && badges.includes('重新同步'), JSON.stringify(badges));

  ck('同步后出现回滚按钮', await ev("document.querySelectorAll('#syncGrid [data-sync-rollback]').length >= 1"));

  // 回滚 workbuddy
  await ev("document.querySelector('[data-sync-rollback=\"workbuddy\"]').click()");
  await sleep(1200);
  const rb = JSON.parse(fs.readFileSync(HOME_DIR + '/.workbuddy/models.json', 'utf8'));
  ck('回滚后 WorkBuddy 恢复原样', Array.isArray(rb) && rb.length === 1 && rb[0].id === 'keep-me', JSON.stringify(rb.map((x) => x.id)));

  // 收起
  await ev("document.querySelector('#syncClose').click()");
  await sleep(300);
  ck('点收起后面板隐藏', await ev("document.querySelector('#syncPanel').hidden === true"));

  // ============ 二、日志显示实际模型 ============
  await nav(BASE + '/#logs', '#logsBody');
  await sleep(700);

  const heads = await ev("Array.from(document.querySelectorAll('#page-logs thead th')).map(t=>t.textContent.trim()).slice(0,4)");
  ck('日志表头有「请求模型」与「实际调用」两列',
    Array.isArray(heads) && heads.indexOf('请求模型') >= 0 && heads.indexOf('实际调用') >= 0, JSON.stringify(heads));

  const firstRow = await ev(`(function(){
    var tr = document.querySelector('#logsBody tr[data-log]');
    if (!tr) return null;
    var tds = tr.querySelectorAll('td');
    return { req: tds[1] ? tds[1].textContent.trim() : '', up: tds[2] ? tds[2].textContent.trim() : '', prov: tds[3] ? tds[3].textContent.trim() : '' };
  })()`);
  ck('日志首行渲染出请求模型与实际调用', firstRow && firstRow.req && firstRow.up, JSON.stringify(firstRow));
  const logs = (await (await fetch(BASE + '/admin/api/logs?limit=3')).json()).logs;
  const apiUp = logs[0] && logs[0].upstream_model;
  ck('界面「实际调用」与接口 upstream_model 一致',
    !!apiUp && firstRow && firstRow.up.indexOf(apiUp) >= 0, 'api=' + apiUp + ' ui=' + (firstRow && firstRow.up));

  await ev("(document.querySelector('#logsBody [data-detail]')||{click(){}}).click()");
  await sleep(1600);
  const detail = await ev("(document.querySelector('#logDetail')||{}).textContent||''");
  ck('日志详情里写出「请求 → 实际调用」', detail.indexOf('实际调用') >= 0, JSON.stringify(detail.slice(0, 80)));

  // 深色模式仍可用
  await nav(BASE + '/?theme=dark', '#heroSync');
  ck('深色模式页面正常', await ev("document.documentElement.getAttribute('data-theme') === 'dark'"));

} catch (e) {
  console.log('  FAIL 运行异常 :: ' + e.message);
  exitCode = 1;
} finally {
  try { ws && ws.close(); } catch {}
  try { browser && browser.kill(); } catch {}
  try { mock.kill(); } catch {}
  try { srv.kill(); } catch {}
  await sleep(600);
  try { fs.rmSync(HOME_DIR, { recursive: true, force: true }); } catch {}
  const bad = res.filter((r) => !r.ok).length;
  if (bad) exitCode = 1;
  console.log('\n' + '='.repeat(56));
  console.log(`一键同步 + 日志实际模型 ${res.filter((r) => r.ok).length} / ${res.length}`);
  process.exit(exitCode);
}
