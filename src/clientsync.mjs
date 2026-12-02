// 一键同步：把本网关作为一个“模型提供方”写进客户端框架，让框架里直接能选中 OmniGate 的模型。
//
// 设计原则（与 oneclick.mjs 同源）：
//   1. 幂等：重复同步不会造重复条目，只会就地更新；
//   2. 可回滚：写前一律备份到同目录 .omnigate-backup，revert 一键还原；
//   3. 只碰必须碰的：客户端原有条目逐条保留，按 id/键名精确匹配；
//   4. 先预览后落盘：apply 前必须先调 preview，返回逐行变更，用户确认后再写；
//   5. 写完自检：重新读盘，断言新条目真的在、其它条目数量没变。
//
// 支持两种客户端：
//   - workbuddy：按模型的 JSON 数组（~/.workbuddy/models.json），追加一条 provider 条目；
//   - dsh：DeepSeek Harness 的 profile 补丁（~/.dsh/profiles/<p>/cordis.patch.yml），
//     在 llm-pi-ai 的 providers 映射里插入一个 provider 段，并把 Key 写进 .credentials.yaml。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const DEFAULT_DSH_PROFILE = process.env.OMNIGATE_DSH_PROFILE || 'desktop';

function backupName(p) { return p + '.omnigate-backup'; }

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

function writeAtomic(p, text) {
  const tmp = p + '.omnigate-tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, p);
}

// ------------------------------------------------------------------ 客户端定义
export const CLIENT_DEFS = {
  workbuddy: {
    id: 'workbuddy',
    name: 'WorkBuddy',
    entryId: 'omnigate-auto',
    kind: 'json-array',
    displayPath: '~/.workbuddy/models.json',
    resolvePath: () => path.join(os.homedir(), '.workbuddy', 'models.json'),
  },
  dsh: {
    id: 'dsh',
    name: 'DeepSeek Harness',
    entryId: 'omnigate',
    kind: 'dsh-profile',
    displayPath: '~/.dsh/profiles/' + DEFAULT_DSH_PROFILE + '/cordis.patch.yml',
    resolvePath: () => path.join(os.homedir(), '.dsh', 'profiles', DEFAULT_DSH_PROFILE, 'cordis.patch.yml'),
    resolveCredPath: () => path.join(os.homedir(), '.dsh', '.credentials.yaml'),
    credRef: 'OMNIGATE_API_KEY',
  },
};

export function listClients() {
  return Object.values(CLIENT_DEFS).map((c) => {
    const p = c.resolvePath();
    let present = false, entries = 0, synced = false, backup = false;
    const raw = readText(p);
    if (raw != null) {
      present = true;
      if (c.kind === 'json-array') {
        try {
          const j = JSON.parse(raw);
          entries = Array.isArray(j) ? j.length : 0;
          synced = Array.isArray(j) && j.some((x) => x && x.id === c.entryId);
        } catch { entries = -1; }
      } else {
        synced = raw.includes('\n      ' + c.entryId + ':\n') || raw.includes('\n      ' + c.entryId + ':');
        entries = -1;
      }
      backup = fs.existsSync(backupName(p));
    }
    return {
      id: c.id, name: c.name, path: p, displayPath: c.displayPath,
      exists: present, entries, synced, hasBackup: backup,
      credentialPath: c.credRef ? c.resolveCredPath() : null,
      credentialRef: c.credRef || null,
    };
  });
}

// 采集网关模型：只取「客户端里真有意义的」——
//   auto（总入口）+ 各平台的真实模型；跳过 auto/fast、auto/cheap 这类策略档位，
//   它们在客户端下拉里只会把列表刷爆，且对新用户没有意义。
export function buildModels(list, limit = 8) {
  const out = [];
  const push = (id, name, ctx) => {
    if (!id || out.some((m) => m.id === id)) return;
    out.push({ id, name: name || id, contextWindow: ctx || 32768, maxTokens: 8192 });
  };
  const data = Array.isArray(list) ? list : [];
  const auto = data.find((m) => m && m.id === 'auto');
  if (auto) push('auto', (auto.meta && auto.meta.label) || '自动（免费池优先）', auto.meta && auto.meta.context_length);
  for (const m of data) {
    if (out.length >= limit) break;
    if (!m || !m.id) continue;
    if (m.id === 'auto' || m.id.startsWith('auto/')) continue;   // 策略档位不注册
    if (m.meta && (m.meta.alias === true || m.meta.group === true)) continue;
    push(m.id, m.meta && m.meta.label, m.meta && m.meta.context_length);
  }
  return out;
}

