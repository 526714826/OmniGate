// 一键构建 Windows 安装包：app 负载 + 内置 node.exe + C# 安装器/启动器/卸载器（无需第三方工具）
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUILD = path.join(ROOT, 'packaging', 'build');
const STAGE = path.join(BUILD, 'stage');
const DIST = path.join(ROOT, 'dist');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const CSC = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe';
const NODE = process.execPath;

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
function mk(p) { fs.mkdirSync(p, { recursive: true }); }
function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...(opts || {}) });
  if (r.status !== 0) throw new Error('FAILED: ' + cmd + ' ' + args.join(' ') + ' (exit ' + r.status + ')');
}
function copyDir(src, dst, filter) {
  mk(dst);
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (filter && !filter(s, e)) continue;
    if (e.isDirectory()) copyDir(s, d, filter);
    else fs.copyFileSync(s, d);
  }
}
function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}
function sizeOf(file) { return (fs.statSync(file).size / 1048576).toFixed(1) + ' MB'; }

// 关键：工作区可能带 Low 完整性标签，编译出的 exe 会继承它；
// Low 进程无法写入 Medium 目录（AppData/Programs/桌面），安装会报 UnauthorizedAccessException。
// 发布前把安装器/启动器/卸载器显式提升到 Medium，并断言不是 Low。
function setMediumIntegrity(file) {
  const set = spawnSync('icacls', [file, '/setintegritylevel', 'Medium'], { encoding: 'utf8' });
  if (set.status !== 0) throw new Error('无法提升完整性标签：' + file + '\n' + (set.stdout || '') + (set.stderr || ''));
  const check = spawnSync('icacls', [file], { encoding: 'utf8' });
  if (/Low Mandatory Level/i.test(check.stdout || '')) throw new Error('完整性标签仍为 Low：' + file);
  console.log('    integrity=Medium  ' + path.basename(file));
}

console.log('==> 0/6 清理');
rmrf(BUILD); rmrf(DIST);
mk(STAGE); mk(DIST); mk(BUILD);

console.log('==> 1/6 复制应用负载');
// 只发源码，不带任何调试残留：.bak_* 备份、.tmp、测试脚手架一律不进包。
const SKIP = /\.bak|~$|\.orig$|\.rej$|\.tmp$|\.log$|^\.DS_Store$|^thumbs\.db$/i;
function shipped(s, e) {
  if (e.isDirectory()) return !SKIP.test(e.name);
  return !SKIP.test(e.name);
}
const appStage = path.join(STAGE, 'app');
copyDir(path.join(ROOT, 'src'), path.join(appStage, 'src'), shipped);
copyDir(path.join(ROOT, 'ui'), path.join(appStage, 'ui'), shipped);
mk(path.join(appStage, 'config'));
for (const f of ['catalog.json', 'guide.json', 'providers.template.json']) {
  fs.copyFileSync(path.join(ROOT, 'config', f), path.join(appStage, 'config', f));
}
fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(appStage, 'package.json'));
if (fs.existsSync(path.join(ROOT, 'README.md'))) fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(appStage, 'README.md'));

// 安全检查（发布前硬闸门）：
//   1. 不能带 providers.json / settings.json / data / logs / .secret 等用户私有落盘；
//   2. 任何文本文件里都不能出现访问 Key（og-…）或上游 Key（sk-…）形态的真字符串；
//   3. 不能出现发布者本机路径（当前用户的用户名，动态取，换机器也成立）；
//   4. 不能带 .bak_* / .tmp 调试残留。
const SECRET_RE = /(?:og|sk)-[A-Za-z0-9_-]{20,}/;
const LOCAL_USER = (process.env.USERNAME || process.env.USER || '').trim();
const HOME_RE = LOCAL_USER
  ? new RegExp('Users[\\\\/]' + LOCAL_USER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')
  : null;
const PRIVATE = /^(providers.json|settings.json|client-keys.json|\.secret|auth.json)$/;
const BAK = /\.bak_|\.[0-9]{8,}|~$/;
const TEXT = /\.(md|txt|json|mjs|js|html|css|cmd|ps1)$/i;
const fail = [];
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (['data', 'logs', '_research', '_diag', '.tmp', '.git', 'node_modules'].includes(e.name)) { fail.push('不该打包的目录: ' + r); continue; }
      walk(abs, r); continue;
    }
    if (PRIVATE.test(e.name)) { fail.push('私有配置文件: ' + r); continue; }
    if (BAK.test(e.name)) { fail.push('调试备份残留: ' + r); continue; }
    if (TEXT.test(e.name)) {
      try {
        const t = fs.readFileSync(abs, 'utf8');
        const mm = t.match(SECRET_RE);
        if (mm) fail.push('疑似真实 Key: ' + r + ' → ' + mm[0].slice(0, 10) + '…');
        if (HOME_RE && HOME_RE.test(t)) fail.push('含发布者本机路径: ' + r);
      } catch {}
    }
  }
})(appStage, '');
if (fail.length) throw new Error('发布闸门未通过：\n  ' + fail.join('\n  '));
console.log('    发布闸门 OK（无私有配置 / 无真实 Key / 无本机路径 / 无调试残留）');

