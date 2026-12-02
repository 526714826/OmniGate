# OmniGate v0.3 功能对齐验证与性能基准报告（Task-7）

Status Final（快照 S6）· Author Performance Benchmarker · Date 2026-11-22 09:56 +08:00

被测快照 S6（共享工作区仍在被队友实时修改，以下哈希与结论只对这一刻负责）：

| 文件 | 大小 | mtime | SHA-256（前 16 位） |
|---|---|---|---|
| src/server.mjs | 51,036 B | 09:54:33 | ff54447368b9b092… |
| ui/index.html | 161,561 B | 09:55:34 | 17c9247af19b6146… |
| test/suite.mjs | 59,770 B | 09:54:52 | 7c042d6e668c03cb… |
| src/ledger.mjs | 6,010 B | 09:44:55 | 66ffe0512946a03f… |

> 说明：09:41–09:55 期间 server.mjs/ui/index.html/test/suite.mjs 至少变更 5 次（09:41→09:45→09:48→09:54→09:55）。本报告的性能数字与 UI 结论均在 S6 复测；旧轮次数据只用于说明波动，不作为验收依据。

---

## 1. Conclusion（结论先行）

1. 性能达标，且显著轻于原版：冷启动中位 132.4 ms（109.9–189.5 ms，5 次），空闲 RSS 63.4 MB、160 并发后 84.9 MB；单进程对比原版「主进程 88.9 MB + WebView2 子树 139.5 MB ≈ 228 MB」约为 1/3.6；安装包 34.4 MB 对比原版 100.8 MB 约为 1/2.9。代理热路径 p50 3.4 ms、p95 5.3 ms（mock 零延迟上游），160 并发 346 ms 墙钟、462.1 req/s、0 错误。
2. 智能路由后端已成形，但「可解释」只到 API/响应头，未到界面：rankSmart、/admin/api/explain、响应头 x-omnigate-decision/intent/tier/tokens-est、账本 route_json 均已实测可用；缺 PRD F3 要求的 x-omnigate-route-id、x-omnigate-strategy、x-omnigate-picked，且 UI 全文件 0 处调用 explain。
3. 傻瓜化只完成一半：3 步向导在「无 provider 且未跳过」时会自动打开（实测），但「仍然保存」路径会在探测失败后仍显示「已接入 X」，与 PRD AC-3「UI 谎称完成=P0」冲突；客户端接入卡 UI 硬编码 6 张、后端 /admin/api/clients 9 张、PRD 要求 10 张，三方不一致。
4. 功能覆盖：核心代理/协议/日志/额度可用；上下文卖点与路由页未交付：256k、1m、识图 三个模型名实测全部 404（原版把 256k/1m 当卖点，PRD F7 AC-4 亦要求）；无路由/别名 CRUD 界面（仅 API）。
5. 验收门未闭合：suite 09:50 为 69/72、09:53 复跑 72/72；smoke 稳定 15/16，失败项是断言仍找旧文案「接入指引/额度看板」，而 UI 已改为「快速接入/额度与用量」——属测试陈旧，非产品回归；但 CI 红直接阻塞「可构建可运行并附验证证据」的交付口径。
6. 原版性能只测到 warm 静态页/401：GET / p50 3.54 ms、p95 25.95 ms（n=30）、149,911 B；GET /v1/models 无 Key 401 p50 1.38 ms。原版冷启动、代理吞吐/延迟未测：单实例互斥导致第二实例立即退出，且不得关闭用户正在运行的原版（PID 15612）；未绕过授权/激活，未做动态调试。

---

## 2. 方法与可复现命令

环境：Windows 10/11 · Node v25.2.1 · 16 CPU · loopback · mock 上游零延迟。
独立端口 8911–8915 / 9211–9215，未触碰用户常驻的 8787（PID 15612）与原版安装目录。

```bash
cd <repo>
node test/suite.mjs            # 72 用例
node scripts/smoke.mjs         # 16 项冒烟
node scripts/ui-render.mjs     # 17 项渲染
node .tmp/align-bench.mjs      # 一次性测量器（非产品代码）：冷启动/端点分位/并发/流式/探针
node .tmp/probe3.mjs           # v0.3 端点：clients/diagnose/advice/onboarding/响应头
node .tmp/repro-t7.mjs         # 隔离复现 embeddings / client_aborted
```

