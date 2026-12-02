// 备份与恢复：SQLite 快照 + 表级 JSON 导出 + 保留策略
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const BACKUP_TABLES = [
  'settings_kv', 'provider_keys', 'routing_profiles', 'url_tokens', 'client_profiles',
  'conversations', 'keys', 'requests', 'request_attempts', 'backups',
];

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

export function backupDir(dataDir) {
  const dir = path.join(dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function createBackup(db, { dataDir, label = 'manual', keep = 14, store = null } = {}) {
  const dir = backupDir(dataDir);
  const safe = String(label).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 40) || 'manual';
  const name = stamp() + '-' + safe + '.db';
  const file = path.join(dir, name);
  db.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
  const bytes = fs.statSync(file).size;
  const meta = { id: name.replace(/\.db$/, ''), label, file: name, bytes, created: Date.now(), tables: countRows(db) };
  fs.writeFileSync(path.join(dir, name.replace(/\.db$/, '.json')), JSON.stringify(meta, null, 2));
  if (store) store.insertBackup({ id: meta.id, label, file: name, bytes, meta });
  if (keep > 0) rotateBackups(dir, keep);
  return meta;
}

export function rotateBackups(dir, keep = 14) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort();
  const extra = files.slice(0, Math.max(0, files.length - keep));
  for (const f of extra) {
    try { fs.unlinkSync(path.join(dir, f)); } catch {}
    try { fs.unlinkSync(path.join(dir, f.replace(/\.db$/, '.json'))); } catch {}
  }
  return extra;
}

export function listBackupFiles(dataDir) {
  const dir = backupDir(dataDir);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.db')).sort().reverse().map((f) => {
    const full = path.join(dir, f);
    const st = fs.statSync(full);
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, f.replace(/\.db$/, '.json')), 'utf8')); } catch {}
    return { file: f, bytes: st.size, mtime: st.mtimeMs, meta };
  });
}

export function countRows(db) {
  const out = {};
  for (const t of BACKUP_TABLES) {
    try { out[t] = db.prepare('SELECT COUNT(*) n FROM ' + t).get().n; } catch { out[t] = null; }
  }
  return out;
}

export function resolveBackupFile(dataDir, name) {
  const base = path.basename(String(name));
  if (!base.endsWith('.db') || base.includes('..')) throw Object.assign(new Error('invalid backup file'), { status: 400 });
  const file = path.join(backupDir(dataDir), base);
  if (!fs.existsSync(file)) throw Object.assign(new Error('backup not found'), { status: 404 });
  return file;
}

export function verifyBackup(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const counts = {};
    for (const t of tables) { try { counts[t] = db.prepare('SELECT COUNT(*) n FROM ' + t).get().n; } catch {} }
    return { ok: true, tables, counts };
  } finally { db.close(); }
}

export function restoreBackup(db, file) {
  const check = verifyBackup(file);
  if (!check.ok) throw Object.assign(new Error('invalid backup'), { status: 400 });
  db.exec("ATTACH DATABASE '" + file.replace(/'/g, "''") + "' AS backup");
  const restored = {};
  try {
    const live = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
    for (const t of check.tables) {
      if (!live.has(t)) continue;
      if (['requests', 'request_attempts', 'backups'].includes(t)) continue;
      const cols = db.prepare('PRAGMA main.table_info(' + t + ')').all().map((c) => c.name);
      const bcols = new Set(db.prepare('PRAGMA backup.table_info(' + t + ')').all().map((c) => c.name));
      const common = cols.filter((c) => bcols.has(c));
      if (!common.length) continue;
      const sel = common.map((c) => '"' + c + '"').join(',');
      db.exec('INSERT OR REPLACE INTO main.' + t + ' (' + sel + ') SELECT ' + sel + ' FROM backup.' + t);
      restored[t] = check.counts[t] ?? null;
    }
  } finally {
    try { db.exec('DETACH DATABASE backup'); } catch {}
  }
  return { restored, source: path.basename(file) };
}

export function backupSchedule(store) {
  return { enabled: store.getSetting('backup.enabled', true), everyHours: store.getSetting('backup.everyHours', 24), keep: store.getSetting('backup.keep', 14), last: store.getSetting('backup.last', null) };
}

export function setBackupSchedule(store, patch = {}) {
  if (patch.enabled != null) store.setSetting('backup.enabled', !!patch.enabled);
  if (patch.everyHours != null) store.setSetting('backup.everyHours', Math.max(1, Number(patch.everyHours) || 24));
  if (patch.keep != null) store.setSetting('backup.keep', Math.max(1, Number(patch.keep) || 14));
  return backupSchedule(store);
}
