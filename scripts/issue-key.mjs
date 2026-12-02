#!/usr/bin/env node
// 给「托管模式」签发一个虚拟 Key：你部署网关，用户只拿到 URL + Key，什么都不用配
// 用法：node scripts/issue-key.mjs --name 同事小王 --budget 2 --rpm 60 [--models "auto,fast"]
import path from "node:path";
import { loadConfig, ROOT } from "../src/config.mjs";
import { Ledger } from "../src/ledger.mjs";
import { Auth } from "../src/auth.mjs";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith("--")) continue;
  const k = a.slice(2);
  const v = process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : "true";
  args[k] = v;
}

const { settings } = loadConfig();
const dbPath = settings.ledger && settings.ledger.path && settings.ledger.path !== ":memory:"
  ? path.resolve(ROOT, settings.ledger.path)
  : ":memory:";
const ledger = new Ledger(dbPath);
const auth = new Auth({ enabled: true, ledger });

const models = args.models ? String(args.models).split(",").map((s) => s.trim()).filter(Boolean) : null;
const created = auth.createKey({
  name: args.name || "user",
  budgetUsd: args.budget ? Number(args.budget) : null,
  rpm: args.rpm ? Number(args.rpm) : null,
  allowedModels: models,
});

console.log("已签发虚拟 Key（明文只显示这一次，请立即保存）：");
console.log("");
console.log("  Base URL : http://<这台机器或公网地址>:" + (settings.port || 8787) + "/v1");
console.log("  API Key  : " + created.key);
console.log("  Key ID   : " + created.id + "   （吊销: POST /admin/api/keys/" + created.id + " DELETE）");
console.log("  预算     : " + (created.budgetUsd != null ? "$" + created.budgetUsd : "不限") + (models ? "   允许模型: " + models.join(",") : ""));
console.log("");
console.log("  账本库   : " + dbPath);
console.log("  用户侧只需填上面两行到任何 OpenAI 兼容客户端，无需安装、无需注册任何模型平台。");
ledger.close();