原始输出：.tmp/align-bench-s5.log（S6 复跑同名脚本）、.tmp/probe3-final.log、.tmp/t7-suite-s6.log、.tmp/t7-smoke-s6.log、.tmp/t7-ui-s3.log、.tmp/t7-hash-s2.txt。
原版只读采样：.tmp/original-sample.mjs，输出 .tmp/original-sample.log；PowerShell Get-Process -Id 15612 取 RSS/Private/线程/句柄。

---

## 3. 性能基准对比

### 3.1 汇总表（S6，同一台机器、同一轮）

| 指标 | 原版「网关客户端-Pro」 | OmniGate v0.3 S6 | 比值/说明 |
|---|---|---|---|
| 冷启动到 /health 200 | 未测（单实例互斥；不得关闭用户实例） | 132.4 ms（中位；109.9/118.5/132.4/134.5/189.5，5 次） | 空 Node 进程基线中位 ≈99 ms → 应用初始化 ≈33 ms |
| 空闲 RSS | 88.9 MB（主进程）+ 139.5 MB（WebView2 子树）≈228 MB | 63.4 MB（单进程） | ≈1/3.6 |
| 压载后 RSS | 未测 | 84.9 MB（160 并发后） | 增量 21.5 MB |
| 安装体积 | exe 15.4 MB + _internal 85.4 MB ≈ 100.8 MB | 安装包 34.4 MB，portable zip 34.3 MB | ≈1/2.9 |
| 控制台 GET / | p50 3.54 / p95 25.95 / p99 96.9（n=30，149,911 B） | 单发 4.44 ms；200 样本 p50 1.51 / p95 2.94（160 KB 版本） | 内容与渲染方式不同，仅作量级参考 |
| 管理 API /overview | 未测（原版无对应公开端点） | p50 0.9 / p95 1.2 / p99 1.6 ms | n=150 |
| 非流式 chat 代理 | 未测（无授权 Key，不绕过） | p50 3.4 / p95 5.3 / p99 7.2 ms（n=150；mock 零延迟） | 纯网关开销 |
| 跨协议 Anthropic 上游 | 未测 | p50 2.7 / p95 4.4 / p99 9.0 ms（n=100） | 含 IR 翻译 |
| 流式 TTFB / 总时长 | 未测 | 2.3 / 3.5 ms；总 2.4 / 3.6 ms（n=30） | 30 流 |
| 160 并发（16×10） | 未测 | 墙钟 346 ms、462.1 req/s、0 错误；p50 21.1 / p95 40.9 / p99 50.8 ms | 最佳态；见 3.3 波动 |
| 账本 | 未测 | 410 行、平均 7 ms、DB 167,936 B；/metrics 19 行 | route_json 落库后可回放 |

PRD F3 AC-6「200 并发 p50 ≤65 ms」：在 160 并发下 p50 21.1 ms，通过；200 并发未直接压测，按线性外推有余量，但未验证，见 §6。

### 3.2 分位明细（S6，单位 ms）

| 端点 | n | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| GET /health | 300 | 0.7 | 1.1 | 1.7 | 2.6 |
| GET /v1/models | 300 | 0.6 | 0.9 | 1.5 | 1.9 |
| GET /admin/api/overview | 150 | 0.9 | 1.2 | 1.6 | 2.0 |
| GET /admin/api/logs?limit=50 | 150 | 0.6 | 0.8 | 0.9 | 1.8 |
| GET /admin/api/quota | 100 | 0.6 | 0.9 | 13.2 | 13.2 |
| POST /v1/chat/completions | 150 | 3.4 | 5.3 | 7.2 | 31.5 |
| POST 跨协议 | 100 | 2.7 | 4.4 | 9.0 | 9.0 |

### 3.3 波动与噪声（必须一起读）

- 同机并行跑队友的测试/构建时，同一套脚本曾测得冷启动 317–375 ms、160 并发 180.5 req/s（886 ms）、chat p50 7.0 ms；机器空闲时为 109.9–189.5 ms、462.1 req/s、3.4 ms。跨轮次差异约 2.5×，主要来自宿主争用，不是代码回退。
- 官方 bench（.tmp/bench-align-verify.log）384 请求 230.6 req/s、p50 66 / p95 188 / p99 215 ms，包含 mock 上游延迟与 96 个流式请求，不能与上表纯网关开销直接比。
- 因此验收应固定：①同一快照哈希；②机器空闲；③每项 ≥150 样本并报 p50/p95；④至少 3 轮取中位。单次数字不作为 SLA 证据。