// ------------------------------------------------------------------ WorkBuddy（JSON 数组）
function wbPlan({ raw, key, base, models }) {
  const p = CLIENT_DEFS.workbuddy.resolvePath();
  if (raw == null) return { created: true, lines: ['（客户端配置文件不存在，将新建）', '新增 1 条：' + CLIENT_DEFS.workbuddy.entryId] };
  let json;
  try { json = JSON.parse(raw); } catch { throw new Error('workbuddy 配置不是合法 JSON，未做任何改动'); }
  if (!Array.isArray(json)) throw new Error('workbuddy 配置不是数组结构，脚本不敢猜，未做任何改动');
  const before = json.length;
  const idx = json.findIndex((x) => x && x.id === CLIENT_DEFS.workbuddy.entryId);
  const lines = [];
  lines.push('目标文件：' + p);
  lines.push('现有条目：' + before + ' 条');
  lines.push(idx >= 0 ? '动作：就地更新已有条目（id=' + CLIENT_DEFS.workbuddy.entryId + '）' : '动作：追加 1 条新条目（id=' + CLIENT_DEFS.workbuddy.entryId + '）');
  lines.push('写入内容：');
  for (const m of models.slice(0, 6)) lines.push('  · 模型 ' + m.id + ' → ' + m.name);
  if (models.length > 6) lines.push('  · 其余 ' + (models.length - 6) + ' 个同理');
  lines.push('访问地址：' + base + '/chat/completions');
  lines.push('（原文件其它 ' + Math.max(0, before - (idx >= 0 ? 1 : 0)) + ' 条一字不动）');
  return { created: false, lines, apply: () => {
    const entry = {
      id: CLIENT_DEFS.workbuddy.entryId,
      name: 'OmniGate 自动（免费池优先）',
      vendor: 'OmniGate',
      url: base + '/chat/completions',
      apiKey: key,
      supportsToolCall: true,
      supportsImages: true,
      supportsReasoning: true,
      maxInputTokens: models[0]?.contextWindow || 32768,
      maxOutputTokens: models[0]?.maxTokens || 8192,
    };
    const next = json.slice();
    if (idx >= 0) next[idx] = { ...next[idx], ...entry };
    else next.push(entry);
    return { text: JSON.stringify(next, null, 2) + '\n', expect: (n) => (idx >= 0 ? n === before : n === before + 1) };
  } };
}

// ------------------------------------------------------------------ DSH（profile 补丁 YAML，文本层精确插入）
function dshProviderYaml(models) {
  const L = [];
  L.push('      ' + CLIENT_DEFS.dsh.entryId + ':');
  L.push('        displayName: OmniGate 统一网关');
  L.push('        api: openai-completions');
  L.push('        baseURL: __BASE__');
  L.push('        apiKeyEnv: ' + CLIENT_DEFS.dsh.credRef);
  L.push('        models:');
  for (const m of models) {
    L.push('          - id: ' + m.id);
    L.push('            name: ' + m.name);
    L.push('            contextWindow: ' + m.contextWindow);
    L.push('            maxTokens: ' + m.maxTokens);
  }
  L.push('        compat:');
  L.push('          supportsDeveloperRole: false');
  L.push('          supportsStore: false');
  L.push('          maxTokensField: max_tokens');
  return L.join('\n');
}

function indentOf(line) { return line.length - line.replace(/^ */, '').length; }

// 在 llm-pi-ai 段内定位 providers 映射的行区间 [startIdx, endIdx)
function locateProvidersBlock(lines) {
  let blockStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^- id: llm-pi-ai\b/.test(lines[i])) { blockStart = i; break; }
  }
  if (blockStart < 0) throw new Error('DSH 配置里找不到 llm-pi-ai 段');
  // 段结束：下一个顶格（indent 0）的 "- id:" 行
  let blockEnd = lines.length;
  for (let i = blockStart + 1; i < lines.length; i++) {
    if (/- id: .+/.test(lines[i]) && indentOf(lines[i]) === 0) { blockEnd = i; break; }
  }
  let provLine = -1;
  for (let i = blockStart + 1; i < blockEnd; i++) {
    if (/^    providers:\s*$/.test(lines[i])) { provLine = i; break; }
  }
  if (provLine < 0) throw new Error('llm-pi-ai 段里找不到 providers: 映射');
  // providers 映射体内首个子键缩进
  let childIndent = 6;
  for (let i = provLine + 1; i < blockEnd; i++) {
    if (lines[i].trim() === '') continue;
    const ind = indentOf(lines[i]);
    if (ind > 4) { childIndent = ind; break; }
  }
  // 映射结束：第一条缩进 <= 4 的非空行
  let mapEnd = blockEnd;
  for (let i = provLine + 1; i < blockEnd; i++) {
    if (lines[i].trim() === '') continue;
    if (indentOf(lines[i]) <= 4) { mapEnd = i; break; }
  }
  return { blockStart, blockEnd, provLine, mapStart: provLine + 1, mapEnd, childIndent };
}

