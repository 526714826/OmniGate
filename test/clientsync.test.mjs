// clientsync 端到端测试：在临时 HOME 下验证四种行为
//   1) workbuddy 追加条目且幂等、保留原有条目
//   2) dsh 在 providers 映射里插入，不破坏后续 `- id:` 顶层条目
//   3) preview 不落盘
//   4) revert 能完整还原
// 不动真实 ~/.dsh 与 ~/.workbuddy —— 全部通过 HOME/APPDATA 重定向到临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = path.join(os.tmpdir(), 'clientsync-test-' + process.pid);
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(path.join(TMP, '.dsh', 'profiles', 'desktop'), { recursive: true });
fs.mkdirSync(path.join(TMP, '.workbuddy'), { recursive: true });

// os.homedir() 走 USERPROFILE(HOME) —— 必须在 import clientsync 之前设好
process.env.USERPROFILE = TMP;
process.env.HOME = TMP;

const WB = path.join(TMP, '.workbuddy', 'models.json');
const DSH = path.join(TMP, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const CRED = path.join(TMP, '.dsh', '.credentials.yaml');

const BASE_WB = [{ id: 'keep-me', name: '原有条目', vendor: 'X', url: 'https://x/y', apiKey: 'k1' }];
const BASE_DSH = [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      daylight:',
  '        displayName: Daylight',
  '        api: openai-completions',
  '        baseURL: http://127.0.0.1:8001/v1',
  '        apiKeyEnv: DAYLIGHT_API_KEY',
  '        models:',
  '          - id: day-a',
  '            name: Day A',
  '- id: agent-default-model',
  '  config:',
  '    provider: daylight',
  '    model: day-a',
  '',
].join('\n');

fs.writeFileSync(WB, JSON.stringify(BASE_WB, null, 2), 'utf8');
fs.writeFileSync(DSH, BASE_DSH, 'utf8');
fs.writeFileSync(CRED, 'version: 1\nrefs:\n  DAYLIGHT_API_KEY: dk-123\n', 'utf8');

const cs = await import('../src/clientsync.mjs');

const MODELS = [
  { id: 'auto', name: '自动（我的偏好）', contextWindow: 32768, maxTokens: 8192 },
  { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek V4.1 Flash', contextWindow: 131072, maxTokens: 8192 },
];
const BASEUI = 'http://127.0.0.1:8787/v1';
const KEY = 'og-testkey123';

let passed = 0, failed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + ' :: ' + e.message); }
}

// --- 1) listClients 能读到现状
t('listClients 认出现在两个客户端', () => {
  const list = cs.listClients();
  assert.equal(list.length, 2);
  const wb = list.find((c) => c.id === 'workbuddy');
  const dsh = list.find((c) => c.id === 'dsh');
  assert.equal(wb.exists, true);
  assert.equal(wb.entries, 1);
  assert.equal(wb.synced, false);
  assert.equal(dsh.exists, true);
  assert.equal(dsh.synced, false);
});

// --- 2) buildModels 跳过策略档位
t('buildModels 只留 auto 与真实模型，跳过 auto/* 档位', () => {
  const fake = [
    { id: 'auto', meta: { label: '自动' } },
    { id: 'auto/fast', meta: {} },
    { id: 'auto/cheap', meta: {} },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', meta: {} },
  ];
  const got = cs.buildModels(fake, 8).map((m) => m.id);
  assert.deepEqual(got, ['auto', 'deepseek-ai/DeepSeek-V4.1-Flash']);
});

// --- 3) preview 不落盘
t('preview 只出计划，不写文件', () => {
  const out = cs.preview({ client: 'dsh', key: KEY, base: BASEUI, models: MODELS });
  assert.ok(Array.isArray(out.lines) && out.lines.length >= 3, '要给出逐行说明');
  assert.equal(fs.readFileSync(DSH, 'utf8'), BASE_DSH, 'DSH 文件必须没变');
  assert.equal(fs.existsSync(DSH + '.omnigate-backup'), false, 'preview 不该留下备份');
});

