#!/usr/bin/env node
// 全平台体检：逐个探测已接入 provider，给出可用模型、限流/额度诊断与修复建议
// 用法：npm run doctor            人读表格
//       npm run doctor -- --json  机器可读
import { loadConfig, resolveApiKey } from "../src/config.mjs";
import { probeProvider, diagnose } from "../src/probe.mjs";
import { loadCatalog, findProvider } from "../src/catalog.mjs";

function pad(s, n) { s = String(s); return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length); }
function clip(s, n) { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; }

async function main() {
  const json = process.argv.includes("--json");
  const { providers, aliases, configPath } = loadConfig();
  const catalog = loadCatalog();
  const ids = Object.keys(providers);
  if (!ids.length) {
    console.error("还没有接入任何平台。先运行: npm run setup");
    return 1;
  }
  const results = [];
  for (const id of ids) {
    const p = providers[id];
    const key = resolveApiKey(p);
    if (!key) { results.push({ id, ok: false, skipped: true, reason: "未配置 apiKey/apiKeyEnv", latencyMs: 0, models: [], testedModel: null }); continue; }
    const res = await probeProvider(p, { apiKey: key, modelHints: (p.models || []).slice(0, 3) });
    results.push({ id, ok: !!res.ok, latencyMs: res.latencyMs, models: res.models || [], testedModel: res.testedModel || null, chat: res.chat ? { ok: !!res.chat.ok, model: res.chat.model, usage: res.chat.usage || null } : null, steps: (res.steps || []).map((s) => ({ name: s.name, ok: !!s.ok, count: s.count ?? null, detail: s.detail ? String(s.detail).slice(0, 300) : "" })), diagnosis: diagnose(res) });
  }
  const badAliases = [];
  for (const [name, def] of Object.entries(aliases || {})) {
    const p = providers[def.provider];
    if (!p) { badAliases.push({ alias: name, reason: "provider 不存在: " + def.provider }); continue; }
    if (Array.isArray(p.models) && p.models.length && !p.models.includes(def.model)) {
      const hit = results.find((r) => r.id === def.provider);
      if (hit && hit.models && hit.models.length && !hit.models.includes(def.model)) badAliases.push({ alias: name, reason: "上游模型列表里没有 " + def.provider + "/" + def.model });
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  if (json) {
    console.log(JSON.stringify({ configPath, okCount, total: results.length, results, badAliases }, null, 2));
    return okCount ? 0 : 1;
  }
  console.log("OmniGate 全平台体检  (" + (configPath || "内置示例配置") + ")");
  console.log("");
  console.log(pad("平台", 14) + pad("状态", 8) + pad("耗时", 8) + pad("实测模型", 36) + "诊断/说明");
  console.log("-".repeat(110));
  for (const r of results) {
    const status = r.skipped ? "SKIP" : r.ok ? "OK" : "FAIL";
    const model = r.testedModel || "-";
    const u = (r.chat && r.chat.usage) || {};
    const chat = r.chat && r.chat.ok ? "chat " + (u.prompt_tokens ?? "?") + "/" + (u.completion_tokens ?? "?") + " tok" : "可对话";
    const why = r.skipped ? r.reason : r.ok ? chat : (r.diagnosis || "未知");
    console.log(pad(r.id, 14) + pad(status, 8) + pad((r.latencyMs || 0) + "ms", 8) + pad(clip(model, 35), 36) + clip(why, 90));
  }
  if (badAliases.length) {
    console.log("");
    console.log("别名风险:");
    for (const b of badAliases) console.log("  ! " + b.alias + " -> " + b.reason);
  }
  const notConfigured = (catalog.providers || []).filter((p) => !providers[p.id] && p.category !== "paid").slice(0, 6);
  if (notConfigured.length) {
    console.log("");
    console.log("还能加的平台（免费额度）：");
    for (const p of notConfigured) console.log("  + " + pad(p.id, 13) + p.freeTier.slice(0, 50) + "  " + p.signup);
    console.log("  接入: npm run setup -- --id <平台id> --key <Key>");
  }
  console.log("");
  console.log("结论: " + okCount + "/" + results.length + " 个平台当前可对话。");
  if (!okCount) console.log("全部失败时先看诊断列：额度/限流（429/403）是平台侧问题，不是网关故障。");
  return okCount ? 0 : 1;
}

function finish(code) {
  process.exitCode = code;
  // Windows + Node 25：fetch 连接池未收尾时直接 process.exit 会触发 libuv 断言，延迟退出
  setTimeout(() => process.exit(code), 1200).unref();
}
main().then((c) => finish(c)).catch((e) => { console.error("doctor 异常: " + (e.stack || e)); finish(1); });