function dshPlan({ raw, key, base, models }) {
  const p = CLIENT_DEFS.dsh.resolvePath();
  if (raw == null) throw new Error('找不到 DSH profile 配置：' + p + '（是不是没装 DSH 或 profile 名不是 "' + DEFAULT_DSH_PROFILE + '"？）');
  const lines = raw.split('\n');
  const loc = locateProvidersBlock(lines);
  const pad = ' '.repeat(loc.childIndent);
  const body = dshProviderYaml(models).replace(/^      /gm, pad).split('\n');

  // 已存在同名 provider 段（childIndent 缩进）→ 整段替换；否则插入到映射末尾
  let ownStart = -1, ownEnd = -1;
  for (let i = loc.mapStart; i < loc.mapEnd; i++) {
    if (new RegExp('^' + pad + CLIENT_DEFS.dsh.entryId + ':').test(lines[i])) { ownStart = i; break; }
  }
  if (ownStart >= 0) {
    ownEnd = loc.mapEnd;
    for (let i = ownStart + 1; i < loc.mapEnd; i++) {
      if (lines[i].trim() === '') continue;
      if (indentOf(lines[i]) <= loc.childIndent) { ownEnd = i; break; }
    }
  }

  const nextLines = lines.slice();
  if (ownStart >= 0) nextLines.splice(ownStart, ownEnd - ownStart, ...body);
  else nextLines.splice(loc.mapEnd, 0, ...body);

  const out = nextLines.join('\n').replace(/__BASE__/g, base);
  const beforeProvCount = countProviderKeys(lines, loc);
  const afterProvCount = countProviderKeys(out.split('\n'), locateProvidersBlock(out.split('\n')));

  return {
    created: false,
    lines: [
      '目标文件：' + p,
      '插入位置：llm-pi-ai → providers: 映射（第 ' + (loc.provLine + 1) + ' 行）',
      ownStart >= 0 ? '动作：就地更新已存在的 provider 段 “' + CLIENT_DEFS.dsh.entryId + '”' : '动作：在 providers 映射末尾新增 provider 段 “' + CLIENT_DEFS.dsh.entryId + '”',
      '注册模型：' + models.map((m) => m.id).join('、'),
      '访问地址：' + base,
      'Key 写入：' + CLIENT_DEFS.dsh.resolveCredPath() + '（refs.' + CLIENT_DEFS.dsh.credRef + '）',
      '原有 provider 保持不变：' + beforeProvCount + ' 个（写入后应为 ' + afterProvCount + ' 个）',
      '注意：DSH 需要重启（或重新加载 profile）后，模型下拉里才会出现这些条目。',
    ],
    apply: () => ({
      text: out,
      expect: (n) => n === afterProvCount,
      cred: { path: CLIENT_DEFS.dsh.resolveCredPath(), ref: CLIENT_DEFS.dsh.credRef, value: key },
    }),
  };
}

function countProviderKeys(lines, loc) {
  let n = 0;
  for (let i = loc.mapStart; i < loc.mapEnd; i++) {
    if (lines[i].trim() === '') continue;
    if (indentOf(lines[i]) === loc.childIndent && /^[a-z0-9][a-z0-9._-]*:/.test(lines[i].trim())) n++;
  }
  return n;
}

function normalizeBase(base) {
  const b = String(base || '').replace(/\/+$/, '');
  return /\/v1$/.test(b) ? b : b + '/v1';
}

// ------------------------------------------------------------------ 对外 API
export function preview({ client, key, base, models }) {
  const def = CLIENT_DEFS[client];
  if (!def) throw new Error('未知客户端: ' + client + '（可用: ' + Object.keys(CLIENT_DEFS).join('、') + '）');
  const p = def.resolvePath();
  const raw = readText(p);
  const v1 = normalizeBase(base);
  const plan = client === 'workbuddy'
    ? wbPlan({ raw, key, base: v1, models })
    : dshPlan({ raw, key, base: v1, models });
  return { client, name: def.name, path: p, created: plan.created, lines: plan.lines, base: v1 };
}

