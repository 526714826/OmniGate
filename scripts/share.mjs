#!/usr/bin/env node
// 托管模式：监听 0.0.0.0 + 打开鉴权，把你配好的上游额度共享给用户（他们只拿 URL + Key）
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.OMNIGATE_PORT || 8787);

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  return out;
}

const ips = lanIps();
console.log("OmniGate 托管模式启动（监听 0.0.0.0，已开启虚拟 Key 鉴权）");
console.log("  管理 API 仍只允许本机回环访问（局域网只能调用 /v1，不能改配置/签 Key）");
console.log("  本机:     http://127.0.0.1:" + PORT + "/v1");
for (const ip of lanIps()) console.log("  局域网:   http://" + ip + ":" + PORT + "/v1");
console.log("  公网:     需自行做端口转发/反代（建议加 HTTPS）");
console.log("");
console.log("给用户签发 Key：node scripts/issue-key.mjs --name 用户名 --budget 2 --rpm 60");
console.log("");

const child = spawn(process.execPath, [path.join(ROOT, "src", "server.mjs")], {
  cwd: ROOT,
  env: { ...process.env, OMNIGATE_HOST: "0.0.0.0", OMNIGATE_AUTH: "1", OMNIGATE_PORT: String(PORT), OMNIGATE_ALLOWED_HOSTS: ips.join(",") },
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { child.kill(sig); } catch {} });
