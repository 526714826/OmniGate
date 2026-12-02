// 桌面式启动器（无需 Electron）：拉起网关 → 等健康检查 → 用 Edge/Chrome 的 --app 模式开一个无地址栏窗口
// 用法：node scripts/launch.mjs [--port 8787] [--host 127.0.0.1] [--no-open]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
function opt(name, def) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const port = Number(opt('port', process.env.OMNIGATE_PORT || 8787));
const host = opt('host', process.env.OMNIGATE_HOST || '127.0.0.1');
const noOpen = args.includes('--no-open');
let url = 'http://127.0.0.1:' + port + '/';

function findBrowser() {
  const candidates = [
    process.env.OMNIGATE_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch {} }
  return null;
}

function haveKey() {
  for (const f of ['config/providers.json', 'config/settings.json']) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(p, 'utf8'));
      const providers = json.providers ?? {};
      for (const v of Object.values(providers)) {
        if (v && (v.apiKey || v.apiKeyEnv)) return true;
      }
    } catch {}
  }
  return false;
}

if (!haveKey()) {
  console.log('');
  console.log('  还没有配置任何上游供应商的 API Key。');
  console.log('  先运行：npm run setup   （向导会打开注册页并自动写入配置）');
  console.log('  只想先看看界面：npm run launch -- --no-open 之后用 http://127.0.0.1:' + port + '/ 打开');
  console.log('');
}

const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, OMNIGATE_PORT: String(port), OMNIGATE_HOST: host },
  stdio: ['ignore', 'inherit', 'inherit'],
});

async function waitHealthy(ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    // 服务端遇到 EADDRINUSE 会自动 +1 回退，这里扫描同一区间找到真实端口
    for (let p = port; p < port + 10; p++) {
      try {
        const r = await fetch('http://127.0.0.1:' + p + '/health', { signal: AbortSignal.timeout(700) });
        if (!r.ok) continue;
        const j = await r.json();
        if (j && j.ok === true && typeof j.providers === 'number') return { health: j, port: p };
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

const ready = await waitHealthy();
if (!ready) {
  console.error('网关启动失败或健康检查超时（端口 ' + port + '~' + (port + 9) + ' 均无响应）。');
  child.kill();
  process.exit(1);
}
const health = ready.health;
if (ready.port !== port) console.log('端口 ' + port + ' 被占用，已自动改用 ' + ready.port + '。');
url = 'http://127.0.0.1:' + ready.port + '/';
console.log('网关已就绪：' + url + '  供应商 ' + health.providers + ' 个');

if (!noOpen) {
  const browser = findBrowser();
  if (browser) {
    const win = spawn(browser, ['--app=' + url, '--window-size=1180,820'], { stdio: 'ignore', detached: true });
    win.unref();
    console.log('已用应用窗口打开控制台（关闭此窗口不会停止网关，Ctrl+C 才停）。');
  } else {
    console.log('没找到 Edge/Chrome，请手动打开：' + url);
  }
} else {
  console.log('已跳过自动打开浏览器。');
}

function shutdown(code = 0) {
  try { child.kill(); } catch {}
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
child.on('exit', (code) => { console.log('网关进程退出（code=' + code + '）'); process.exit(code ?? 0); });
