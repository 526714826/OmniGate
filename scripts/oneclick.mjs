#!/usr/bin/env node
// OmniGate 一键接入：确保网关在跑 → 确保有一把统一的访问 Key → 把这条 Key 写进客户端配置。
// 设计原则：
//   1. 幂等：重复跑不会造第二个 Key、不会给客户端加重复条目；
//   2. 可回滚：改客户端配置前先备份，--revert 一键撤销；
//   3. 只碰必须碰的：客户端配置里其它模型条目原样保留（逐条按 id 匹配）；
//   4. 不打印完整 Key 到日志（只在最后给用户看一次，并写进目录仅自己可读的 data/client-keys.json）。
//
// 用法：
//   node scripts/oneclick.mjs                    # 接入 workbuddy（默认）
//   node scripts/oneclick.mjs --client workbuddy --dry-run   # 只看会改什么，不落盘
//   node scripts/oneclick.mjs --revert           # 撤销上一次接入（还原备份）
//   node scripts/oneclick.mjs --no-start         # 网关没在跑时不要自动拉起
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { loadConfig, ROOT } from '../src/config.mjs';
import { Ledger } from '../src/ledger.mjs';
import { Auth } from '../src/auth.mjs';

const args = process.argv.slice(2);
function opt(name, def = null) {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : 'true';
}
const has = (n) => args.includes('--' + n);

const client = opt('client', 'workbuddy');
const dryRun = has('dry-run');
const doRevert = has('revert');
const noStart = has('no-start');

const { settings } = loadConfig();
const port = Number(process.env.OMNIGATE_PORT || settings.port || 8787);
const base = 'http://127.0.0.1:' + port + '/v1';

// ---------------------------------------------------------------- 客户端定义
const CLIENTS = {
  workbuddy: {
    name: 'WorkBuddy',
    // WorkBuddy 逐模型登记：{id,name,vendor,url,apiKey,supportsToolCall,...}
    configPath: path.join(os.homedir(), '.workbuddy', 'models.json'),
    shape: 'array',
    entryId: 'omnigate-auto',
    buildEntry: ({ key, ctx }) => ({
      id: 'omnigate-auto',
      name: 'OmniGate 自动（免费池优先）',
      vendor: 'OmniGate',
      url: base + '/chat/completions',
      apiKey: key,
      supportsToolCall: true,
      supportsImages: true,
      supportsReasoning: true,
      maxInputTokens: ctx.contextLength || 32768,
      maxOutputTokens: 8192,
    }),
  },
};

const spec = CLIENTS[client];
if (!spec) {
  console.error('未知客户端: ' + client + '（可用: ' + Object.keys(CLIENTS).join(', ') + '）');
  process.exit(2);
}

function log(...a) { console.log(...a); }
function fail(msg, code = 1) { console.error('✗ ' + msg); process.exit(code); }

// ---------------------------------------------------------------- 1. 网关是否在跑
async function probe(url, ms = 2500) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal });
    return r.status;
  } catch { return 0; } finally { clearTimeout(t); }
}

async function ensureGateway() {
  const status = await probe('http://127.0.0.1:' + port + '/');
  if (status === 200) { log('· 网关已在运行：http://127.0.0.1:' + port + '/'); return true; }
  if (noStart) fail('网关没在跑（--no-start 指定不自动拉起）');
  log('· 网关没在运行，正在拉起…');
  const logDir = path.join(ROOT, 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const out = fs.openSync(path.join(logDir, 'server.out.log'), 'a');
  const err = fs.openSync(path.join(logDir, 'server.err.log'), 'a');
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT, detached: true, stdio: ['ignore', out, err],
    env: { ...process.env, OMNIGATE_PORT: String(port) },
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await probe('http://127.0.0.1:' + port + '/') === 200) {
      log('· 网关已就绪（pid ' + child.pid + '）');
      return true;
    }
  }
  fail('拉起后 20 秒仍未就绪，看 logs/server.err.log');
}

// ---------------------------------------------------------------- 2. 统一的访问 Key
const keyFile = path.join(ROOT, 'data', 'client-keys.json');
function readKeyStore() {
  try { return JSON.parse(fs.readFileSync(keyFile, 'utf8')); } catch { return {}; }
}
function writeKeyStore(obj) {
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, JSON.stringify(obj, null, 2), { mode: 0o600 });
}

