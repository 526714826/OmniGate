// 免费/额度型平台目录：统一从 config/catalog.json 读取，供向导、控制台、doctor 共用
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";

export const CATALOG_PATH = path.join(ROOT, "config", "catalog.json");

const FALLBACK = { version: 0, updated: null, providers: [] };

export function loadCatalog(filePath) {
  const p = filePath || CATALOG_PATH;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    const providers = Array.isArray(raw.providers) ? raw.providers : [];
    return { version: raw.version || 1, updated: raw.updated || null, note: raw.note || "", providers };
  } catch (e) {
    return { ...FALLBACK, error: String(e.message || e) };
  }
}

export function findProvider(catalog, id) {
  if (!catalog || !Array.isArray(catalog.providers)) return null;
  return catalog.providers.find((p) => p.id === id) || null;
}

export function groupByCategory(catalog) {
  const order = ["free", "trial", "paid"];
  const labels = { free: "免费额度 / 免费模型", trial: "新人试用 / 有条件", paid: "付费参照" };
  const groups = [];
  for (const cat of order) {
    const items = (catalog.providers || []).filter((p) => (p.category || "free") === cat);
    if (items.length) groups.push({ category: cat, label: labels[cat] || cat, items });
  }
  return groups;
}

// 目录条目 -> 网关 provider 配置（不含 apiKey，调用方自行注入）
export function toProviderConfig(entry, apiKey) {
  return {
    baseUrl: String(entry.baseUrl || "").replace(/\/+$/, ""),
    protocol: entry.protocol || "openai",
    apiKey: apiKey || "",
    apiKeyEnv: entry.env || "",
    models: Array.isArray(entry.models) ? entry.models.slice() : [],
    capabilities: ["text"],
    priority: entry.category === "free" ? 10 : entry.category === "trial" ? 20 : 50,
    pricing: entry.category === "free" ? { input: 0, output: 0 } : (entry.pricing || null),
    free: entry.category === "free",
    catalogId: entry.id,
    signup: entry.signup || "",
  };
}

// 目录 + 运行时配置合并成控制台视图（不返回明文 Key）
export function mergeWithConfig(catalog, config) {
  const configured = (config && config.providers) || {};
  return (catalog.providers || []).map((p) => {
    const c = configured[p.id];
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      baseUrl: p.baseUrl,
      signup: p.signup,
      env: p.env,
      freeTier: p.freeTier,
      needsVpn: !!p.needsVpn,
      needsCard: !!p.needsCard,
      reachability: p.reachability,
      verifiedAt: p.verifiedAt,
      note: p.note,
      models: p.models || [],
      configured: !!c,
      hasKey: !!(c && (c.apiKey || (c.apiKeyEnv && process.env[c.apiKeyEnv]))),
      configuredBaseUrl: c ? c.baseUrl : null,
    };
  });
}
