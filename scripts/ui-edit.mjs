// 控制台交互校验：真实浏览器点击「编辑」→ 回填 → 保存 → 校验 Key 未被清空。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.UI_EDIT_PORT ?? 8911);
const MOCK_PORT = Number(process.env.UI_EDIT_MOCK_PORT ?? 9211);
const DEBUG_PORT = Number(process.env.UI_EDIT_DEBUG_PORT ?? 9334);
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = path.join(ROOT, '.tmp');
const BROWSERS = [
  process.env.UI_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean);
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const results = [];
function check(name, ok, extra) {
  results.push({ name, ok: !!ok });
  console.log((ok ? '  ok  ' : '  FAIL') + ' ' + name + (extra ? '  ' + extra : ''));
}
async function waitJson(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
    await sleep(100);
  }
  throw new Error('not ready: ' + url);
}
async function waitUp(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(100);
  }
  return false;
}
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const ready = new Promise((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(new Error('ws error'));
  });
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id); pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  return {
    ready,
    send(method, params) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      });
    },
    close() { try { ws.close(); } catch {} },
  };
}

fs.mkdirSync(TMP, { recursive: true });
const DB = path.join(TMP, 'ui-edit-' + process.pid + '-' + Date.now() + '.db');
const cfgPath = path.join(TMP, 'ui-edit.config.json');
fs.writeFileSync(cfgPath, JSON.stringify({
  settings: { auth: { enabled: false }, cache: { enabled: false }, ledger: { enabled: true, path: DB }, log: { requestBodies: false } },
  aliases: {},
  providers: { editme: { name: '可编辑平台', baseUrl: 'http://127.0.0.1:' + MOCK_PORT + '/openai', protocol: 'openai', apiKey: 'old-key', models: ['mock-gpt'] } },
}, null, 2));

const mock = spawn(process.execPath, ['scripts/mock-run.mjs'], { cwd: ROOT, env: { ...process.env, MOCK_PORT: String(MOCK_PORT) }, stdio: ['ignore', 'ignore', 'inherit'] });
const server = spawn(process.execPath, ['src/server.mjs'], { cwd: ROOT, env: { ...process.env, OMNIGATE_CONFIG: cfgPath, OMNIGATE_PORT: String(PORT), OMNIGATE_LEDGER: DB }, stdio: ['ignore', 'ignore', 'inherit'] });
let browser; let client; let profile;
let exitCode = 0;
try {
  if (!(await waitUp('http://127.0.0.1:' + MOCK_PORT + '/__last'))) throw new Error('mock 未启动');
  if (!(await waitUp(BASE + '/health'))) throw new Error('网关未启动');
  const browserPath = BROWSERS.find((b) => fs.existsSync(b));
  if (!browserPath) {
    console.log('  skip 未找到 Edge/Chrome，跳过交互校验');
  } else {
    profile = path.join(TMP, 'ui-edit-profile-' + process.pid);
    browser = spawn(browserPath, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile,
      BASE + '/#providers',
    ], { stdio: ['ignore', 'ignore', 'ignore'] });
    const targets = await waitJson('http://127.0.0.1:' + DEBUG_PORT + '/json/list');
    const page = targets.filter((t) => t.type === 'page')[0];
    if (!page) throw new Error('没有浏览器页面目标');
    client = cdp(page.webSocketDebuggerUrl);
    await client.ready;
    await client.send('Runtime.enable');
    const evalJs = async (expression) => {
      const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || '页面脚本异常');
      return r.result.value;
    };
    const until = async (fn, timeoutMs = 10000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        try { if (await fn()) return true; } catch {}
        await sleep(150);
      }
      return false;
    };
    const rowReady = await until(() => evalJs('!!document.querySelector(\'[data-pedit="editme"]\')'));
    check('供应商页出现编辑按钮', rowReady);
    await evalJs('(function(){var b=document.querySelector(\'[data-pedit="editme"]\');if(!b)return false;b.click();return true;})()');
    const editReady = await until(() => evalJs('document.getElementById("pfSave").textContent === "保存修改"'));
    check('点击编辑进入编辑态', editReady);
    const snap = await evalJs('(function(){return {id:pfId.value,ro:pfId.readOnly,url:pfUrl.value,proto:pfProto.value,models:pfModels.value,key:pfKey.value,ph:pfKey.placeholder,btn:pfSave.textContent,cancel:pfCancel.hidden,open:pfBox.open};})()');
    check('表单回填原平台地址与模型', snap && snap.id === 'editme' && snap.url.includes(':' + MOCK_PORT) && snap.models === 'mock-gpt', JSON.stringify(snap));
    check('编辑态不允许改 ID，Key 留空且提示保留', snap && snap.ro === true && snap.key === '' && /保留原 Key/.test(snap.ph) && snap.cancel === false && snap.open === true);
    await evalJs('(function(){pfModels.value="mock-gpt,mock-gpt-2";pfTest.checked=false;pfSave.click();return true;})()');
    const saved = await until(() => evalJs('document.getElementById("pfSave").textContent === "保存" && document.getElementById("pfId").value === ""'), 12000);
    check('保存后表单退出编辑态', saved);
    const pj = await (await fetch(BASE + '/admin/api/providers')).json();
    const p = (pj.providers || []).find((x) => x.id === 'editme') || {};
    check('保存后模型已更新', Array.isArray(p.models) && p.models.includes('mock-gpt-2'), JSON.stringify(p.models));
    const disk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    check('留空 Key 保存后原 Key 未被清空', disk.providers.editme.apiKey === 'old-key', String(disk.providers.editme.apiKey));
    check('更新响应与列表都不泄露明文 Key', !JSON.stringify(pj).includes('old-key'));
    client.close();
  }
} catch (e) {
  console.error('UI EDIT FATAL', e);
  exitCode = 2;
} finally {
  if (browser) browser.kill();
  server.kill(); mock.kill();
  await sleep(400);
  for (const f of [DB, DB + '-wal', DB + '-shm', cfgPath]) { try { fs.rmSync(f, { force: true }); } catch {} }
  if (profile) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }
}
const failed = results.filter((r) => !r.ok);
console.log('');
console.log('='.repeat(60));
console.log('控制台编辑交互 ' + (results.length - failed.length) + ' / ' + results.length);
if (failed.length) { console.log('失败：' + failed.map((f) => f.name).join('; ')); exitCode = 1; }
process.exit(exitCode);