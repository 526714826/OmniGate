# v0.3.0 审查阻断项处置（回执）

对应报告：docs/CODE-REVIEW-v0.3.md（快照 2026-11-22 09:56）。

| # | 阻断项 | 处置 | 证据 |
|---|---|---|---|
| 1 | 管理 API 默认无鉴权 + CORS 通配 | 已修：管理 API 响应不再回 `access-control-allow-origin`；带非回环 `Origin` 直接 403；无 token 时仅回环 socket 可访问 | suite「管理 API 拒绝跨站 Origin」；`Origin: https://evil.example` → 403 |
| 2 | SSRF（提交任意 baseUrl 并探测） | 部分收敛：管理 API 仅回环 + 拒绝跨站 Origin，网页无法再驱动；私网 baseUrl 仍按设计允许（本机 Ollama/局域网自建），需产品确认是否加 allowlist | 同上；VERIFY 已知限制 3 |
| 3 | share/托管模式不可用 | 已修：share.mjs 把本机 LAN IP 注入 `OMNIGATE_ALLOWED_HOSTS`；管理 API 仍只回环。实测 LAN `/health` 200、`/v1/models` 200、LAN `/admin/api/stats` 403、回环 admin 200 | VERIFY v0.3 表 |
| 4 | `npm run verify` 必红（smoke 旧文案） | 已修：smoke 断言改为「快速接入/额度与用量」等新导航；最终 `npm run verify` exit 0（75+16+17） | VERIFY v0.3 表 |
| 5 | Gemini 流式工具参数丢失 | 已修：`tool_start/tool_delta` 累积，`stop` 时一次性发出完整 `functionCall.args`；新增中文参数回归 | suite「gemini: 流式函数调用参数不丢失」 |
| — | LICENSE / THIRD_PARTY_NOTICES / clean-room | 已补：LICENSE（MIT）、THIRD_PARTY_NOTICES.md、docs/PROVENANCE.md | 仓库根目录 |

## 仍未解决（如实披露）
- 管理 token 仍接受 `?token=`，比较非常量时间；UI 未提供 token 输入。当前默认不设 token，依赖回环 + Origin 防护。
- 上游 API Key 仍明文存于 `providers.json`（与 Node 进程同权限）；未接 DPAPI/AES。
- 供应商 baseUrl 未做私网 allowlist（见 #2）。
- 畸形 JSON 仍可能返回 500、`readBody` 仍无硬上限；未列入本轮发布阻断。
- 真实第三方上游（Gemini/Anthropic）长稳与浏览器真实攻击页未测。
