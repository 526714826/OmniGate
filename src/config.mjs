// 配置加载与校验
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

export const DEFAULT_SETTINGS = {
  port: 8787,
  host: '127.0.0.1',
  auth: { enabled: false },
  cache: {
    enabled: true,
    ttlSeconds: 300,
    maxEntries: 500,
    semantic: { enabled: true, threshold: 0.92, maxCandidates: 300 },
    redis: { enabled: false, host: '127.0.0.1', port: 6379, prefix: 'omnigate:', ttlSeconds: null },
  },
  router: { defaultStrategy: 'priority', failureThreshold: 3, cooldownMs: 30000, timeoutMs: 120000 },
  ledger: { enabled: true, path: 'data/omnigate.db' },
  unknownModel: 'auto',
  log: { requestBodies: false },
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function deepMerge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = a && typeof a[k] === 'object' && !Array.isArray(a[k]) ? deepMerge(a[k], v) : v;
  }
  return out;
}

export function loadConfig(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.OMNIGATE_CONFIG,
    path.join(ROOT, 'config', 'settings.json'),
    path.join(ROOT, 'config', 'providers.json'),
    path.join(ROOT, 'config', 'providers.example.json'),
  ].filter(Boolean);

  let providers = {};
  let settings = { ...DEFAULT_SETTINGS };
  let aliasSource = null;
  let configPath = null;

  for (const f of candidates) {
    if (!fs.existsSync(f)) continue;
    const json = readJson(f);
    if (json.providers) {
      providers = { ...providers, ...json.providers };
      if (json.aliases) aliasSource = { ...(aliasSource ?? {}), ...json.aliases };
      configPath = f;
      if (json.settings) settings = deepMerge(settings, json.settings);
      if (json.auth) settings.auth = deepMerge(settings.auth, json.auth);
      if (json.cache) settings.cache = deepMerge(settings.cache, json.cache);
      if (json.router) settings.router = deepMerge(settings.router, json.router);
      break;
    }
    if (json.settings) settings = deepMerge(settings, json.settings);
  }

  // 归一化 provider 字段
  for (const [id, p] of Object.entries(providers)) {
    p.id = id;
    p.protocol ??= 'openai';
    p.models ??= [];
    p.capabilities ??= ['text'];
    p.priority ??= 100;
    p.weight ??= 1;
    p.pricing ??= null;
    p.timeoutMs ??= settings.router.timeoutMs;
  }

  const aliases = {};
  for (const [alias, def] of Object.entries(aliasSource ?? {})) {
    if (typeof def === 'string') aliases[alias] = { provider: def, model: alias };
    else aliases[alias] = { ...def };
  }

  if (process.env.OMNIGATE_PORT) settings.port = Number(process.env.OMNIGATE_PORT);
  if (process.env.OMNIGATE_HOST) settings.host = process.env.OMNIGATE_HOST;
  if (process.env.OMNIGATE_LEDGER) settings.ledger = { ...(settings.ledger ?? {}), path: process.env.OMNIGATE_LEDGER, enabled: true };
  if (process.env.OMNIGATE_AUTH) settings.auth = { ...(settings.auth ?? {}), enabled: /^(1|true|yes)$/i.test(process.env.OMNIGATE_AUTH) };
  if (process.env.OMNIGATE_ALLOWED_HOSTS) settings.security = { ...(settings.security ?? {}), allowedHosts: process.env.OMNIGATE_ALLOWED_HOSTS.split(",").map((s) => s.trim()).filter(Boolean) };

  return { settings, providers, aliases, configPath, root: ROOT };
}

/** 把别名表写回配置文件（保留文件其余内容与格式缩进）。返回是否写入成功。 */
export function saveAliases(filePath, aliases) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const json = readJson(filePath);
    json.aliases = aliases;
    fs.writeFileSync(filePath, JSON.stringify(json, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 把 provider 表写回配置文件（保留其余内容）。返回是否写入成功。 */
export function saveProviders(filePath, providers) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const json = readJson(filePath);
    json.providers = providers;
    fs.writeFileSync(filePath, JSON.stringify(json, null, 2) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

export function resolveApiKey(provider) {
  const fromEnv = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  return fromEnv || provider.apiKey || '';
}