console.log('==> 2/6 放入 Node 运行时');
mk(path.join(appStage, 'runtime'));
fs.copyFileSync(NODE, path.join(appStage, 'runtime', 'node.exe'));
console.log('    node.exe -> ' + sizeOf(path.join(appStage, 'runtime', 'node.exe')));

console.log('==> 3/6 生成图标');
const iconPath = path.join(BUILD, 'icon.ico');
run(CSC, ['/nologo', '/target:exe', '/out:' + path.join(BUILD, 'makeicon.exe'), '/reference:System.Drawing.dll', path.join(ROOT, 'packaging', 'cs', 'MakeIcon.cs')]);
run(path.join(BUILD, 'makeicon.exe'), [iconPath]);

console.log('==> 4/6 编译启动器与卸载器');
const cs = path.join(ROOT, 'packaging', 'cs');
const wf = ['/nologo', '/target:winexe', '/win32icon:' + iconPath, '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll'];
const commonSrcs = [path.join(cs, 'Common.cs'), path.join(cs, 'TraceLog.cs')];
run(CSC, [...wf, '/out:' + path.join(STAGE, 'OmniGate.exe'), ...commonSrcs, path.join(cs, 'Launcher.cs')]);
run(CSC, [...wf, '/out:' + path.join(STAGE, 'uninstall.exe'), ...commonSrcs, path.join(cs, 'Uninstaller.cs')]);
setMediumIntegrity(path.join(STAGE, 'OmniGate.exe'));
setMediumIntegrity(path.join(STAGE, 'uninstall.exe'));

console.log('==> 5/6 打包内嵌负载（zip）');
const payload = path.join(BUILD, 'payload.zip');
run('powershell.exe', ['-NoProfile', '-Command',
  'Compress-Archive -Path "' + path.join(STAGE, '*') + '" -DestinationPath "' + payload + '" -CompressionLevel Optimal -Force']);
console.log('    payload.zip ' + sizeOf(payload));

console.log('==> 6/6 编译安装包');
const setup = path.join(DIST, 'OmniGate-Setup-' + VERSION + '.exe');
run(CSC, ['/nologo', '/target:winexe', '/win32icon:' + iconPath,
  '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
  '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
  '/resource:' + payload + ',payload.zip',
  '/out:' + setup, ...commonSrcs, path.join(cs, 'Installer.cs')]);
setMediumIntegrity(setup);

// 便携版（解压即用，不写注册表）
const portable = path.join(DIST, 'OmniGate-' + VERSION + '-portable.zip');
const cmd = [
  '@echo off',
  'cd /d "%~dp0"',
  'start "" "%~dp0OmniGate.exe"',
].join('\r\n');
fs.writeFileSync(path.join(STAGE, 'start.cmd'), cmd, 'ascii');
run('powershell.exe', ['-NoProfile', '-Command',
  'Compress-Archive -Path "' + path.join(STAGE, '*') + '" -DestinationPath "' + portable + '" -CompressionLevel Optimal -Force']);

console.log('');
console.log('==> 产物');
for (const f of [setup, portable]) {
  console.log('    ' + path.basename(f) + '  ' + sizeOf(f) + '  sha256=' + sha256(f).slice(0, 16) + '…');
}
fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'),
  [setup, portable].map((f) => sha256(f) + '  ' + path.basename(f)).join('\n') + '\n');
console.log('    dist/SHA256SUMS.txt');