---

## 4. 功能对齐矩阵

状态：✅ 通过（有实测）· ⚠️ 部分/有条件 · ❌ 缺失/失败 · N/A 明确放弃（PRD 已声明）

### 4.1 原版核心能力（行为规格口径，不比较代码）

| # | 原版能力 | OmniGate S6 | 证据 |
|---|---|---|---|
| 1 | 一键配置：选平台→粘 Key→探测→建路由 | ⚠️ 3 步向导可用，自动出现在 0 provider 时；探测含 /models + 1-token /chat/completions（probe.mjs:13,31）；但 force 路径谎称完成 | ui/index.html:2042,2062,2083；probe.mjs:13-45 |
| 2 | 云端预设/公告/更新 | N/A（PRD 明确改本地；announcement 端点 404 属设计取舍） | probe: /admin/api/announcement 404 |
| 3 | 路由组=别名，客户端填组名 | ⚠️ API CRUD 通过；无 UI 编辑器 | server.mjs:738-750；UI grep 无 alias 编辑 |
| 4 | 空路由组禁止保存 | 未验证（API 需 provider/model，空 candidates 预期 400，未实测） | 待补 |
| 5 | 输出模型聚合 | ✅ /v1/models 聚合别名+模型，带 meta | GET /v1/models |
| 6 | Provider CRUD/测试/删除 | ✅ 管理 API + 提供商页；测试走真实探测 | suite admin 用例；UI providers |
| 7 | verify-key 真实试聊 | ✅ 探测两步（列表+对话），非仅 Key 格式 | probe.mjs:13,31 |
| 8 | fetch-models 导入 | ✅ 探测返回模型并可保存 | suite 用例 |
| 9 | 客户端一键接入 | ⚠️ UI 6 卡（复制 BaseURL/Key/模型+步骤）；后端 9 卡；无首请求识别/WorkBuddy 同步 | ui:990-1009；probe3 clients=9 |
| 10 | 消耗统计 今日/7/30 + 明细 | ⚠️ 今日 KPI + 7/30 切换 + 趋势图；无「渠道·模型」明细表 | ui:658-661,809-821 |
| 11 | 调用日志/回放 | ✅ SQLite 全量 + 详情 + 重放 + 双条 diff | suite；ui:1762-1805 |
| 12 | 公告卡 | N/A（改本地健康条） | PRD 取舍 |
| 13 | 修改端口 | ❌ 仅配置/启动参数，UI 无 | grep 无 port 表单 |
| 14 | WorkBuddy 一键同步 | N/A（泛化为复制卡） | 11/19 结论 |
| 15 | 平台名归一/中文名 | ✅ catalog 17 家含名称/官网/额度 | config/catalog.json |
| 16 | 注册引导（免费额度） | ✅ 目录每项含注册链接；向导可选平台 | /admin/api/catalog |
| 17 | 协议/隐私首确认 | N/A（不做阻断弹窗） | PRD |
| 18 | 卡密激活/续费 | N/A（永不；合法边界） | — |
| 19 | 自动更新 | N/A（本版只留检查入口，未实现） | — |
| 20 | 开机自启 | N/A（本版放弃） | — |
| 21 | 每日 12:00 自动检测 | ⚠️ 仅手动 probe，无定时 | 无 scheduler |
| 22 | 256k / 1m 上下文卖点 | ❌ 404 | 探针：model_256k/1m 均 404 |
| 23 | 识图模型名 | ❌ 404（视觉能力路由本身可用） | 探针 model_shitu 404；bench-vis 200 |
| 24 | 中文错误翻译 | ✅ 诊断映射 + 下一步动作 | probe/diagnosis；UI diag |
| 25 | 空态带动作 | ✅ 各页空态含 CTA | ui 空态；ui-render 17/17 |
| 26 | 托盘/后台常驻 | N/A（未观察到原版托盘，不推测） | 反逆向报告 E3 |

### 4.2 PRD v0.3 功能/验收覆盖

