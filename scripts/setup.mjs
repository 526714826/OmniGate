#!/usr/bin/env node
// 接入向导（目录驱动）：从 config/catalog.json 选平台 -> 打开注册页 -> 粘贴 Key -> 真实探测 -> 写配置
// 查看目录：npm run setup -- --list        机器可读：npm run setup -- --list --json
// 非交互：  npm run setup -- --id sensenova --key sk-xxx [--models a,b]
// 多平台：  npm run setup -- --ids sensenova,modelscope --keys sensenova=sk-1,modelscope=ms-2
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline/promises";
import { ROOT } from "../src/config.mjs";
import { probeProvider, diagnose } from "../src/probe.mjs";
import { loadCatalog, findProvider, groupByCategory, toProviderConfig } from "../src/catalog.mjs";

const CONFIG_PATH = path.join(ROOT, "config", "providers.json");
const catalog = loadCatalog();

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    out[k] = v;
  }
  return out;
}

function openUrl(url) {
  try {
    if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    else if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    return true;
  } catch { return false; }
}

function readExisting() {
  if (!fs.existsSync(CONFIG_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")); } catch { return {}; }
}

function flatList() {
  const groups = groupByCategory(catalog);
  const rows = [];
  for (const g of groups) for (const p of g.items) rows.push({ group: g.label, p });
  return rows;
}

function printCatalog() {
  const groups = groupByCategory(catalog);
  let i = 0;
  for (const g of groups) {
    console.log("");
    console.log("== " + g.label + " ==");
    for (const p of g.items) {
      i += 1;
      const flags = [];
      if (p.needsVpn) flags.push("需代理");
      if (p.needsCard) flags.push("需绑卡/实名");
      flags.push(p.reachability || "unknown");
      console.log("  " + String(i).padStart(2, " ") + ") " + p.id.padEnd(13, " ") + " " + p.name);
      console.log("      " + p.freeTier);
      console.log("      " + p.baseUrl + "   [" + flags.join(" / ") + "]");
    }
  }
  console.log("");
  console.log("共 " + i + " 家。接入示例：npm run setup -- --id sensenova --key <你的Key>");
}

function printJson() {
  console.log(JSON.stringify({ version: catalog.version, updated: catalog.updated, count: catalog.providers.length, providers: catalog.providers }, null, 2));
}

function writeConfig(newProviders, aliasDef, opts) {
  const cfg = readExisting();
  cfg.settings = cfg.settings || {};
  cfg.settings.host = cfg.settings.host || "127.0.0.1";
  cfg.settings.port = cfg.settings.port || 8787;
  cfg.providers = cfg.providers || {};
  cfg.aliases = cfg.aliases || {};
  for (const [id, p] of Object.entries(newProviders)) cfg.providers[id] = p;
  const previous = cfg.aliases.auto || null;
  if (aliasDef && !opts.keepAlias) {
    // 刚验证可用的平台优先接管 auto：避免旧配置还指向已限流的平台导致 502
    cfg.aliases.auto = aliasDef;
    if (!cfg.aliases.cheap || opts.forceAlias) cfg.aliases.cheap = aliasDef;
    if (!cfg.aliases.smart) cfg.aliases.smart = aliasDef;
  }
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return { file: CONFIG_PATH, previous, current: cfg.aliases.auto || null };
}

function pickModels(entry, res) {
  const usable = (res.models || []).filter((m) => !/image|embedding|rerank|audio|tts|vision-only/i.test(m));
  const hints = (entry.preferred || []).filter((m) => usable.length === 0 || usable.includes(m));
  const ordered = hints.concat(usable.filter((m) => !hints.includes(m))).slice(0, 40);
  return ordered.length ? ordered : (entry.models || []).slice(0, 40);
}

async function connect(entry, key, opts) {
  const provider = toProviderConfig(entry, key);
  if (opts.base) provider.baseUrl = String(opts.base).replace(/\/+$/, "");
  if (opts.models) provider.models = String(opts.models).split(",").map((s) => s.trim()).filter(Boolean);
  console.log("");
  console.log("[探测] " + entry.id + " -> " + provider.baseUrl);
  const res = await probeProvider(provider, { apiKey: key, modelHints: entry.preferred || [] });
  for (const s of res.steps) {
    const tag = s.ok ? "ok  " : "FAIL";
    const cnt = s.count != null ? "  (" + s.count + " 个模型)" : "";
    const det = s.detail ? "  " + String(s.detail).slice(0, 200) : "";
    console.log("  " + tag + " " + s.name + cnt + det);
  }
  console.log("  诊断: " + diagnose(res));
  if (!provider.models.length) provider.models = pickModels(entry, res);
  const tested = res.ok && res.testedModel ? res.testedModel : null;
  const model = tested || (entry.preferred || [])[0] || provider.models[0] || null;
  return { provider, res, model };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list || args.json) {
    if (args.json) printJson(); else printCatalog();
    return 0;
  }
  const rows = flatList();
  if (!rows.length) { console.error("目录为空或读取失败: " + (catalog.error || "config/catalog.json")); return 2; }
  const keys = {};
  let allOk = true;
  if (args.id || args.ids) {
    let pairs = {};
    if (args.keys) for (const seg of String(args.keys).split(",")) { const i = seg.indexOf("="); if (i > 0) pairs[seg.slice(0, i).trim()] = seg.slice(i + 1).trim(); }
    const ids = String(args.id || args.ids).split(",").map((s) => s.trim()).filter(Boolean);
    for (const id of ids) {
      const k = pairs[id] || args.key;
      if (!k) { console.error("缺少 " + id + " 的 Key：用 --key 或 --keys " + id + "=xxx"); return 2; }
      if (!findProvider(catalog, id)) { console.error("目录里没有平台: " + id + "（npm run setup -- --list 查看）"); return 2; }
      keys[id] = k;
    }
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log("OmniGate 接入向导 —— 选平台、拿 Key、自动探测（回车=默认）");
    const groups = groupByCategory(catalog);
    let n = 0;
    const map = {};
    for (const g of groups) {
      console.log("");
      console.log("[" + g.label + "]");
      for (const p of g.items) {
        n += 1;
        map[n] = p;
        const flag = p.needsVpn ? " (需代理)" : "";
        console.log("  " + n + ") " + p.id + "  " + p.freeTier.slice(0, 46) + flag);
      }
    }
    const ans = (await rl.question("\n选择编号（可多选，如 1,2；直接回车=商汤+魔搭）: ")).trim();
    let chosen = [];
    if (!ans) chosen = [findProvider(catalog, "sensenova"), findProvider(catalog, "modelscope")].filter(Boolean);
    else chosen = ans.split(",").map((s) => map[Number(s.trim())]).filter(Boolean);
    if (!chosen.length) { console.error("没有选中任何平台。"); await rl.close(); return 2; }
    for (const entry of chosen) {
      console.log("");
      console.log("== " + entry.id + " · " + entry.name + " ==");
      console.log("  免费额度: " + entry.freeTier);
      console.log("  注册/取 Key: " + entry.signup);
      if (entry.note) console.log("  提示: " + entry.note);
      const open = (await rl.question("  现在打开注册页？[Y/n]: ")).trim().toLowerCase();
      if (open !== "n") openUrl(entry.signup);
      const k = (await rl.question("  粘贴 API Key（回车跳过）: ")).trim();
      if (k) keys[entry.id] = k;
    }
    await rl.close();
  }
  if (!Object.keys(keys).length) { console.error("没有拿到任何 Key，未写入配置。"); return 1; }
  const providers = {};
  const okTargets = [];
  for (const id of Object.keys(keys)) {
    const entry = findProvider(catalog, id);
    const out = await connect(entry, keys[id], args);
    providers[id] = out.provider;
    if (!out.res.ok) allOk = false;
    if (out.model && out.res.ok) okTargets.push({ provider: id, model: out.model });
  }
  let aliasDef = null;
  if (okTargets.length === 1) aliasDef = { provider: okTargets[0].provider, model: okTargets[0].model };
  else if (okTargets.length > 1) aliasDef = { candidates: okTargets, strategy: "priority" };
  const opts = { keepAlias: !!args["keep-alias"], forceAlias: !!args["force-alias"] };
  const written = writeConfig(providers, aliasDef, opts);
  console.log("");
  console.log("已写入配置: " + written.file);
  if (aliasDef) {
    const desc = aliasDef.candidates ? aliasDef.candidates.map((c) => c.provider + "/" + c.model).join(" -> ") : aliasDef.provider + "/" + aliasDef.model;
    console.log("auto 别名: " + desc + (okTargets.length > 1 ? "  （按顺序自动故障转移）" : ""));
    if (opts.keepAlias) console.log("（--keep-alias：保留了原有 auto 指向）");
  } else {
    console.log("auto 别名: 本次没有探测通过的平台，保持原样；修好额度后重跑向导即可接管");
  }
  console.log("");
  console.log("下一步:");
  console.log("  npm start                 启动网关");
  console.log("  npm run doctor            体检所有已接入平台");
  console.log("  浏览器打开 http://127.0.0.1:8787/   控制台「接入」页可继续加平台");
  if (!allOk) {
    console.log("");
    console.log("注意：至少一个平台探测未通过。若报 429/额度，是平台侧限额（免费池共享），" +
      "配置已保存，额度恢复或换模型后即可用——这不是网关故障。");
  }
  return 0;
}

function finish(code) {
  process.exitCode = code;
  // Windows + Node 25：fetch 连接池未收尾时直接 process.exit 会触发 libuv 断言，延迟退出
  setTimeout(() => process.exit(code), 1200).unref();
}
main().then((code) => finish(code)).catch((e) => { console.error("向导异常: " + (e.stack || e)); finish(1); });
