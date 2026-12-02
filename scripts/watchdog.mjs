// OmniGate watchdog：守护 8787，进程退出或连续健康检查失败时自动拉起。
// 用法：node scripts/watchdog.mjs   （后台：node scripts/start-watchdog.cjs）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = path.join(ROOT, 'logs');
const PID_FILE = path.join(LOG_DIR, 'watchdog.pid');
const CHILD_LOG = path.join(LOG_DIR, 'server.log');
const HOST = process.env.OMNIGATE_HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || process.env.OMNIGATE_PORT || 8787);
const BASE = 'http://' + HOST + ':' + PORT;
const CHECK_MS = Math.max(5_000, Number(process.env.WATCHDOG_CHECK_MS) || 10_000);
const FAIL_LIMIT = 3;
const START_GRACE_MS = 20_000;

fs.mkdirSync(LOG_DIR, { recursive: true });

function log(message) {
  console.log('[' + new Date().toISOString() + '] ' + message);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// 单实例：同一个 logs/watchdog.pid 只允许一个守护进程。
try {
  const existing = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  if (existing && existing !== process.pid && alive(existing)) {
    log('watchdog 已在运行 (pid ' + existing + ')，本次退出');
    process.exit(0);
  }
} catch {}
fs.writeFileSync(PID_FILE, String(process.pid));

let child = null;
let childStartedAt = 0;
let childLog = null;
let stopping = false;
let suppressAutoRestart = false;
let restartTimer = null;
let failures = 0;
let backoffMs = 1_500;
let checking = false;

async function healthy() {
  try {
    const res = await fetch(BASE + '/healthz', { signal: AbortSignal.timeout(2_500) });
    return res.ok;
  } catch {
    return false;
  }
}

function openChildLog() {
  try { return fs.createWriteStream(CHILD_LOG, { flags: 'a' }); } catch { return null; }
}

function startChild() {
  if (stopping || child) return;
  childLog = openChildLog();
  const logFd = childLog;
  log('启动服务: node src/server.mjs (PORT=' + PORT + ')');
  const proc = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child = proc;
  childStartedAt = Date.now();
  if (logFd) {
    proc.stdout.pipe(logFd, { end: false });
    proc.stderr.pipe(logFd, { end: false });
  }
  proc.on('error', (e) => log('子进程错误: ' + (e?.stack || e)));
  proc.on('exit', (code, signal) => {
    if (child === proc) child = null;
    if (logFd) { try { logFd.end(); } catch {} }
    childLog = null;
    log('服务退出 code=' + code + ' signal=' + signal);
    if (!stopping && !suppressAutoRestart) scheduleRestart('child-exit');
  });
  failures = 0;
}

function scheduleRestart(reason) {
  if (stopping || restartTimer) return;
  const delay = Math.min(backoffMs, 30_000);
  backoffMs = Math.min(backoffMs * 2, 30_000);
  log('将在 ' + delay + 'ms 后重启（' + reason + '）');
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (!stopping) startChild();
  }, delay);
}

async function stopChild(reason) {
  const proc = child;
  if (!proc) return;
  suppressAutoRestart = true;
  log('停止服务（' + reason + '）');
  await new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    proc.once('exit', finish);
    try { proc.kill('SIGTERM'); } catch { finish(); }
    setTimeout(() => {
      if (done) return;
      try { proc.kill('SIGKILL'); } catch {}
      finish();
    }, 8_000);
  });
  suppressAutoRestart = false;
}

async function monitor() {
  if (checking || stopping) return;
  checking = true;
  try {
    const ok = await healthy();
    if (ok) {
      failures = 0;
      backoffMs = 1_500;
      return;
    }
    if (!child) {
      failures = 0;
      log('未检测到服务，立即拉起');
      startChild();
      return;
    }
    if (Date.now() - childStartedAt < START_GRACE_MS) return;
    failures += 1;
    log('健康检查失败 ' + failures + '/' + FAIL_LIMIT);
    if (failures >= FAIL_LIMIT) {
      failures = 0;
      await stopChild('连续 ' + FAIL_LIMIT + ' 次健康检查失败');
      startChild();
    }
  } catch (e) {
    log('健康检查异常: ' + (e?.message || e));
  } finally {
    checking = false;
  }
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log('收到 ' + signal + '，准备退出');
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  await stopChild('watchdog 退出');
  try { if (Number(fs.readFileSync(PID_FILE, 'utf8').trim()) === process.pid) fs.unlinkSync(PID_FILE); } catch {}
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('exit', () => { try { if (Number(fs.readFileSync(PID_FILE, 'utf8').trim()) === process.pid) fs.unlinkSync(PID_FILE); } catch {} });

log('watchdog 启动 pid=' + process.pid + ' -> ' + BASE + ' 检查间隔 ' + CHECK_MS + 'ms');
if (await healthy()) {
  log('检测到已运行的健康实例，接管监控（不重复启动）');
} else {
  startChild();
}
setInterval(monitor, CHECK_MS);