export function apply({ client, key, base, models }) {
  const def = CLIENT_DEFS[client];
  if (!def) throw new Error('未知客户端: ' + client);
  const p = def.resolvePath();
  const raw = readText(p);
  const v1 = normalizeBase(base);
  const plan = client === 'workbuddy'
    ? wbPlan({ raw, key, base: v1, models })
    : dshPlan({ raw, key, base: v1, models });
  const res = plan.apply();

  // 备份只在「还没有备份」时写：重复同步不能把已同步后的内容覆盖成还原点，
  // 否则 revert 只会回到上次同步后的状态，等于回滚失效。
  if (raw != null && !fs.existsSync(backupName(p))) fs.writeFileSync(backupName(p), raw, 'utf8');
  writeAtomic(p, res.text);

  // 写完自检：重新读盘核对
  const after = readText(p) || '';
  const check = client === 'workbuddy'
    ? (() => {
        let j; try { j = JSON.parse(after); } catch { return { ok: false, why: '写后 JSON 不合法' }; }
        const n = Array.isArray(j) ? j.length : -1;
        const hit = Array.isArray(j) && j.some((x) => x && x.id === def.entryId);
        return { ok: hit && res.expect(n), why: hit ? (n + ' 条') : '新条目没找到' };
      })()
    : (() => {
        const ls = after.split('\n');
        let loc; try { loc = locateProvidersBlock(ls); } catch (e) { return { ok: false, why: e.message }; }
        const n = countProviderKeys(ls, loc);
        return { ok: res.expect(n), why: n + ' 个 provider' };
      })();

  // DSH 还要把 Key 写进 credentials
  if (res.cred) {
    // credentials 文件同样只在首次同步前留一份，供 revert 用
    const cp = res.cred.path;
    const crawled = readText(cp);
    if (crawled != null && !fs.existsSync(backupName(cp))) fs.writeFileSync(backupName(cp), crawled, 'utf8');
    writeCredentialRef(res.cred);
  }

  return { client, name: def.name, path: p, backup: raw != null ? backupName(p) : null, check };
}

function writeCredentialRef({ path: credPath, ref, value }) {
  let raw = readText(credPath);
  if (raw == null) {
    raw = 'version: 1\nrefs:\n';
  }
  const lines = raw.split('\n');
  // 找 refs: 段
  let refsLine = -1;
  for (let i = 0; i < lines.length; i++) if (/^refs:\s*$/.test(lines[i])) { refsLine = i; break; }
  const entry = '  ' + ref + ': ' + value;
  if (refsLine < 0) {
    // 没有 refs 段：插在 version 行之后
    const at = lines.findIndex((l, i) => /^version:/.test(l));
    lines.splice(at >= 0 ? at + 1 : 0, 0, 'refs:', entry);
  } else {
    let end = lines.length;
    for (let i = refsLine + 1; i < lines.length; i++) {
      if (lines[i].trim() === '') continue;
      if (indentOf(lines[i]) === 0) { end = i; break; }
    }
    const hit = lines.findIndex((l, i) => i > refsLine && i < end && new RegExp('^  ' + ref + ':\\s').test(l));
    if (hit >= 0) lines[hit] = entry;
    else lines.splice(end, 0, entry);
  }
  fs.writeFileSync(backupName(credPath), raw, 'utf8');
  writeAtomic(credPath, lines.join('\n'));
}

export function revert(client) {
  const def = CLIENT_DEFS[client];
  if (!def) throw new Error('未知客户端: ' + client);
  const p = def.resolvePath();
  const b = backupName(p);
  if (!fs.existsSync(b)) throw new Error('没有找到备份，无法回滚：' + b);
  fs.writeFileSync(p, fs.readFileSync(b, 'utf8'), 'utf8');
  fs.unlinkSync(b);
  if (def.resolveCredPath) {
    const cb = backupName(def.resolveCredPath());
    if (fs.existsSync(cb)) { fs.writeFileSync(def.resolveCredPath(), fs.readFileSync(cb, 'utf8'), 'utf8'); fs.unlinkSync(cb); }
  }
  return { client, path: p, reverted: true };
}