| PRD | 要求 | 实测 | 判定 |
|---|---|---|---|
| F1 向导 | 3 步、真实 200 才算完成、三条路径、可跳过、失败诊断 | 3 步 ✅；探测真实 ✅；force 后仍「已接入」❌；无「从备份导入」路径 ❌；跳过仅 localStorage 标记、首页无「继续」入口 ❌ | ⚠️ |
| F2 客户端 | 10 卡、3 值复制、YAML/JSON 片段、首请求识别、90 天配方 | 6 卡（UI）/9 卡（API）；仅通用 JSON 复制；无首请求识别；无 verifiedAt | ❌ |
| F3 智能路由 | route-id/strategy/picked 头、解释面板、复杂度阈值、上下文硬过滤、legacy 开关 | 决策头部分 ✅、explain API ✅、legacy ✅、硬过滤 ✅（smart.mjs）；缺 3 个头、无面板、阈值与 PRD 不同（>16k vs >8k；<1200 vs <400） | ⚠️ |
| F4 体检 | ≥12 项、三件套、10 分钟缓存、可复制 | 10 项（probe3）、无 1-token/视觉/工具/流式/代理/时钟/磁盘；可复制有 | ⚠️ |
| F5 建议 | 基于真实数据给下一步 | API 空账本 0 条（合理）；UI 的 insight 是前端自造 6 条规则，未用 /advice | ⚠️ |
| F6 界面 | 视觉/骨架/空态/图表/响应式 | 7 页、主题切换、骨架、SVG 图表、空态动作；ui-render 17/17 | ✅ |
| F7 路由/别名 | CRUD UI、空组拦截、命中预览、256k/128k/1m 虚拟模型 | API CRUD ✅；UI ❌；虚拟模型 404 ❌；预览无 UI | ❌ |
| F8 直写客户端配置 | P2，默认关闭 | 未实现（符合本版范围） | N/A |
| F9 成本 | 三窗口+明细、未知价显示「未知」、省钱对照、USD/CNY 标注 | 今日/7/30 ✅；未知价按 0 计 ❌；无省钱对照 ❌ | ⚠️ |
| F10 环境自检 | 5 步 onboarding | 后端 5 步；UI 未接 | ⚠️ |

---

## 5. 已复现问题 / 潜在风险 / 未验证项（严格区分）

### 5.1 已复现（有命令与原始输出）

**P1-A 客户端接入三方不一致（UI 6 / API 9 / PRD 10）**
- 位置：ui/index.html:990-1009（硬编码数组，全文件 0 处 fetch /admin/api/clients）；src/onboarding.mjs 的 buildClients 返回 9 张（probe3-final.log）。
- 触发：后端新增/修改客户端配方；影响：UI 永远停在 6 张，用户拿不到 Cursor/Dify/通用卡；PRD F2 AC-1 直接不过。
- 验证：node .tmp/probe3.mjs 看 clients.count=9；再 grep UI 的 admin/api/clients 为 0。

**P1-B v0.3 后端四件套未接入 UI**
- 位置：/admin/api/{clients,onboarding,diagnose,advice,explain} 均实现；ui/index.html 对五个路径 grep 命中 0。体检抽屉是前端自建 10 条，不调用后端 diagnose；概览「运行洞察」是前端 6 条规则，不调用 advice；日志详情不展示 route_json。
- 触发：用户从界面操作；影响：F3 解释面板、F4 体检、F5 建议、F2 配方在 UI 上等于未交付。
- 验证：同 grep；对比 /admin/api/explain 返回与日志详情字段。

**P1-C 上下文虚拟模型缺失（256k/1m/识图 全 404）**
- 位置：/v1/models 只列显式别名与 provider.models；无上下文别名合成。
- 触发：客户端 model 填 256k/1m/识图（原版教程写法）；影响：核心卖点失效，迁移用户第一步就 404。
- 验证：align-bench featureProbes.model_256k/1m/shitu 全 404；带 image_url 的 bench-vis 200 说明视觉能力本身可用。

**P1-D 未知定价按 0 展示（违反诚实性 AC）**
- 位置：src/server.mjs:538 cost = tokens * (p.pricing?.input ?? 0)；overview/usage 直接汇总 cost；UI kpiCost 显示 ¥0.00。
- 触发：添加无 pricing 的自定义 provider 并请求一次；影响：用户以为免费，smart 的 cost 策略也会误判。
- 验证：建 provider 不填 pricing → 发 1 请求 → overview.today.cost=0、UI ¥0.00；PRD F9 AC-2 要求「未知」+「N 次未计价」。

**P1-E 路由解释头不完整/跨域不可读**
- 位置：src/server.mjs:346-352 只设 decision/intent/tier/tokens；缺 x-omnigate-route-id/strategy/picked（PRD F3 AC-1）；x-omnigate-access-control-allow-expose-headers 不是标准 Access-Control-Expose-Headers，浏览器跨域读不到。
- 触发：浏览器客户端跨域调用；影响：F3「可解释」在真实 Web 客户端不可见。
- 验证：probe3 headers 实测；curl -i 看无标准 expose 头。

