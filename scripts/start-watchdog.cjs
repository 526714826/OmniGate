// 以 detached + 单实例方式启动 watchdog（Windows 下关闭终端也能继续守护）。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'logs');
const PID_FILE = path.join(LOG_DIR, 'watchdog.pid');
const LOG_FILE = path.join(LOG_DIR, 'watchdog.log');
fs.mkdirSync(LOG_DIR, { recursive: true });

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
try {
  const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  if (pid && alive(pid)) {
    console.log('watchdog 已在运行: pid ' + pid);
    process.exit(0);
  }
} catch {}

const fd = fs.openSync(LOG_FILE, 'a');
const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'watchdog.mjs')], {
  cwd: ROOT,
  detached: true,
  stdio: ['ignore', fd, fd],
  windowsHide: true,
});
fs.writeFileSync(PID_FILE, String(child.pid));
child.unref();
console.log('watchdog 已启动: pid ' + child.pid + '，日志 logs/watchdog.log');
