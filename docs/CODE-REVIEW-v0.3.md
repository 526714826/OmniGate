# OmniGate v0.3 原创性与质量审查报告

审查人：Code Reviewer（task-6）
审查快照：2026-11-22 09:56（Asia/Shanghai）
结论：不通过，存在 5 个阻断项。安全、共享模式、发布闸门与协议数据完整性必须先修；原创性未发现逐字节复制，但有许可证声明缺口。

## 0. 审查口径与快照

仓库不是 git 仓库，审查期间源码持续变化，本报告只对下列字节快照负责（sha256 前 16 位）：

| 文件 | 大小 | mtime (UTC) | sha256-16 |
|---|---:|---|---|
| package.json | 979 | 2026-11-22T01:55:34Z | f3ca3e0ff76e155b |
| src/server.mjs | 51,036 | 2026-11-22T01:54:33Z | ff54447368b9b092 |
| src/router.mjs | 6,095 | 2026-11-22T01:22:36Z | 3726b085df0cfe92 |
| src/smart.mjs | 8,703 | 2026-11-22T01:14:24Z | 389e49c8731ba8c5 |
| src/onboarding.mjs | 12,809 | 2026-11-22T01:17:35Z | cb47e8fabbbbe983 |
| ui/index.html | 161,561 | 2026-11-22T01:55:34Z | 17c9247af19b6146 |
| test/suite.mjs | 59,770 | 2026-11-22T01:54:52Z | 7c042d6e668c03cb |
| README.md | 24,110 | 2026-11-19T05:19:18Z | 3e6d780be810107c |
| VERIFY.md | 31,916 | 2026-11-19T05:26:55Z | 876d4104ff3bde7b |

已执行（不是口头声明）：

- node test/suite.mjs → exit 0，通过 72 / 72。
- node scripts/smoke.mjs → exit 1，冒烟通过 15 / 16（唯一失败为断言文案过期）。
- node scripts/ui-render.mjs → exit 0，控制台渲染 17 / 17。
- node _review_probe.mjs → 管理 API 无鉴权、CORS 通配、畸形 JSON 500、limit 负数/NaN 复现。
- node _review_ssrf.mjs → 通过 provider 的 baseUrl + test 读取 127.0.0.1 内部服务响应复现。
- node _review_lan_host.mjs → 监听 0.0.0.0 时 Host 为局域网 IP 返回 403 复现。

## 1. 阻断项（必须修复后才放行）

### 🔴 B1 管理 API 默认无鉴权 + CORS 通配，任意网页可读写

位置
- src/server.mjs:26-30（CORS 常量 access-control-allow-origin 为星号）
- src/server.mjs:50-54（所有 JSON 响应统一带 CORS）
- src/server.mjs:664-666（OPTIONS 对任意 Origin 返回 204）
- src/server.mjs:726-728（只有 settings.admin?.token 为真才校验）
- src/config.mjs:9-23（默认 auth.enabled=false，且没有 admin.token）
- src/server.mjs:771-785（无鉴权签发/吊销虚拟 Key）
- src/server.mjs:844-909（无鉴权新增 provider）

触发
任意网页（Origin: https://evil.example）向 http://127.0.0.1:8787 发 GET/POST：预检被放行，Host 头是 127.0.0.1，Host 白名单通过，管理 API 无 token 校验。实测 GET /admin/api/stats 无 token 返回 200，POST /admin/api/keys 返回 200 并签发 og- 开头的 Key。

影响
- 读取 /admin/api/logs 中的 body_preview（可能含用户提示词）、供应商配置、用量。
- 签发任意虚拟 Key、删除 Key/provider、改别名。
- 把恶意 baseUrl 写成 provider，再触发 SSRF（B2）。
- 在 share/0.0.0.0 场景，若修复 LAN Host 而不先修管理鉴权，局域网内任何人都能管理网关。