**P2-A CI 红：smoke 15/16、suite 曾 69/72（测试陈旧+时序）**
- 位置：scripts/smoke.mjs:76 断言含「接入指引」「额度看板」；UI 已无这两个词（grep=0）。suite 控制台用例同样断言旧文案；09:50 那次还出现 client_aborted 未落库、embeddings 502，但隔离复现 .tmp/repro-t7.mjs 两项均通过（embeddings 200、client_aborted 正确），09:53 整套 72/72。
- 触发：CI/验收；影响：无法出「全绿」证据；不能据此判定产品回归，但必须清零。
- 验证：连续跑 suite 2 次、smoke 1 次；失败项文本见 .tmp/t7-suite-s6.log、.tmp/t7-smoke-s6.log。

**P2-B 向导 force 路径谎称「已接入」**
- 位置：ui/index.html:2062 force 时 test:false，成功即 state.wizard.step=3；2042 固定文案「已接入 X」，2083 toast 同。
- 触发：无效 Key → 测试失败 → 点「仍然保存」；影响：与 PRD AC-3 冲突（探测失败却声称完成）。
- 验证：填错误 Key，走 force，观察第 3 步标题。

**P2-C 向导第 3 步测试硬编码 sk-local**
- 位置：ui/index.html:2108；触发：用户开启鉴权后测试；影响：有效 Key 也 401，误报失败。
- 验证：settings.auth.enabled=true 后用向导测试。

**P2-D 曾出现 write-after-end 崩溃（已在 S6 加守卫）**
- 位置：src/server.mjs:452 旧代码 catch 中无条件 res.write；09:47 两次 ERR_STREAM_WRITE_AFTER_END 使进程退出（suite/smoke 同时崩）。S6 已改为 if (!res.writableEnded && !res.destroyed)（:455），复跑不再崩。
- 影响：流式上游异常时旧版会整进程退出；验证：构造「响应已 end 后上游再抛错」用例，断言进程存活且返回一条 stream_error。

### 5.2 潜在风险（有触发条件，尚未复现为缺陷）

| 风险 | 位置 | 触发 | 影响 | 验证方法 |
|---|---|---|---|---|
| 复杂度阈值与 PRD 不一致导致分档争议 | src/smart.mjs:76-92（>16k heavy、<1200 light） vs PRD F3 AC-3（>8k hard、<400 simple） | 4k–8k 带工具请求 | 本应 heavy 的请求被判 standard，选到弱模型 | 构造 5k tokens+tools，断言 tier=heavy；与 PRD 对齐 |
| 上下文估算误差导致 400 | smart.mjs estimateTokens（CJK×1.15、图片×900） | 长中文/多图 | 估少 → 撞上游 context_length | 用真实长文对 262k 模型压边界，比对 usage |
| 缓存键含 system/工具导致命中偏差 | cache.mjs | 同 prompt 不同 system | 语义缓存返回旧答案 | 构造同 user 不同 system，断言不命中 |
| UI 快速变更导致本报告结论过期 | ui/index.html 每小时级变更 | 交付前未冻结 | 验收时功能已不同 | 以 SHA-256 冻结；复跑 probe3 |
| 宿主争用导致性能结论漂移 | 测量环境 | 队友并行跑测 | 2.5× 波动，误判回退 | 空闲复测 3 轮取中位，报 CI |
| 原版对比不公平（WebView2 vs 浏览器） | 原版架构 | 直接比 RSS | 低估/高估差异 | 同时报主进程与进程树，注明口径 |

### 5.3 未验证（明确声明，不编造）

- 原版冷启动：单实例互斥，第二实例立即退出不监听；未关闭用户实例，故无数据。
- 原版代理吞吐/延迟：无授权 Key，未调用 /v1/chat/completions；未绕过 license。
- 200 并发 SLA：只压到 160；PRD 的 200 并发 p50≤65ms 未直接验证（160 时 21.1 ms）。
- 24h endurance / 内存泄漏：未跑长稳。
- 真实上游（非 mock）延迟：全部性能数字为零延迟 mock，不含公网 RTT。
- UI 视觉还原度：无截图对比评分；仅 ui-render 17/17 结构断言。
- 空别名组拦截、端口修改 UI：未实测。

---