// --- 4) workbuddy apply 幂等 + 保留原条目
t('workbuddy 同步：追加 omnigate 条目且不动原有条目', () => {
  const out = cs.apply({ client: 'workbuddy', key: KEY, base: BASEUI, models: MODELS });
  assert.ok(out.backup, '应留备份');
  const j = JSON.parse(fs.readFileSync(WB, 'utf8'));
  assert.equal(j.length, 2, '原有 1 条 + 新增 1 条');
  assert.equal(j[0].id, 'keep-me', '原有条目必须排在前面且内容不变');
  assert.deepEqual(j[0], BASE_WB[0]);
  const entry = j.find((x) => x.id === 'omnigate-auto');
  assert.ok(entry, '应有 omnigate-auto 条目');
  assert.equal(entry.url, BASEUI + '/chat/completions');
  assert.equal(entry.apiKey, KEY);
});

t('workbuddy 二次同步幂等：条目数不变', () => {
  cs.apply({ client: 'workbuddy', key: KEY, base: BASEUI, models: MODELS });
  const j = JSON.parse(fs.readFileSync(WB, 'utf8'));
  assert.equal(j.length, 2, '重复同步不许造重复条目');
});

// --- 5) dsh apply 后结构完整
t('dsh 同步：provider 段插在 providers 映射内，顶层条目不被吞', () => {
  const out = cs.apply({ client: 'dsh', key: KEY, base: BASEUI, models: MODELS });
  assert.equal(out.check && out.check.ok, true, '自检应通过：' + JSON.stringify(out.check));
  const txt = fs.readFileSync(DSH, 'utf8');
  assert.match(txt, /\n      omnigate:\n/, '应有 6 空格缩进的 omnigate: 段');
  assert.match(txt, /OMNIGATE_API_KEY/, '应引用 OMNIGATE_API_KEY');
  // 关键：顶层 `- id: agent-default-model` 必须仍是 0 缩进的独立条目
  assert.match(txt, /\n- id: agent-default-model\n/, '后续顶层条目必须保留原位');
  // daylight 的模型仍在它自己的 provider 下
  assert.match(txt, /day-a/);
});

t('dsh 二次同步幂等：provider 数量仍是 2（daylight + omnigate）', () => {
  const out = cs.apply({ client: 'dsh', key: KEY, base: BASEUI, models: MODELS });
  assert.equal(out.check.ok, true);
  assert.equal(out.check.why, '2 个 provider');
  const txt = fs.readFileSync(DSH, 'utf8');
  const n = (txt.match(/\n      omnigate:/g) || []).length;
  assert.equal(n, 1, '不许出现两个 omnigate 段，实际 ' + n);
});

t('dsh Key 被写进 .credentials.yaml 的 refs', () => {
  const txt = fs.readFileSync(CRED, 'utf8');
  assert.match(txt, /OMNIGATE_API_KEY:\s*\S+/, '应有 OMNIGATE_API_KEY 的 ref');
  assert.match(txt, /DAYLIGHT_API_KEY/, '原有 ref 必须保留');
});

// --- 6) revert 还原
t('revert 能把 dsh 还原到同步前', () => {
  const out = cs.revert('dsh');
  assert.equal(out.reverted, true);
  assert.equal(fs.readFileSync(DSH, 'utf8'), BASE_DSH, '必须字节级还原');
  assert.equal(fs.existsSync(DSH + '.omnigate-backup'), false, '回滚后备份应被消费掉');
});

t('revert 能把 workbuddy 还原到同步前', () => {
  cs.revert('workbuddy');
  const j = JSON.parse(fs.readFileSync(WB, 'utf8'));
  assert.deepEqual(j, BASE_WB, '必须还原成原始条目');
});

// --- 7) 异常路径
t('未知客户端给出可用列表而不是崩', () => {
  assert.throws(() => cs.preview({ client: 'nope', key: KEY, base: BASEUI, models: MODELS }), /未知客户端/);
});

t('没有备份时 revert 明确报错', () => {
  assert.throws(() => cs.revert('workbuddy'), /没有找到备份/);
});

fs.rmSync(TMP, { recursive: true, force: true });
console.log('\n' + '='.repeat(56));
console.log(`一键同步客户端 ${passed} / ${passed + failed}`);
process.exit(failed ? 1 : 0);