最小修复
1. /admin/api/* 拒绝跨源：Origin 存在且不等于 http://127.0.0.1:<port> 或 http://localhost:<port> 时返回 403；无 Origin 的本机 curl/脚本仍放行。
2. 管理 API 响应不要复用通配 CORS；/v1/* 如需浏览器兼容可保留通配，但 /admin/* 必须同源。
3. host 不是 127.0.0.1/localhost 时强制要求 admin token（无 token 拒绝启动或拒绝管理请求）。
4. token 只从 header 读取，不接受 ?token=；比较改用 timingSafeEqual。
5. 默认配置生成随机 admin token，并写入仅本用户可读的文件。

回归用例
- 带 Origin: https://evil.example 的 GET /admin/api/stats、POST /admin/api/keys、POST /admin/api/providers 均 403。
- 无 Origin 的 curl 访问 /admin/api/stats 仍 200。
- settings.host=0.0.0.0 且无 admin.token 时启动失败或管理 API 403。
- ?token= 不再生效，x-admin-token 生效。

状态：当前快照仍复现（见第 4 节证据）。

### 🔴 B2 provider 保存/探测可 SSRF，读取内网与云元数据

位置
- src/server.mjs:858-861（baseUrl 只校验 http/https）
- src/server.mjs:883-890（body.test 默认触发 probeProvider）
- src/server.mjs:886 / src/probe.mjs:5（对用户提供的 URL 发 GET /models 与 POST /chat/completions）
- src/server.mjs:905-909（写入 providers 并持久化）

触发
无鉴权 POST /admin/api/providers，body 为 baseUrl=http://127.0.0.1:8901、test=true。实测返回 probe.ok=true，models 含 internal-secret-model，chat.detail 含内部服务返回的 INTERNAL-SECRET；内部服务收到带 Bearer sk-internal 的 GET /models 与 POST /chat/completions。

影响
任意网页可借用户浏览器把本机网关当 SSRF 跳板，访问 127.0.0.1、局域网、云元数据（169.254.169.254）等，并把响应片段读回。也可写死一个内网 baseUrl，后续正常请求持续打内网。

最小修复
- 对 baseUrl 做 URL 解析：只允许 http/https；禁止 localhost、127.0.0.0/8、::1、10/8、172.16/12、192.168/16、169.254/16、0.0.0.0、云元数据域名。
- 解析 DNS 后检查所有 A/AAAA 记录，禁止解析到上述地址；请求时禁止重定向，或每次重定向重新校验。
- 更稳妥：默认只允许公网 HTTPS，私网地址必须显式加入 allowlist 且管理请求带 token。
- 探测与保存分离：保存时不自动请求；test 仅在已鉴权的管理请求中执行。

回归用例
- baseUrl=http://127.0.0.1、http://169.254.169.254、http://10.0.0.1 均 400，且不发出任何网络请求。
- 公网 https 地址可通过。
- 302 跳转到内网被拒绝。

### 🔴 B3 share/托管模式实际不可用：LAN IP 被 Host 白名单 403

位置
- src/server.mjs:57-64（hostAllowed 只允许 127.0.0.1/localhost/::1/0.0.0.0 + 显式 allowedHosts）
- src/server.mjs:657（security.allowedHosts 默认空）
- scripts/share.mjs:29-33（只设 OMNIGATE_HOST=0.0.0.0 与 OMNIGATE_AUTH=1，不设 allowedHosts/admin token）
- scripts/share.mjs:21-24（打印局域网 URL，承诺可共享）

触发
实测监听 0.0.0.0:8913：Host 127.0.0.1 → 200；Host localhost → 200；Host 192.168.2.10（真实 LAN IP）→ 403 HOST_NOT_ALLOWED；Host attacker.com → 403。

影响
share.mjs 打印的“局域网: http://LAN-IP:8787/v1”全部不可达，v0.3 的一键共享/托管路径实际不能用。修复 LAN Host 后又会让 B1 的管理 API 暴露给局域网，必须先修 B1 再放开。

最小修复
- host=0.0.0.0 时自动把本机非 internal 的 IPv4/IPv6 加入 allowedHosts（或 share.mjs 显式写入），仍拒绝 attacker.com。
- share.mjs 同时生成并设置随机 admin token，只打印给宿主；或强制管理 API 只允许 127.0.0.1。
- 启动日志明确打印“管理 API 仅本机 / 代理仅局域网”。

回归用例
- Host 为 LAN IP 的 /health 与 /v1/chat/completions 返回 200。
- Host attacker.com 仍 403。
- 从 LAN 访问 /admin/api/stats 需 token，无 token 403。

### 🔴 B4 发布闸门 npm run verify 必红：smoke 断言与 UI 文案脱节

位置
- scripts/smoke.mjs:76（要求 uiText.includes('接入指引') 且 includes('额度看板')）
- ui/index.html 实际导航文案为“快速接入”“额度与用量”
- package.json 的 verify = test + smoke + ui

触发
node scripts/smoke.mjs → 15 / 16，唯一失败“控制台首页返回 HTML（新版产品化控制台）”。

影响
任何按 README 执行 npm run verify 的人都会得到失败；发布证据不可复现，交付纪律不满足。

最小修复
把 smoke 的两个文案断言改为实际文案（或改成 data-page 数量/导航项语义断言），不要只改 UI 去迁就旧测试。回归：npm run verify 全绿。

### 🔴 B5 Gemini 入口流式工具调用参数静默丢失（协议数据丢失）

位置
- src/adapters/gemini.mjs:199（tool_start 只发 functionCall.name，args 恒为空对象）
- src/adapters/gemini.mjs:200（tool_delta 直接返回空串）
- 对比 src/adapters/gemini.mjs:166-167（parseStreamChunk 明明解析出了 args）

触发
OpenAI 客户端以 stream=true 请求 Gemini 上游，且模型返回 functionCall。客户端会收到 tool_start（名字对、参数空），随后没有参数增量。

影响
工具调用参数静默丢失，客户端可能执行空参数工具或报错；属于协议适配的数据丢失，不是界面问题。现有测试只覆盖非流式 OpenAI→Anthropic 工具调用，未覆盖 Gemini 流式工具。

最小修复
- tool_start 发 functionCall.name 后，tool_delta 发 functionCall.args 的增量（或按 Gemini 流式约定发完整 functionCall 分片）。
- 若协议不支持增量，聚合到 stop 时一次性发完整 args。
- 回归：OpenAI 入口 stream=true → Gemini mock 返回 functionCall，断言客户端收到完整 arguments。

## 2. 建议项（应修，不单独阻断）

### 🟡 S1 畸形 JSON 返回 500，应为 400
位置：src/server.mjs:694-714 等路由的 JSON.parse；统一 catch 在约 1021-1025。实测 POST /v1/chat/completions 与 /admin/api/keys 的坏 JSON 都返回 500。修复：封装 readJson(req,res)，parse 失败返回 400 + BAD_JSON；回归用例断言 400。

### 🟡 S2 readBody 无大小上限/超时
位置：src/server.mjs:66-73。任意网页可 POST 超大 body 触发内存耗尽。修复：限制 2 MB（可配置），超限 413，并设置读取超时；回归：Content-Length 超限与分块超限都 413。

### 🟡 S3 管理 token 走查询参数且非恒定时间比较
位置：src/server.mjs:727。?token= 会进入访问日志、Referer、浏览器历史；!== 有计时侧信道。修复：只收 x-admin-token，timingSafeEqual；回归：?token= 401。

### 🟡 S4 /admin/api/logs 的 limit 未校验
位置：src/server.mjs:733-735，ledger.mjs:65-68。limit=abc → 500 datatype mismatch；limit=-1 → SQLite 不限制，可拖全表。修复：Number.isInteger 且 1..500，否则 400；回归：abc/-1/0/501 全部 400 或夹紧。

### 🟡 S5 上游 Key 明文落盘、写配置非原子
位置：src/config.mjs:108-118（read-modify-write，无临时文件/rename），src/server.mjs:905-906。崩溃可能截断配置；明文 Key 会进备份/同步。修复：优先 apiKeyEnv；写临时文件后 rename；POSIX 下 0600；Windows 提示用户保护目录；回归：模拟写入失败不破坏旧配置。

### 🟡 S6 replay 复用当前 admin 请求的鉴权上下文
位置：src/server.mjs:760-766。auth 开启而管理请求未带虚拟 Key 时 replay 会 401；auth 关闭时任意网页可重放 body_preview（B1 修复后仍要防）。修复：replay 使用内部合成上下文或要求显式虚拟 Key；回归：auth 开启时 replay 200，未授权 401。

### 🟡 S7 CORS 暴露头写错，浏览器读不到智能路由头
位置：src/server.mjs:352 写成 x-omnigate-access-control-allow-expose-headers（无效头）；CORS 常量没有 access-control-expose-headers。修复：在 CORS 中加 access-control-expose-headers，列出 x-omnigate-decision/intent/tier/provider/upstream-model/request-id；回归：浏览器 fetch 能读 x-omnigate-decision。

### 🟡 S8 流式结束 metrics 固定 status=ok
位置：src/server.mjs:642。ledger 已区分 client_aborted/stream_error，metrics 仍记 ok，监控失真。修复：用与 ledger 相同的 status 标签；回归：中断流后 /metrics 出现 client_aborted。

### 🟡 S9 能力过滤为空时强制回退，可能把图片发给纯文本模型
位置：src/smart.mjs:143-147。全部候选能力不匹配时仍返回 rows，只标 risk=capability。图片请求发给无视觉模型会得到上游 400，用户体验差。修复：vision/tools 等硬能力无候选时返回明确 400/422 与可操作建议（接哪个平台），不要静默降级；回归：只有文本模型时图片请求 400，错误含“需要视觉模型”。

### 🟡 S10 路由器把 4xx 客户端错误计入平台熔断
位置：src/router.mjs:75-87；src/server.mjs:450 对所有失败调用 report(false)。用户连续发 3 个坏请求即可把平台熔断 30 秒。修复：401/403/429 计入，400/422 等请求错误不计入；回归：连续 3 个 400 不打开熔断。

### 🟡 S11 Anthropic thinking 流与请求格式不完整
位置：src/adapters/anthropic.mjs:70、133（reasoning → thinking 且 signature 为空），src/adapters/anthropic.mjs:239-240（reasoning_delta 直接写 thinking_delta，未先发 content_block_start thinking）。多轮 thinking 可能被上游拒绝，SSE 对客户端不合法。修复：保留/透传 signature；reasoning_delta 首次出现时先发 content_block_start；回归：Anthropic 入口 reasoning 流的 SSE 事件顺序符合规范。

### 🟡 S12 README/VERIFY/dist 仍是 v0.2
- README.md:14-15 仍写 dist/OmniGate-Setup-0.2.0.exe、0.2.0-portable.zip。
- README.md:100 写“接入指引”，README.md:343 写“额度看板”。
- README.md:310 写 58 个用例，实际 72；README.md:313 写 17 项 UI 渲染（仍准确）。
- README.md:318 指向 VERIFY.md，但 VERIFY.md 是 11-19 的 v0.2 证据。
- dist/ 只有 0.2.0 安装包与 portable，无 v0.3 产物。
修复：更新版本、文案、测试数、证据；重新构建 0.3.0 安装包或明确“源码运行，不提供安装包”。

### 🟡 S13 仓库无 LICENSE / THIRD_PARTY_NOTICES.md，且不是 git 仓库
原创性检查未发现复制，但 freepool.mjs:2 与 quota.mjs:2 明确写“参考/借鉴 dsh-model 免费池口径”，该项目为 MIT（Copyright (c) 2026 Ebony-Vinyl）。当前 grep 未命中逐字复制，但一旦后续真的复用代码，必须保留 MIT 版权与许可声明。修复：补 LICENSE（选择自研许可）、THIRD_PARTY_NOTICES.md（列出 dsh-model 与 MIT 文本）、在 README 加 clean-room 声明；建议 git init 保留提交历史作为原创过程证据。

### 🟡 S14 安全负向测试缺失
现有 72 个用例覆盖 Host 白名单与 admin token，但不覆盖：evil Origin、SSRF 私网地址、畸形 JSON 400、limit 非法值、Anthropic thinking 流、Gemini 流式工具参数。修复：为 B1/B2/B5/S1/S3/S4 各加一条回归用例；这些用例应成为 verify 的一部分。

## 3. 小问题（可选）

- 💭 src/server.mjs:590 的 encoderKey 是无用变量，删除。
- 💭 src/server.mjs:352 的头名本身也建议删除，改为 CORS 常量统一管理。
- 💭 src/adapters/gemini.mjs:43/143 用 Math.random/Date.now 生成 functionCall id，跨请求不可复现；建议用确定性 requestId + 序号。
- 💭 src/adapters/anthropic.mjs:123/156 把 cache_read + cache_creation + input 相加作为 usage.input，成本口径可能重复；建议分别记录并在 UI 说明。
- 💭 src/server.mjs 已 1098 行，管理路由与代理主流程可拆模块；当前可维护但继续增长会难审。
- 💭 UI 与后端 onboarding 四件套重复实现：ui/index.html 的 CLIENTS 常量（约 1008 行）与 renderClients（约 1506-1519）没有调用 /admin/api/clients；两套模板迟早漂移。建议 UI 改为拉取后端片段，或后端删除未用实现。

## 4. 证据摘录

管理 API（_review_probe.mjs）：
- adminStatsNoToken = 200；corsOrigin 为星号；preflight = 204，ACAO 为星号。
- malformedProxy = 500；malformedAdmin = 500。
- negativeLimit = 200 且 logs 为空；nanLimit = 500 “datatype mismatch”。
- addProvider 无鉴权 = 200，saved:true，persisted:true；配置文件出现明文 apiKey 为 sk-plaintext-probe。
- mintKey 无鉴权 = 200，签发 key_8ef6810cc712（示例，应作废）。

SSRF（_review_ssrf.mjs）：
- addStatus = 200；probe.ok = true；models 为 internal-secret-model；chat.detail 含 INTERNAL-SECRET。
- internalSeen 收到 GET /models 与 POST /chat/completions，Authorization: Bearer sk-internal。

LAN Host（_review_lan_host.mjs）：
- Host 127.0.0.1 → 200；Host localhost → 200；Host 192.168.2.10 → 403；Host attacker.com → 403。

测试：
- node test/suite.mjs → 72 / 72，exit 0。
- node scripts/smoke.mjs → 15 / 16，exit 1，失败项“控制台首页返回 HTML（新版产品化控制台）”。
- node scripts/ui-render.mjs → 17 / 17，exit 0。

## 5. 原创性审查

方法：
1. 原版 UI 提取件 _tmp_orig_ui.txt（137,063 chars，3 个 script block）与 omnigate/ui/index.html 对比。
2. 元素 id 交集：2 / 81（themeBtn、toast，均为通用命名）。
3. 4 字以上中文串交集：2 条（“保存失败”“删除失败”，均为通用提示）。
4. 字符三元组 containment 0.0513、Jaccard 0.0243；无 activation/license/renew/卡密/续费流程。
5. 原版 SVG path d 属性 0 条可提取，无法做 path 级对比；未发现 omnigate 内嵌原版图片/字体/base64 资源。
6. 源码为 JavaScript，原版为 Python/PyInstaller；docs 下 grep 无 Python 代码块（0 命中），只有模板行号引用与行为描述。
7. freepool/quota 注释称借鉴 MIT 的 dsh-model；grep 其源码关键符号无逐字命中。

结论：未发现逐字节复制原版代码/UI/资源的证据，现有 UI 与文案可视为独立实现。限制：本审查不能证明开发过程未接触反编译产物；需要开发者 clean-room 声明与来源记录。许可证缺口是真实风险：无 LICENSE、无 THIRD_PARTY_NOTICES；若后续借用 MIT 代码，必须保留版权与许可文本。

## 6. 正面观察

- UI 重写后 esc() 正确转义 & < > " '；抽查 53 处 innerHTML 均有转义或数值/常量，无 eval/new Function/onclick/onerror/javascript:，未发现 XSS sink。
- 安装包构建脚本 packaging/build-installer.mjs:46-63 只复制 catalog/guide/template，不复制 providers.json，并有真 Key 泄漏检查。
- v0.3 新增 smart/onboarding 模块有单元测试，Host 白名单 + CSP 已加入，说明安全基线在改善。
- 72 个用例全绿、17 项 UI 真机渲染全绿，说明主体功能可用（除上述阻断项）。

## 7. 未验证 / 不覆盖

- 未做真实第三方供应商端到端（只使用 mock 上游）；真实 Gemini/Anthropic 的 thinking/tool 流未验证。
- 未做 Windows 安装包 0.3.0 实际构建与安装验证；dist 仍是 0.2.0。
- 未做浏览器真实攻击页面复现（用脚本模拟 Origin/CORS，效果等价，但未在 Chrome 中点击）。
- 未审计 node:sqlite 原生模块供应链；零依赖是优点，但 Node 版本需固定。
- 未读取/分析原版二进制内部实现（仅用其他角色提供的 UI 提取件做相似性对比），不声称完成全量代码级原创性证明。

## 8. 放行条件（按顺序）

1. 修 B1 + B2：管理 API 同源/Token + SSRF 防护；用 evil Origin 与私网 baseUrl 回归。
2. 修 B3：share 模式 LAN Host 放行且管理 API 仍受保护；用 LAN IP 实测 /health 与 /admin 403。
3. 修 B5：Gemini 流式工具参数完整；加 OpenAI→Gemini 流式工具回归。
4. 修 B4 + S12：smoke 文案、README/VERIFY/版本/产物同步；npm run verify 全绿。
5. 补 S13：LICENSE、THIRD_PARTY_NOTICES、clean-room 声明。
6. 其余 🟡 可排到 v0.3.1，但 S1-S4 建议本轮一起修（都是小改动）。

## 9. 交接

- 给 Backend Architect：B1/B2/B3、S1-S8、S10；重点是管理 API 安全边界与 share 模式。
- 给 Frontend Developer：S9 的错误呈现、S7 的决策头展示、UI 与 onboarding 去重。
- 给 Technical Writer：S12 文档/证据/版本同步；S13 许可证与 clean-room 声明。
- 给 Performance Benchmarker：当前 72/72 与 17/17 可作为基线；修 B5 后补 Gemini 流式工具对齐用例。
- 需要产品/负责人确认：v0.3 是否宣称“支持 Gemini 流式工具调用”；若宣称，B5 必须阻断。