## 6. 优化建议（按落地成本）

### S（≤0.5 人日，先做，直接清验收门）
1. 修测试陈旧断言：smoke:76 与 suite 控制台用例改为稳定 id/新文案（快速接入、额度与用量），或加 data-testid。回归：suite 连跑 2 次 72/72、smoke 16/16。
2. 向导诚实态：记录 verified；force 保存后第 3 步标题「已保存（未验证）」+ 橙色提示 + 「立即验证」按钮，禁止「已接入」。回归：错误 Key→force→断言出现「未验证」。
3. UI 客户端卡改为读 /admin/api/clients：后端补 Cursor/Dify/通用 3 张到 10 张；UI 按 API 渲染，杜绝双源。回归：probe clients=10 且 UI 卡数=10。
4. 补标准 Access-Control-Expose-Headers 并加 route-id/strategy/picked 三个头（可从 decision 派生）。回归：跨域 fetch 能读到头。
5. 未知定价：pricing 缺失时 cost 记 null + unpriced 计数，UI 显示「未知」；回归：无价 provider 一次请求后显示未知且计数=1。

### M（≤2 人日，补齐 PRD 核心承诺）
6. 上下文虚拟模型：按 contextLimit 合成 256k/128k/1m 别名（候选过滤 ctx≥est×1.2+maxOut），识图别名走 vision 能力。回归：三个 model 名 chat 200，且 explain 显示过滤原因。
7. 接四件套到 UI：体检抽屉调 /diagnose（扩到 ≥12 项：1-token 对话、视觉、工具、流式、代理/DNS、时钟、磁盘）；日志详情调 route_json 渲染候选表/分差/结论；概览调 /advice。
8. F9 明细表：今日/7/30 + 渠道·模型明细 + 未计价次数 + 省钱对照（标注假设）。
9. F7 路由页：别名 CRUD + 空组拦截 + 保存前 explain 预览。

### L（≤5 人日，体验与规模化）
10. 首请求识别（UA 白名单+10 分钟窗口+手动纠正）、客户端配方 verifiedAt/90 天徽标。
11. 200 并发 + 24h endurance + 真实上游 1 家 smoke，纳入 CI 夜间任务，产出 p50/p95 趋势。
12. 冷启动与 RSS 预算门禁（例如 <500 ms、<120 MB），随安装包构建自动跑。

---

## 7. 验收与回归清单（建议直接作为 task 完成条件）

- [ ] node test/suite.mjs 连续 2 次 72/72；node scripts/smoke.mjs 16/16；node scripts/ui-render.mjs 17/17。
- [ ] node .tmp/probe3.mjs：clients ≥10、diagnose ≥12、headers 含 route-id/strategy/picked、标准 expose 头。
- [ ] 三个模型名 256k/1m/识图 chat 200；explain 可见过滤/选中理由。
- [ ] 错误 Key→force→界面出现「未验证」且不出现「已接入」；日志有一条未验证记录。
- [ ] 无 pricing provider 请求后 UI 显示「未知」+ 未计价计数。
- [ ] 空闲机 160/200 并发各 3 轮：p50≤65 ms、0 错误、RSS<120 MB；冷启动 <500 ms。
- [ ] 以上全部附原始日志与快照 SHA-256。

---

## 8. Handoff（给其他角色）

1. Frontend：接 /clients、/diagnose、/advice、/explain；卡数 6→10；force 文案；测试页硬编码 Key。
2. Backend：上下文别名、pricing 未知、route-id/strategy/picked + 标准 expose 头；F4 检查项扩到 ≥12。
3. PM：确认 F2 是 10 卡还是 6 卡（当前 PRD/实现冲突）；F4 12 项是否本版必须；确认 256k/1m 是否 v0.3 承诺。
4. Code Reviewer：本报告只引用行为与文件行号，未复制原版代码/资源；clean-room 边界不受影响。
5. Technical Writer：把 §3/§4/§7 合并进 VERIFY.md，标注「S6 哈希 + mock 零延迟 + 原版冷启动未测」。
6. Lead：以 §7 作为 task-7 之后的合并门；当前不建议宣称「功能对齐完成」，建议表述为「核心代理与性能达标，引导/接入 UI 与上下文卖点待补，CI 断言待修」。

---

*本报告所有「已复现」均可用 §2 命令重跑；所有「未验证」均未用推测填充。原版仅做静态观察与只读 HTTP 采样，未破解、未绕过授权。*