function ensureKey() {
  const store = readKeyStore();
  if (store[client]?.key) {
    log('· 复用已有访问 Key（' + store[client].id + '）');
    return store[client];
  }
  if (dryRun) {
    log('· 还没有访问 Key；正式跑时会签发一把');
    return { id: 'key_DRYRUN', key: 'og-DRYRUN-PLACEHOLDER' };
  }
  const ledgerPath = path.resolve(ROOT, settings.ledger?.path || 'data/omnigate.db');
  const ledger = new Ledger(ledgerPath);
  const auth = new Auth({ enabled: true, ledger });
  const created = auth.createKey({ name: 'omnigate-' + client, budgetUsd: null, rpm: null, allowedModels: null });
  ledger.close();
  store[client] = { id: created.id, key: created.key, name: created.name, created: Date.now() };
  if (!dryRun) writeKeyStore(store);
  log('· 新签发访问 Key（' + created.id + '）');
  return store[client];
}

// ---------------------------------------------------------------- 3. 写客户端配置
function backupOf(p) { return p + '.omnigate-backup'; }

function patchClient({ key, entry }) {
  const p = spec.configPath;
  if (!fs.existsSync(p)) {
    log('· 客户端配置不存在，将新建：' + p);
    return { created: true, next: [entry] };
  }
  const raw = fs.readFileSync(p, 'utf8');
  let json;
  try { json = JSON.parse(raw); } catch (e) { fail('客户端配置不是合法 JSON，未做任何改动：' + p); }
  if (!Array.isArray(json)) fail('客户端配置不是数组结构，脚本不敢猜，未做任何改动：' + p);
  const idx = json.findIndex((x) => x && x.id === spec.entryId);
  const next = json.slice();
  if (idx >= 0) next[idx] = { ...next[idx], ...entry };
  else next.push(entry);
  return { created: false, replaced: idx >= 0, next, backupFrom: raw };
}

function writeClient(patch) {
  const p = spec.configPath;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (patch.backupFrom != null) {
    fs.writeFileSync(backupOf(p), patch.backupFrom, 'utf8');
    log('· 已备份原配置 → ' + backupOf(p));
  }
  fs.writeFileSync(p, JSON.stringify(patch.next, null, 2) + '\n', 'utf8');
  log('· 已写入 ' + p + '（条目 ' + spec.entryId + '）');
}

function revert() {
  const p = spec.configPath;
  const b = backupOf(p);
  if (!fs.existsSync(b)) fail('没有找到备份，无法回滚：' + b);
  fs.copyFileSync(b, p);
  fs.unlinkSync(b);
  log('· 已从备份还原：' + p);
}

// ---------------------------------------------------------------- 主流程
(async () => {
  log('OmniGate 一键接入 · 客户端 ' + spec.name);
  log('  客户端配置：' + spec.configPath);
  log('  网关地址  ：' + base);
  if (dryRun) log('  （--dry-run：只报告，不写任何文件）');

  if (doRevert) { revert(); return; }

  await ensureGateway();
  const k = ensureKey();

  // 读一下网关的上下文长度，让客户端条目贴合实际
  let ctx = {};
  try {
    const r = await fetch(base + '/models', { headers: { Authorization: 'Bearer ' + k.key } });
    const j = await r.json();
    const m = (j.data || []).find((x) => x.id === 'auto') || (j.data || [])[0] || {};
    ctx.contextLength = m.meta?.context_length;
  } catch {}

  const entry = spec.buildEntry({ key: k.key, ctx });
  const patch = patchClient({ key: k.key, entry });
  if (dryRun) {
    log('');
    log('将写入的条目：');
    log(JSON.stringify(entry, null, 2).replace(k.key, k.key.slice(0, 6) + '…(已省略)'));
    log('');
    log('（dry-run 结束，未改动客户端任何文件）');
    return;
  }
  writeClient(patch);

  // 端到端验证：用刚写进去的 Key 走一次模型列表 + 一次最小对话
  const h = { Authorization: 'Bearer ' + k.key };
  let okModels = 0, okChat = 0, chatNote = '';
  try { okModels = (await fetch(base + '/models', { headers: h })).status; } catch {}
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST', headers: { ...h, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: '回答一个字：好' }], max_tokens: 96 }),
    });
    okChat = r.status;
    const j = await r.json().catch(() => ({}));
    const msg = j.choices?.[0]?.message || {};
    chatNote = (msg.content || msg.reasoning_content || j.error?.message || '').slice(0, 40);
  } catch (e) { chatNote = String(e.message).slice(0, 60); }

  log('');
  log('接入完成。' + spec.name + ' 里现在多了一个模型「OmniGate 自动（免费池优先）」。');
  log('  验证 /models        : ' + okModels);
  log('  验证 /chat/completions: ' + okChat + (chatNote ? '  「' + chatNote + '」' : ''));
  log('  访问 Key（只在这里显示一次，也保存在 data/client-keys.json）:');
  log('    ' + k.key);
  log('');
  log('回滚：node scripts/oneclick.mjs --revert');
  process.exitCode = okChat === 200 ? 0 : 3;
})();
