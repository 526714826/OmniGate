// 注册指引：config/guide.json + catalog + 运行时配置 -> 控制台可渲染的视图
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.mjs';

export const GUIDE_PATH = path.join(ROOT, 'config', 'guide.json');

export function loadGuide(filePath) {
  const p = filePath || GUIDE_PATH;
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      version: raw.version || 1,
      updated: raw.updated || null,
      intro: raw.intro || {},
      defaults: raw.defaults || {},
      providers: raw.providers || {},
      custom: raw.custom || null,
    };
  } catch (e) {
    return { version: 0, updated: null, intro: {}, defaults: {}, providers: {}, custom: null, error: String(e.message || e) };
  }
}

function hasKey(p) {
  return !!(p && (p.apiKey || (p.apiKeyEnv && process.env[p.apiKeyEnv])));
}

/** 把指引与目录合并：每个平台一条，含注册步骤、Key 前缀、额度周期、是否已接入 */
export function buildGuideView(guide, catalog, providers) {
  const g = guide || {};
  const cfg = providers || {};
  const order = ['free', 'trial', 'paid'];
  const items = [];
  for (const entry of (catalog && catalog.providers) || []) {
    const gd = (g.providers || {})[entry.id] || {};
    const p = cfg[entry.id];
    const steps = Array.isArray(gd.steps) && gd.steps.length ? gd.steps : ((g.defaults && g.defaults.steps) || []);
    const notes = (gd.notes || []).slice();
    if (entry.needsVpn && !notes.some((n) => String(n).includes('梯子'))) notes.push('需梯子：境内直连可能超时，未就绪可跳过。');
    items.push({
      id: entry.id,
      name: entry.name,
      category: entry.category || 'free',
      baseUrl: entry.baseUrl,
      protocol: entry.protocol || 'openai',
      signup: entry.signup || '',
      freeQuota: entry.freeQuota || null,
      needsVpn: !!(entry.needsVpn || gd.needsVpn),
      needsCard: !!entry.needsCard,
      keyPrefix: gd.keyPrefix || '',
      timeEstimate: gd.timeEstimate || ((g.defaults && g.defaults.timeEstimate) || ''),
      steps,
      notes,
      models: entry.models || [],
      configured: !!p,
      hasKey: hasKey(p),
      catalogId: entry.id,
    });
  }
  items.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.id.localeCompare(b.id));
  return {
    version: g.version,
    updated: g.updated,
    error: g.error || null,
    intro: g.intro || {},
    custom: g.custom || null,
    defaults: (g.defaults && g.defaults.steps) || [],
    total: items.length,
    configured: items.filter((i) => i.configured).length,
    items,
  };
}
