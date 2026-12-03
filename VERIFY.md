# VERIFY — Gate33 自验报告

> ⚠️ **读之前先看这里**：本文件是**按版本倒序**堆积的历史自验记录，越靠前越新。
> **当前版本的权威结论 = 第 1 个「## 0.」段落**；往下都是历史归档，标题里的日期才是它的版本。
> 想知道**现在**跑的是哪个版本，请以 `package.json` 与 `/api/version` 为准，不要从本文档推断。


生成时间：2026-11-19（v0.2 基线）/ 2026-11-22（v0.3.0 / v0.3.1 / v0.3.2）/ 2026-11-23（v0.4 / v0.5 / v0.6 / v0.7）/ 2026-11-24（v0.8 / v0.8.1 / v0.8.2 / v0.9.0）/ 2026-11-25（v0.9.1 / v0.9.2）
环境：Windows，Node v25.2.1，零第三方依赖
目录：`<repo>`

---

## 0. v0.9.2 结论（2026-11-25，最新）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **94/94 通过** | node test/suite.mjs | 新增 OpenCode 种子断言：baseUrl、`meta.style=opencode-free`、`probeChat=true`、`authorization: Bearer public`、tools 四件套、session/request 形态；Kilo 断言扩到 `openrouter/free`、`seedRev=3` |
| 冒烟 / 控制台 | **16/16、26/26、8/8** | node scripts/smoke.mjs / ui-render / ui-edit | 全部 exit 0 |
| 真机版本 | **0.9.2** | GET http://127.0.0.1:8787/api/version | `{"version":"0.9.2"}`（当前 PID 31464，watchdog 19724） |
| 健康检查 | ok / db=ok | GET /healthz | `{"ok":true,"version":"0.9.2","providers":10,"freeNodes":8,"db":"ok"}` |
| OpenCode Zen | 已接入 / 当前 down | GET /api/free-nodes | `opencode-free status=down detail="chat HTTP 429"`，11 个 0 价模型（含 big-pickle）；`/models` 200 但 chat 429，探活未误判为可用 |
| Kilo 扩容 | 10 个免费模型 | POST /v1/chat/completions | `baidu/ernie-5.5-flash-preview:free` 1605ms、`openrouter/free` 849ms、`nvidia/nemotron-3.5-lightning:free` 632ms，均 200；头 `provider=kilo`、`upstream=<请求模型>`、无 model-fallback |
| 免费节点总览 | 13 内置 / 30 收录 / 8 可用 | GET /api/free-nodes + /api/providers | providers 10（modelscope、sensenova + 8 个公网 keyless）；LLM7 曾 timeout，本轮已恢复 |
| 不静默换模型 | 503 + 明确头 | POST /v1/chat/completions | `model=big-pickle` → 503 `FREE_NODE_UNAVAILABLE`、`x-omnigate-free-node=opencode-free`、`x-omnigate-free-node-status=down`；`model=gpt-4o` → 200、`x-omnigate-model-fallback=auto`（需 Key 节点不参与判定） |
| 指纹隔离 | 仅 opencode-free 生效 | src/freenodes.mjs | `applyFreeNodeHeaders` / `applyFreeNodeBody` 都用 `freeStyle==='opencode-free'` 守卫，其他 provider 字节级不变 |

诚实边界：OpenCode 免费池按出口限流，当前 429；接入的是协议与探活，不是额度。公网 keyless 节点有 RPM / 日限 / 容量限制，随时可能 429 或超时；LLM7 本轮即 timeout 未并入，网关只保证“不可用就跳过”，不保证长期可用。

## 0.2 v0.9.1 结论（2026-11-25）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **93/93 通过** | node test/suite.mjs | 新增「内置种子覆盖 BlockRun/Vireonix/ch.at 与刷新后的 Kilo 免费模型」静态断言；原有 free-nodes 三用例仍通过 |
| 冒烟 / 控制台 | **16/16、26/26、8/8** | node scripts/smoke.mjs / ui-render / ui-edit | 全部 exit 0 |
| 真机版本 | **0.9.1** | GET http://127.0.0.1:8787/api/version | `{"version":"0.9.1"}`（当前 PID 29812，watchdog 19724） |
| 健康检查 | ok / db=ok | GET /healthz | `{"ok":true,"version":"0.9.1","uptime":12,"providers":10,"freeNodes":8,"db":"ok"}` |
| 免费节点扩容 | 12 内置 / 29 收录 / **8 可用** | GET /api/free-nodes + /api/providers | 新增 blockrun、vireonix、chat-at；8 个公网 keyless 为 pollinations、llm7、ovh-ai、ovh-vision、kilo、blockrun、vireonix、chat-at |
| BlockRun 三模型 | 200 | POST /v1/chat/completions | `nvidia/nemotron-3.5-lightning` 1863ms、`nvidia/nemotron-3.5-bolt` 1734ms、`poolside/laguna-xs-2.1` 484ms；头 `provider=blockrun` |
| Vireonix / ch.at | 200 | POST /v1/chat/completions | `vireonix/auto` 1779ms、`chat-at/auto` 1687ms；头 `provider=vireonix` / `provider=chat-at` |
| Kilo 六模型 | 200 | POST /v1/chat/completions | kilo-auto/free、reflection/beam-free、lightning:free、super-vl:free、ultra-550b-a55b:free、ernie-5.5-flash-preview:free 均返回内容 OK |
| 流式 | 200 / 376B SSE | POST stream=true，model=vireonix/auto | `content-type: text/event-stream`，首块 `data: {...,"delta":{"content":"OK"}}`，完整结束 |
| 启动自动合并 | providers 2 → 10 | 重启后 GET /healthz | 启动探活约 12s 内并入 8 个免费节点；无需手动刷新，`openai-fast` 不再静默回落 |
| 发现目录 | +3 条 | src/discovery.mjs | DISCOVERY_CATALOG 增加 BlockRun、Vireonix、ch.at，source=`catalog:github-keyless` |

诚实边界：公网 keyless 节点有 RPM / 日限 / 容量限制，随时可能 429 或失效；网关只保证不可用就跳过，不保证长期可用。OpenCode 的 11 个 `-free` 模型普通请求 429（要求官方客户端指纹），未接入；AIHorde 是异步任务协议，也不是 OpenAI 同步 chat，未接入。

## 0.1 v0.9 结论（2026-11-24）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **92/92 通过** | node test/suite.mjs | 全网发现用例覆盖：免 Key 节点直接启用、401 端点禁用收录、响应无 apiKey、补 Key 后探活 ok 并进入 /v1/models |
| 冒烟 / 控制台 | **16/16、26/26、8/8** | node scripts/smoke.mjs / ui-render / ui-edit | 全部 exit 0；settings 页断言新增 `stFreeDiscoverNeedsKey` |
| 真机版本 | **0.9.0** | GET http://127.0.0.1:8787/api/version | `{"version":"0.9.0"}`（当时 PID 29348，watchdog 19724） |
| 健康检查 | ok / db=ok | GET /healthz | `{"ok":true,"version":"0.9.0","uptime":815,"providers":2,"freeNodes":4,"db":"ok"}` |
| 存活探针 | ok | GET /livez | `{"ok":true,"uptime":815,"version":"0.9.0"}` |
| 免费节点启动合并 | providers 6 / models 77 | GET /healthz + /v1/models + chat | 启动探活后 `providers:6`；`openai-fast` 在模型列表；chat 头 `provider=pollinations`、`upstream=openai-fast`、无 `model-fallback` |
| 进程守护 | 7s 自动拉起 | Stop-Process 服务 PID 27616 | watchdog 日志 `服务退出 code=1` → `将在 1500ms 后重启` → `启动服务`；新 PID 26724，watchdog 19724 不变 |
| 全网发现 | 200 / **9884ms** | POST /api/free-nodes/discover，maxProbe=24 | 候选 75、探测 24、新增 17（全部 needsKey 禁用）、down 7；6/6 来源成功（内置 43、raw 30、jsDelivr 30、Bing 18/16/18/18） |
| 发现结果落库 | 26 节点 / 17 待补 Key | GET /api/free-nodes | 9 内置（发现时 4 可用，刷新后 5）+ 17 需 Key；`enabledNeed=0`；`hasLeak=false`（无 apiKey 字段） |
| 路由隔离 | 需 Key 节点未并入 | GET /v1/models、/admin/api/providers | 74 个模型、6 个 provider；无 `web-*` 需 Key 节点，禁用节点不参与路由 |
| 周期探活跳过 | 17 个 skipped / 4365ms | POST /api/free-nodes/refresh（force） | `nodes=26`、`skipped=17`、`skipReasons=["needs-key"]`；只探测 5 个可用与 4 个 down，不再每轮白打 17 个 401 |
| auto/bench 回归 | 200 / 1709ms | POST /v1/chat/completions，model=auto/bench | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、`strategy=benchmark`、candidates=60、finish=stop、content=PONG |
| 补 Key 流程 | 契约覆盖 | suite（mock /secure/v1） | PUT apiKey → probe → status ok/models=secure-gpt → PUT enabled → chat 200 provider=节点 id |

根因、来源、SSRF 与补 Key 流程详见 [docs/DISCOVERY-v0.9.md](docs/DISCOVERY-v0.9.md)。

## 0.1 v0.8.2 结论（2026-11-24）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **91/91 通过** | node test/suite.mjs | routing 用例新增：21k prompt 返回 200 且候选数 > 0；图片请求命中视觉平台（`mockoa/mockan/mockgm`） |
| 冒烟 / 控制台 | **16/16、26/26、8/8** | node scripts/smoke.mjs / ui-render / ui-edit | 全部 exit 0 |
| 真机版本 | **0.8.2** | GET http://127.0.0.1:8787/api/version | `{"version":"0.8.2"}`（PID 34676） |
| 长上下文 25k | 200 / 2207ms | POST /v1/chat/completions，`长`.repeat(25000)，max_tokens=8 | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、cand=56；旧实现 404 `NO_CANDIDATE`（另一次同构建实测 200 / 6135ms 落到 `ovh-ai/gpt-oss-120b`、prompt_tokens=25067） |
| 长上下文 80k | 200 / 8278ms | 同上，`长`.repeat(80000)，max_tokens=8 | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、cand=21、prompt_tokens=40127 |
| 视觉请求 | 200 / 925ms | POST 图片 data URI，model=auto/bench | `provider=ovh-vision`、`upstream=Qwen2.5-VL-72B-Instruct`、cand=3，内容 `Gray`；旧实现 422（更早 404） |
| 免费节点 | 4/9 可用 | GET /api/free-nodes | 新增 `ovh-vision`（capabilities `text|vision`）；pollinations/llm7/ovh-ai/ovh-vision 稳定，本机 4 个与 `kilo` 时好时坏，down 属预期 |

根因与修复详见 [docs/AUTO-BENCH-v0.8.1.md](docs/AUTO-BENCH-v0.8.1.md) 的 v0.8.2 补充节。

## 0.2 v0.8.1 结论（2026-11-24）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **91/91 通过** | node test/suite.mjs | routing 用例：3 个高分故障平台（99/98/97）故意 500，`auto/bench` 仍落到可用平台 `mock-best`（95）；旧实现第 3 个候选就 502 |
| 冒烟 / 控制台 | **16/16、26/26、8/8** | node scripts/smoke.mjs / ui-render / ui-edit | 全部 exit 0；排行榜状态文案不破坏现有断言 |
| 真机版本 | **0.8.1** | GET http://127.0.0.1:8787/api/version | `{"version":"0.8.1"}`（PID 7696） |
| 启动自动抓榜（空库路径） | 106 条 / 1739ms | DELETE 榜单 → 重启 → GET /api/leaderboard | `status.lastResult={reason:'startup', source:'openrouter/artificial-analysis', count:106, durationMs:1739}`；有缓存且未过 TTL 时直接复用，不重复抓 |
| auto/bench 非流式 | 200 / 5388ms / 57 个候选 | POST /v1/chat/completions，model=auto/bench | `x-omnigate-provider=ovh-ai`、`upstream=gpt-oss-120b`、`strategy=benchmark`，内容与请求一致 |
| auto/bench 流式 | 200 / 3882ms / 3 chunks / `[DONE]` | 同上 stream=true | `x-omnigate-provider=sensenova`、`x-omnigate-upstream-model=sensenova-6.8-flash-lite`、`strategy=benchmark`；SSE 完整结束，内容 `PONG` |
| 免费节点 | 4/8 可用 | GET /api/free-nodes | 启动探活 7005ms，interval=15；pollinations/llm7/ovh-ai 等可用，本机节点 down 属预期 |
| 额度限制 | 榜首会动态变化 | 上游实测 | modelscope 403「魔粒限制」、sensenova 429「token plan entitlement exhausted」；自动档落到当前可用最高分节点，不保证始终用榜首 |

根因与策略详见 [docs/AUTO-BENCH-v0.8.1.md](docs/AUTO-BENCH-v0.8.1.md)。

## 0. v0.8 结论（2026-11-24）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **91/91 通过** | node test/suite.mjs | 新增用例覆盖：intervalMin=30 持久化并安排调度→0 clamp 到 1→weight 9 映射 priority 10、weight 2→80、99→clamp 10→预设目录≥15 家且 groq 有 baseUrl/quota→缺 Key 400→未知预设 404 |
| 控制台渲染 | **26/26 通过** | node scripts/ui-render.mjs | settings 页断言 stFreeOn、stFreeEvery、stFreePreset、data-free-weight、stFreeBody 含 pollinations |
| 控制台编辑 | 8/8 通过 | node scripts/ui-edit.mjs | 供应商编辑态、留空保留 Key、响应不泄露明文未回归 |
| 管理面 | 102 条路由 / 29 分组 | node scripts/gen-api-docs.mjs | 新增 GET /free-nodes/presets；契约落 docs/API-v0.8.md |
| 真机版本 | 0.8.0 | GET http://127.0.0.1:8787/api/version | `{"version":"0.8.0"}`（PID 28900，启动探活 4/8 可用） |
| 周期探活 | 1 分钟档实测触发 | PUT intervalMin=1 → 等待 75s → GET /api/free-nodes | `lastProbe.reason=timer`、at 前进、durationMs=3557、merged=4；随后恢复 15 分钟，nextProbe 顺延 |
| 免登录对话 | 200 | POST /v1/chat/completions（无 Key） | `openai-fast` → pollinations 200；`gpt-oss-120b` → ovh-ai 200 且内容 PONG；`/v1/models` 含 openai-fast/gpt-oss:20b/codestral-latest/gpt-oss-120b |
| 权重迁移 | 老节点补 5/6/4 等权重 | 重启后 GET /api/free-nodes | pollinations 5、ovh-ai 6、llm7 4、kilo 3、本机 8–10；v0.7 旧行由 seedRev 迁移 |
| LLM7 模型修正 | 仅 2 个匿名模型可用 | 直连 llm7 实测 | `gpt-oss:20b`、`codestral-latest` 200；其余 400 model_unavailable；免费 token 额度耗尽时 429 quota 1h，网关自动冷却 |

## 0. v0.7 结论（2026-11-23）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **90/90 通过** | node test/suite.mjs | 新增 free-nodes 用例：PUT 开启→POST 添加并探活 ok→/v1/models 出现 free-gpt→chat 200 且 provider=mockfree→DELETE 后消失→关闭开关 |
| 控制台渲染 | **26/26 通过** | node scripts/ui-render.mjs | settings 页同时含 stFreeOn、stFreeBody 与 pollinations；卡片由第三段内联脚本注入 |
| 真机免费推理 | 200 + PONG | curl 127.0.0.1:8787/v1/chat/completions | `model=openai-fast` 无 Key；响应头 x-omnigate-provider=pollinations、x-omnigate-upstream-model=openai-fast |
| 启动探活 | 1/5 可用 | 8787 启动日志 | 「免费节点探活: 1/5 可用，已并入 1 个」：pollinations ok，本机 Ollama/LM Studio/Jan/llama.cpp 未安装 |
| 管理面 | 8 条免费节点路由 / 全局 101 条 29 分组 | npm run docs:api | 契约重新生成，含 GET/PUT settings、refresh、CRUD、probe |

## 0. v0.6 结论（2026-11-23）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **89/89 通过** | node test/suite.mjs | 新增「模型偏好优先于评测分，排行榜可手动导入并影响 auto」：偏好命中本地模型、auto/prefer 落到 mockan、auto/bench 按 90 分落到 mockan、改偏好后落到 mockgm、DELETE 清理 |
| 冒烟 | **16/16 通过** | node scripts/smoke.mjs | 启动、健康、鉴权、模型列表 |
| 控制台渲染 | **26/26 通过** | node scripts/ui-render.mjs | 路由页断言偏好行与榜单分数 42.0 同时存在；先 PUT 偏好、再手动导入榜单 |
| 评测抓取 | 106 条有效评测 | 内存库 probe | OpenRouter 返回 477 个模型，带 Artificial Analysis 指标的 106 条；DeepSeek-V4.1-Flash-1017 匹配 32.6 |

## 0. v0.5.1 结论（2026-11-23）

| 项目 | 结果 | 命令 | 证据 |
| --- | --- | --- | --- |
| 单元/契约 | **88/88 通过** | node test/suite.mjs | 含未知模型 auto 回落与严格 404、`/v1/responses` 回落 |
| 冒烟 | **16/16 通过** | node scripts/smoke.mjs | 启动、健康、鉴权、模型列表 |
| 控制台渲染 | **26/26 通过** | node scripts/ui-render.mjs | 路由页含 rtUnknownModel 下拉并读到配置值 |
| 线上实测 | 200 + `x-omnigate-model-fallback: auto` | curl 127.0.0.1:8787 | `/v1/chat/completions`、`/v1/responses`、流式 chat 各一次；流式收到 `data: {\"delta\":{\"content\":\"收到\"}}` |

## 0. v0.5 结论（2026-11-23）

| 套件 | 结果 | 命令 | 证据 |
|---|---|---|---|
| 单元 + 端到端 | **87 / 87 通过** | node test/suite.mjs | 新增 3 例：auto 档位在 /v1/models 与管理面可见；model=auto 自动挑选上游且策略可被请求头覆盖；守卫的模型黑名单、输入规则、PII 脱敏与关闭恢复 |
| 进程级冒烟 | **16 / 16 通过** | node scripts/smoke.mjs | 导航与健康检查保持 |
| 控制台真机渲染 | **26 / 26 通过** | node scripts/ui-render.mjs | routing 页断言出现 auto/fast 与「二选一」；settings 页断言守卫卡片在位且健康为运行正常 |
| 管理面契约 | **88 条路由 / 26 分组** | npm run docs:api | docs/API-v0.5.md |
| 路由策略 | 16 种策略 + 8 个 auto 档位 | suite + /api/routing | auto 请求回传 x-omnigate-provider / x-omnigate-strategy；请求头覆盖生效 |
| 内容守卫 | 模型黑名单 403、输入规则 403、PII 脱敏 200 且回传 x-omnigate-redactions、关闭后恢复 | suite | 4 个断言全过 |

## 0. v0.4 结论（2026-11-23）

| 套件 | 结果 | 命令 | 证据 |
|---|---|---|---|
| 单元 + 端到端 | **84 / 84 通过** | node test/suite.mjs | 新增 v0.4 用例：模型卡/Responses/Completions/usage/countTokens/Ollama/MCP/search 501/rerank/管理面/备份+压缩/URL 令牌/attempts 回放；导航断言更新为 10 页 |
| 进程级冒烟 | **16 / 16 通过** | node scripts/smoke.mjs | 控制台导航断言同步 v0.4 |
| 控制台真机渲染 | **26 / 26 通过** | node scripts/ui-render.mjs | models/routing/analytics/settings 四页断言动态数据已填充，不只验控件 |
| 管理面契约 | **86 条路由 / 25 分组** | npm run docs:api | 由 src/adminapi.mjs 路由表生成 docs/API-v0.4.md |
| 修复 | 旧 /admin/api/* 上的 v0.4 端点 404 → 回落同一契约后 200；store.groupBy('key_id_ext') 500 → 白名单放行后分析页可加载 | suite + ui-render | 设置页由「检查中…」变「运行正常」；分析页渲染 ui-auto 3 次 |
| 硬化 | 请求体 25 MB 上限与 413；端口占用自动 +1 回退；控制台注入 admin token；后退键恢复 | suite + 端口实测 | 先占 8787，launcher 自动改用 8788 并通过健康检查 |

## 0. v0.3.2 结论（2026-11-22，历史段落 · 非最新）

| 套件 | 结果 | 命令 | 证据 |
|---|---|---|---|
| 单元 + 端到端 | **75 / 75 通过** | `node test/suite.mjs` | 含新增「同 ID 更新且 apiKey 为空 → 保留原 Key、模型写回、响应不泄露 Key」，以及显式新 Key 覆盖用例 |
| 进程级冒烟 | **16 / 16 通过** | `node scripts/smoke.mjs` | 真实 spawn mock+网关 + 桌面启动器 |
| 控制台真机渲染 | **17 / 17 通过** | `node scripts/ui-render.mjs` | 无头 Edge 执行页面 JS；供应商行断言 `data-pedit`/`data-ptest`/`data-pdel` 三按钮在位 |
| 控制台真实交互 | **8 / 8 通过** | `node scripts/ui-edit.mjs` | CDP 驱动 Edge：点编辑→回填 URL/模型/Key 留空→只读与取消按钮→改模型保存→API 与配置文件复核 Key 未变、列表不回显 Key |
| 合计 | **116 例全绿，exit 0** | `npm run verify` | 本次实测 |
| 并发压测 | **PASS（正确性）**：两轮 288 请求分别为 206.3 req/s（p50 76ms/p95 167/p99 188）与 427.3 req/s（p50 34ms/p95 100/p99 121）；均 0 错误、账本 384/384 一致；流式 96 请求 0 错误 | `node scripts/bench.mjs` | 首轮受宿主争用影响；PRD p50≤65ms 在第二轮达标，**不把单次数字当 SLA** |
| 编辑修复 | 空 Key 更新请求：配置中 Key 仍为原值，响应无 Key 字段；显式新 Key 更新：配置变为新值；控制台点编辑可回填、保存后列表即时刷新 | suite + ui-edit | 修复用户 m02367 的「接入后无法修改」 |
| 体检口径 | 新增「上游实际可用性」检查：最近 ≥3 次调用且失败率 ≥50% 时 `ok:false`，并显示失败次数/冷却模型数；不再出现「配置齐全所以可用」的误报 | suite | 14 次 7 失败 → `upstream=fail`，摘要含「需要修复」 |
| Windows 安装包 v0.3.2 | 构建 exit 0；Setup/启动器/卸载器均 Medium 完整性；静默安装 `--dir=%TEMP%\og-v032-final` exit 0，安装目录 `app/config/providers.template.json` 已含修正后的 `token.sensenova.cn/v1`，`app/src/onboarding.mjs` 已含「上游实际可用性」检查 | `npm run build:installer` | Setup sha256 `223b375a…` / Portable `a19e411e…`，见 `dist/SHA256SUMS.txt` |

### 0a. 上游可用性现场对比（2026-11-22 17:10，为什么“原版能用、Gate33 不能用”）

| 检查项 | 实测 |
|---|---|
| 两套配置的 Key 是否相同 | 是。SenseNova 两处 SHA-256 前 12 位均为 `84ea93a25e6f`；魔搭均为 `cb61f96e12e1`（只比哈希，不打印明文） |
| 原版实际服务模型 | `POST 127.0.0.1:8001/v1/chat/completions` 返回 `model: "官方 · glm-5.3-flash"`，不是 SenseNova / 魔搭 直连模型 |
| 原版日志同一时刻 | 17:12:48 魔搭 403；17:12:51 SenseNova 429；17:13:11 与 17:13:35 `POST http://103.217.197.153:8443/api/v1/channel-proxy/...` **200** |
| 直连 SenseNova（全部模型） | `deepseek-flash` 429 `rps exhausted`；`glm-5.3` / `kimi-k3` 429 `token plan entitlement exhausted`；`deepseek-v4-flash` 429 `rpm exhausted` |
| 直连魔搭（全部模型） | 4 个模型均 403：`魔粒限制使用至 2026-11-24 20:25` |
| 结论 | 原版“能用”依赖其**云端官方通道** `103.217.197.153:8443`，不是这两把 Key 的直连额度；Gate33 没有也不应复用该私有中转。直连 Key 当前被上游限额，因此两套软件的下游表现不同 |

**已据此修正的配置问题**：安装版 `providers.json` 的 `sensenova` 无 Key、base URL 为 `api.sensenova.cn/compatible-mode/v2` 且模型为 `SenseNova-V6-*`，与用户原版实际使用的 `token.sensenova.cn/v1` + `deepseek-flash/glm-5.3/kimi-k3` 不一致；魔搭模型列表也含两个已不存在的模型（上游报 `has no provider supported`）。已按原版配置合并（写前备份 `providers.json.bak-*`），Gate33 现在返回的上游原因已与真实情况一致。

**v0.3.2 修复内容**：提供商表格每行新增「编辑」（自动回填协议/Base URL/模型，Key 留空=保留原 Key、填新值=替换，支持取消）；「快速接入」已接入卡片增加「改地址 / 模型」直达；后端同 ID POST 把空/缺省 `apiKey` 视为保留原值，仅新建时拒绝空 Key。

**已知限制（v0.3.2 仍适用）**：未配价供应商成本按 0 计（KPI 已标注）；5 个诊断/建议端点控制台只消费一部分；供应商 baseUrl 允许私网（管理 API 仅回环+拒绝跨站）；压测为 mock 上游；真实上游 24h 长稳未观测。

### 0a. v0.3.1 结论（2026-11-22，历史）

| 套件 | 结果 | 命令 | 证据 |
|---|---|---|---|
| 单元 + 端到端 | **75 / 75 通过** | `node test/suite.mjs` | 三协议、流式、回退、缓存、鉴权、智能路由、引导、安全、账本迁移 |
| 进程级冒烟 | **16 / 16 通过** | `node scripts/smoke.mjs` | 真实 spawn mock+网关，含桌面启动器拉起 |
| 控制台真机渲染 | **17 / 17 通过** | `node scripts/ui-render.mjs` | 无头 Edge 执行页面 JS，七页导航/KPI/17 卡/深链 |
| 合计 | **108 例全绿，exit 0** | `npm run verify` | 本次实测 |
| 并发压测 | **PASS（正确性）**：本次 288 请求 418.6 req/s，p50 34ms / p95 104ms / p99 124ms，0 错误；流式 96 请求 0 错误；账本 384/384 一致。同一脚本历史多次 204–418 req/s、p50 34–74ms，波动来自宿主争用 | `node scripts/bench.mjs` | **PRD 的 p50≤65ms 本次达标；未做 24h 稳定 SLA 观测，不把单次数字当承诺** |
| 托管模式边界 | LAN `/health` 200、`/v1/models` 200；LAN `/admin/api/stats` **403**；回环 admin 200 | `OMNIGATE_PORT=8803 node scripts/share.mjs` | 局域网只能调用 API，不能改配置/签 Key |
| 跨站防护 | `Origin: https://evil.example` 访问管理 API → **403**，管理响应无 `access-control-allow-origin`；`/health` 仍保留 `*` | suite 安全用例 | 修复 v0.3 审查阻断项 1 |
| Gemini 流式工具 | `tool_start + tool_delta` 合并后发出完整 `functionCall.args`（中文参数实测不丢） | suite 单元用例 | 修复审查阻断项 5 |
| Windows 安装包 v0.3.1 | 构建 exit 0；Setup/启动器/卸载器均标记 Medium 完整性并断言；静默安装到 C 盘 `%TEMP%\og-v031-final` 与 D 盘 `D:\Programs\Gate33-v031-final` 均 exit 0，启动后 `/health` ok、`--stop` exit 0 | `npm run build:installer` / `Gate33-Setup-0.3.1.exe --silent --dir=...` | Setup sha256 `f7fc2e7f…` / Portable `2c466c3a…`，见 `dist/SHA256SUMS.txt` |

v0.3 关键变化：智能路由（硬过滤 + 复杂度分档 + 可解释头/账本）、首启 3 步向导与双 Tab 快速接入、10 项体检/建议/9 类客户端片段 API、七页新控制台、Host 白名单 + CSP + 管理 API 跨站拦截、路由决策落库（`route_json/strategy`）。

**已知限制（不掩盖）**
1. 未配置价格的供应商成本按 0 计，KPI 已标注「未配价按 0」；网关不会猜价，因此成本页只能作为目录价估算。
2. `/admin/api/{explain,clients,onboarding,diagnose,advice}` 已可用，但控制台当前只消费其中一部分；其余供脚本/第三方调用。
3. 供应商 `baseUrl` 允许私网地址（本机 Ollama、局域网自建服务是合法用法）；防线是管理 API 仅回环 + 拒绝跨站 Origin，而不是封死私网。
4. 压测使用 mock 上游，真实上游的延迟与限流不在本轮数字内；真实 Gemini/Anthropic 长稳未做 24h 观测。
5. 原版云端 route-decision 字段与权重未能验证，v0.3 使用本地启发式而非复刻云端策略。

### 0b. v0.3.1 安装修复（2026-11-22）

用户运行 0.3.0 安装包报 `System.UnauthorizedAccessException`（目标目录 `%LOCALAPPDATA%\Programs\Gate33`）。排查确认不是目录 ACL：用 csc 从项目工作区编译的最小写测试 exe 对 C 盘临时目录和 D 盘 Programs 都报同样错误；`icacls` 显示工作区与构建出的 setup 带 `Mandatory Label\Low Mandatory Level`，而 PowerShell/Node 以 Medium 完整性可正常 `mkdir`。对测试 exe 执行 `icacls ... /setintegritylevel Medium` 后同一程序写入成功，根因坐实。

修复：构建脚本对 stage 的 `Gate33.exe`、`uninstall.exe` 及最终 Setup 执行 `/setintegritylevel Medium` 并断言输出不含 Low；安装器在建目录失败时给出「低完整性/安全软件」中文提示并写 `install-trace.log`，不再直接抛原始堆栈；版本号升到 0.3.1。

| 验证项 | 结果 |
|---|---|
| 构建完整性 | `integrity=Medium` 三项；`npm run build:installer` exit 0 |
| C 盘静默安装 | `--silent --dir=%TEMP%\og-v031-final` exit 0；`app\src\server.mjs`、`app\runtime\node.exe`、启动器、卸载器齐全 |
| D 盘静默安装 | `--silent --dir=D:\Programs\Gate33-v031-final` exit 0；同样文件齐全 |
| 安装后启动 | 启动器 `--no-open` 退出码 0；`/health` 返回 `ok:true`；数据目录生成 `providers.json`/`omnigate.db`/`server.log`；`--stop` exit 0 |
| 产物哈希 | Setup `f7fc2e7fa87114c38378773dd48debf8863ba52e5404febd7ae3b83f064f8b91`；Portable `2c466c3a7a28f972494afda93f18c935a74a5cc8ebfe7b2fa8f748c921124732` |

---

## 结论（v0.2 历史基线）

| 套件 | 结果 | 命令 | 日志 |
|---|---|---|---|
| 单元 + 端到端 | **58 / 58 通过** | `node test/suite.mjs` | `.tmp/verify-all.log` |
| 进程级冒烟 | **16 / 16 通过**（含桌面启动器拉起网关） | `node scripts/smoke.mjs` | `.tmp/verify-all.log` |
| 控制台真机渲染 | **17 / 17 通过**（无头 Edge 执行页面 JS：七页导航、KPI 出数、指引 17 卡、供应商表单与增删按钮在位、深链页侧栏状态同步） | `node scripts/ui-render.mjs` | `.tmp/verify-all.log` |
| 并发压测 | **PASS**（最新 257.4 req/s p50 55ms p99 155ms，0 错误，账本 384/384 一致；历史最好 465 req/s） | `node scripts/bench.mjs` | `.tmp/verify-bench.log` |
| 免费平台目录 | **17 家**（free 13 / trial 3 / paid 1）；`GET /admin/api/catalog` 返回合并视图且不含任何明文 Key | `npm run catalog` | `.tmp/verify-all.log` |
| 真实供应商对话 | **200 + 真实中文回复**（商汤 `sensenova-6.8-flash-lite`，usage 137/49，响应头 `x-omnigate-provider: sensenova`） | `curl /v1/chat/completions model=auto` | 见 §2e |
| 跨供应商故障转移 | **候选 1（魔塔）403 额度受限 → 自动落到候选 2（商汤）200**，请求方无感 | 临时配置 `candidates[modelscope, sensenova]` | 见 §2e |
| 全平台体检 | **1 / 2 个已接入平台当前可对话**（商汤 OK 1129ms chat 128/8；魔塔 FAIL 额度限制至 2026-11-24） | `node scripts/doctor.mjs` | `.tmp/verify-doctor.log` |
| 免费池与额度冷却 | **`free/auto` 真实请求 200**：自动跳过商汤 6 个 `token plan entitlement exhausted` 模型 → `sensenova-6.8-flash-lite` 出真实回复；5 个模型进入冷却（60s～1799s） | 端口 8796 + `config/providers.json` | §2f |
| Windows 安装包 | **构建 exit 0**；静默安装 37 个文件 2.2s → 启动器拉起网关 `/health` ok → 控制台与指引可用 → 关闭 → 卸载删除目录与快捷方式；便携版解压即跑 | `node packaging/build-installer.mjs` | §2h |

`npm run verify` 退出码 `0`（**58 + 16 + 17 = 91 例全绿**，日志 `.tmp/verify-all.log`）；压测与体检单独运行，均 `exit 0`。

---

## 1. 单元与端到端（58）

**单元（5）**
1. OpenAI 请求解析为 IR（system / tool / tool_result）
2. IR → Anthropic 请求（tool_result 落在 user 块，tool_use_id 用 IR part id）
3. IR → Gemini（functionResponse 使用函数名而非 id）
4. 停止原因归一化（stop / length / tool_use / content_filter）
5. 熔断器打开与冷却

**端到端 · 协议（8）**
6. OpenAI → OpenAI 直通
7. OpenAI → Anthropic（协议翻译 + usage 映射）
8. OpenAI → Gemini（contents 结构）
9. Anthropic 入口 → OpenAI 上游（响应回写为 Anthropic 格式）
10. Gemini 入口 → OpenAI 上游（响应回写为 Gemini 格式）
11. 工具调用 OpenAI → Anthropic（tool_use 回译为 tool_calls）
12. `/v1/embeddings` 透传到 openai 协议供应商
13. `/v1/embeddings` 对非 openai 供应商返回 400 `NO_CAPABLE_PROVIDER`

**端到端 · 流式（3）**
14. 流式 OpenAI 入口 → Anthropic 上游
15. 流式 Anthropic 入口 → OpenAI 上游
16. 流式 OpenAI 入口 → Gemini 上游

**端到端 · 韧性（4）**
17. 主上游 500 时自动回退到备用并成功
18. 全部上游失败返回 502 且带 attempts 明细
19. 客户端中断流式请求 → 账本记为 `client_aborted`，不写坏账
20. 熔断后 30s 冷却期内的候选跳过（单元 + 路由行为）

**账本 / 缓存 / 可观测（4）**
21. 账本记录用量与成本（按 pricing 计算）
22. 精确缓存第二次命中（零上游调用）
23. `/metrics` 输出 Prometheus 指标
24. 控制台首页可访问且含仪表盘标记

**鉴权与配额（6）**
25. 无 Key → 401 `AUTH_MISSING`
26. 错误 Key → 401 `AUTH_INVALID`
27. 正确 Key 放行并记账到该 Key
28. 预算为 0 → 402 `BUDGET_EXCEEDED`
29. 吊销后的 Key → 401
30. RPM 限流 → 429 且带 `Retry-After`

**管理与路由（6）**
31. 回放接口可重放已记录请求
32. 管理 API 返回 provider 列表且不含明文 key
33. 通配别名 `wild-*` 命中
34. `x-omnigate-strategy: cost` 选最便宜供应商
35. 响应头带 `request-id` / `provider` / `upstream-model`
36. 运行时新增 / 删除别名即时生效，并写回配置文件（`persisted: true`，文件内容随之变化）
37. 供应商自检端点：真实探测 mock 上游 → `ok: true`、`chat.ok: true`、返回中文诊断、至少记录 models+chat 两步
38. 供应商自检端点：缺 Key → 400 `NO_API_KEY`；未知供应商 → 404

**调试体验（3）**
39. 两条历史请求逐行 diff：同模型不同供应商（`mock-gpt` vs `oa2an`）→ `stats.add >= 1` 且 `stats.del >= 1`；缺参 → 400 `BAD_ARGS`；不存在的 id → 404 `NOT_FOUND`
40. 语义指纹单测：大小写/空白差异 `cosine > 0.99`；无关中文问题 `cosine < 0.2`；语义关闭时 `getSimilar()` 返回 `null`
41. 语义缓存命中：`temperature: 0` + 大小写变体 → 响应头 `x-omnigate-cache: semantic`，`/admin/api/stats` 的 `cache.semanticHits >= 1`，`/metrics` 含 `omnigate_cache_semantic_hits_total`

**Redis L2（4）**
42. 零依赖 RESP 客户端：`PING` → `PONG`、`SETEX`/`GET` 往返、缺失键返回 `null`
43. 跨实例缓存共享：Cache A `setAsync` → Cache B `getAsync` 取到同一值，`l2Hits = 1`
44. Redis 断开时降级为未命中、不抛错（关闭连接后仍返回 `null`）
45. e2e：配置启用 Redis 后，清空本地 LRU 再请求同一问题 → 响应头 `x-omnigate-cache: exact`，`l2Hits >= 1`（证明真的走了 Redis）

**免费平台目录（4）**
46. `config/catalog.json` 可读、字段完整：≥15 家、free/trial/paid 三类都有、每家含注册链接与 Base URL
47. 目录条目 → provider 配置：免费平台 `priority: 10`、带 `catalogId` 溯源、模型列表不丢
48. `GET /admin/api/catalog` 返回配置合并视图（configured/hasKey 状态），且不泄露任何 `apiKey`
49. `node scripts/setup.mjs --list --json` 输出可被脚本消费（≥15 家、字段齐全）

**免费池与额度冷却（3）**
50. `buildFreePools` 只收 `category=free` 且有 Key 的平台：5 小时窗口排在每日之前，`trial`/`paid`/无 Key 一律不收；`free/fast` 只留 flash/lite 类、`free/smart` 排除它们；向量模型 `modelTier` 返回 `null`
51. `parseResetAt` 五种形态都能算出时间：`2026-11-24 20:25` 日期、`retry-after: 30`、`reset in 2 hours`、`3 分钟后`、`429 rpm exhausted`→60s；认不出来返回 0（不冷却）
52. `Router` 冷却：A 失败进入冷却后 `plan` 跳过 A 选 B；B 也冷却后返回 `cooldown-forced` 软失败（仍给两个候选）；A 成功一次即清除冷却并重新排第一
**控制台产品化（6，本轮新增；编号接上一节）**

53. 运行时新增供应商：`POST /admin/api/providers` 用 `test:false` 写入后**立刻可路由**（`model=added/mock-gpt` 返回 200 且 `x-omnigate-provider: added`），并写回配置文件（`saved:true, persisted:true`，磁盘上 `providers.added.apiKey` 存在）；响应体里**不含明文 Key**。
54. 删除供应商：`DELETE /admin/api/providers/added` 后配置文件中该条消失，同一模型再请求返回 **404**（不再路由到已删除平台）。
55. 缺 Key 被拒：`POST /admin/api/providers` 不给 `apiKey` → **400 `NO_API_KEY`**，不落半截配置。
56. 非法入参被拒：协议 `grpc` → **400 `BAD_PROTOCOL`**；Base URL `ftp://x` → **400 `BAD_URL`**。
57. 注册指引：`GET /admin/api/guide` 返回 **17 家**，含 `intro.rules`（>=3 条）、商汤卡片 >=3 个编号步骤、注册链接里带 `sensenova`、额度周期 `5h`。
58. 额度看板与趋势：`GET /admin/api/quota` 的 `totals.requests>=1`，mockoa 行 `today.requests>=1` 且 `today.output>0`，三个免费池键齐全；`GET /admin/api/usage?days=7` 有序列且首日 `requests>=1`，按模型聚合非空；`GET /admin/api/overview` 的 `local.openai` 以 `/v1` 结尾；`GET /admin/api/providers` 的响应**不含 `"apiKey"` 字段**且带 `pools` 与 `local` 三协议地址。

---

## 2. 进程级冒烟（16）

真实 spawn 两个子进程：mock 上游（9201）与网关（8899），真实 HTTP 打全套路径。

```
ok  mock 上游就绪
ok  Gate33 进程启动并响应 /health
ok  health 报告供应商数量  {"ok":true,"providers":2,...}
ok  /v1/models 列出别名与模型
ok  控制台首页返回 HTML
ok  控制台内联脚本语法有效          <- 防止转义写坏后"页面能开、按钮全废"
ok  非流式对话可用  {"prompt_tokens":11,"completion_tokens":7,"total_tokens":18}
ok  OpenAI 入口 → Anthropic 上游翻译
ok  流式 SSE 转发（增量拼接 + [DONE]）  "echo: sse "
ok  /metrics 输出 Prometheus 指标
ok  账本记录请求数 >= 3  n=3
ok  日志含请求体（可回放）
ok  回放接口可用
ok  /v1/embeddings 透传可用  {"object":"list","data":[{"embedding":[0.1,0.2,0.3]}]}
ok  管理 API 可签发 Key（明文只回一次）
ok  桌面启动器拉起网关并通过健康检查
```

---

## 2b. 控制台真机渲染（17）

只用 `new Function()` 校验脚本语法，只能证明「不报错」，证明不了「数字真的画出来了」——
之前正是这类盲区掩盖了模板字符串转义损坏（页面能开、KPI 全显示字面 `${...}`）。
本套件改用**真实浏览器**：spawn mock 上游 + 网关，用 `msedge --headless=new --dump-dom`
执行页面 JS 后 dump 可见 DOM，再断言渲染结果（先剔除 `<script>` 源码，避免把源码里的 `${}` 误判为渲染失败）。

```
ok  无头浏览器执行页面脚本后返回 DOM  61842 bytes
ok  可见区没有字面美元花括号占位符
ok  今日请求 KPI 渲染出具体数值且 >= 3  id="kpiReq">3
ok  接口地址渲染为本机 /v1 地址  id="ovBase">http://127.0.0.1:8901/v1
ok  curl 示例包含真实地址与 free/auto
ok  最近调用表渲染出刚造的流量
ok  七个导航页齐备  nav=7
ok  总览渲染免费池区块（非空壳）
ok  hash 深链打开接入指引，仅该页可见  <section class="page on" id="page-guide">
ok  指引渲染 17 家平台卡片  cards=17
ok  商汤卡片有编号步骤与注册入口
ok  指引统计行渲染出总数（已接入 N 家）
ok  自定义平台表单已渲染
ok  供应商页渲染出 mock 行与测试/删除按钮
ok  供应商页显示协议与 Key 状态
ok  新增供应商表单存在目录下拉与协议选择
ok  深链进非总览页时侧栏状态也显示已就绪（不再卡在连接中）  id="sideState">http://127.0.0.1:8901/v1 · 1 个平台就绪
```

比对三轮 DOM：概览 `61842 bytes`（七页导航 + 免费池 + 最近调用）、`#guide`（17 张指引卡，每张带编号步骤与 Key 输入框，用 `data-save=` 计数）、`#providers`（已接入表格 + 目录下拉表单）。
断言全部基于**真实浏览器执行后的可见 DOM**，并先剔除 `<script>` 源码，避免把源码里的 `${}` 误判成渲染失败——这正是上一轮转义损坏能被发现的原因。

未安装 Edge/Chrome 时自动 skip（不影响其余套件）。

---

## 2c. 真实上游联调（不是 mock）

用的是用户提供的魔塔 ModelScope Key（`ms-…`，只写入本机 `config/providers.json`，未进入任何测试夹具或文档）。

**列出模型**：`GET https://api-inference.modelscope.cn/v1/models` → `200`，38 个模型（`deepseek-ai/DeepSeek-V4-Pro`、`Qwen/Qwen3.5-27B`、`moonshotai/Kimi-K3.1-Pro`、`ZhipuAI/GLM-5.2`…）。

**对话测试**：`POST /chat/completions` → 上游 `403`，正文：

```
魔粒限制使用至 2026-11-24 20:25。详情请查看邮件，申诉请发邮件至 contact@modelscope.cn 并提供 UserID。
```

即 **Key 有效、账户侧免费额度受限**；另有部分模型返回 `400 Model id : X , has no provider supported`。向导的模型回退逻辑会自动跳过后者，并把前者翻成「Key 有效，但平台侧免费额度/魔粒已用尽或受限（上游账户问题，不是网关问题）」。

**经网关的完整链路**（`config/providers.json`，端口 8792）：

```
GET  /health                     → {"ok":true,"providers":1,...}
GET  /admin/api/providers        → hasKey:true, 38 个模型
POST /admin/api/providers/modelscope/test → {"ok":false,"latencyMs":504,"diagnosis":"Key 有效，但平台侧免费额度…"}
POST /admin/api/providers/nope/test       → 404 UNKNOWN_PROVIDER
无 Key 配置（providers.template.json）      → 400 NO_API_KEY
```

**商汤 SenseNova 路径核对**（实测更正）：当前可用的 OpenAI 兼容 base 是 `https://token.sensenova.cn/v1` —— `GET /models` 返回 8 个模型且 pricing 全为 0；旧地址 `https://api.sensenova.cn/compatible-mode/v2` 现在返回 `403 {"error":{"code":7,"message":"Forbidden"}}`。目录文件已按 `token.sensenova.cn/v1` 写入（`config/catalog.json` 的 `sensenova` 条目）。

**商汤免费额度不是无限**：`deepseek-v4-flash` 返回 `429 rpm exhausted`；`glm-5.2` / `kimi-k3` 返回 `429 token plan entitlement exhausted`（code 8）；`sensenova-6.8-flash-lite` 可正常对话。即「Token Plan 公测期免费，但按池分发且分模型限流」，与项目文档里的描述一致。

---

## 2e. 真实供应商对话与跨供应商故障转移（不是 mock）

网关以真实 `config/providers.json` 启动（商汤 Key + 魔塔 Key，均在账户侧限额之外不做任何绕过）。

**① 单候选对话**（端口 8794，`auto` → 商汤）：

```
POST /v1/chat/completions  {"model":"auto","messages":[{"role":"user","content":"用一句话说明你是什么模型，由谁开发"}],"max_tokens":80}
HTTP/1.1 200 OK
x-omnigate-provider: sensenova
x-omnigate-upstream-model: sensenova-6.8-flash-lite
x-omnigate-request-id: req_18f4ahwizr

content: 我是商汤科技开发的日日新融合模态大模型“商量”（英文名 SensenNova-v6.8-Flash-Lite），一款有用无害的人工智能助手。
usage:   {"prompt_tokens":137,"completion_tokens":49,"total_tokens":186}
ledger:  requests.id=7  provider=sensenova  status=ok  http_status=200  latency_ms=1714
```

**② 跨供应商故障转移**（端口 8795，临时配置 `auto.candidates = [modelscope/Qwen3.5-27B, sensenova/6.8-flash-lite]`）：

先直接打候选 1（同一 Key、同一模型）：

```
MODELSCOPE_STATUS 403
{"error":{"message":"魔粒限制使用至 2026-11-24 20:25。…","request_id":"8051bfad-…"}}
```

再经网关打 `auto`：

```
HTTP/1.1 200 OK
x-omnigate-provider: sensenova            <- 已跳过候选 1
x-omnigate-upstream-model: sensenova-6.8-flash-lite
ledger: requests.id=8  provider=sensenova  status=ok  latency_ms=1693
```

候选 1 因平台侧额度返回硬错误，路由按 `strategy: priority` 自动下探到候选 2，调用方只看到一次 200。这就是「多平台免费额度聚合成一个端点」的核心机制；它**不**伪造额度、不共享账号、不绕限流。

**③ 体检**（`node scripts/doctor.mjs`，退出码 0）：

```
modelscope    FAIL    528ms   deepseek-ai/DeepSeek-V4-Pro-0813   Key 有效，但平台侧免费额度/魔粒已用尽或受限（上游账户问题，不是网关问题）
sensenova     OK      1129ms  sensenova-6.8-flash-lite            chat 128/8 tok
结论: 1/2 个平台当前可对话。
```

---

## 2f. 免费池：一个 `free/auto` 走遍全部免费额度（真实请求）

配置只有商汤一家真实接入（`config/providers.json`，`auto` 指向 `sensenova-6.8-flash-lite`），目录里 17 家全部已知。启动后 `GET /admin/api/free-pool` 合成：

```
free/auto=46  free/smart=29  free/fast=17
```

对 `/v1/chat/completions` 发 `model: "free/auto"`（第一次请求，尚未学习任何额度状态）：

```
STATUS 200 MS 2164
PROVIDER sensenova
CONTENT "我是商汤科技开发的日日新融合模态大模型，名字叫商量（SensenNova-v6.8-Flash-Lite）。"
USAGE {"prompt_tokens":139,"completion_tokens":84,"total_tokens":223}
COOLDOWNS {"cooldowns":[
  {"provider":"sensenova","model":"deepseek-v4-flash","reason":"quota","secondsLeft":59},
  {"provider":"sensenova","model":"deepseek-flash","reason":"quota","secondsLeft":1798},
  {"provider":"sensenova","model":"glm-5.2","reason":"quota","secondsLeft":1799},
  {"provider":"sensenova","model":"glm-5.3","reason":"quota","secondsLeft":1799},
  {"provider":"sensenova","model":"kimi-k3","reason":"quota","secondsLeft":1799}]}
```

这一条请求同时证明三件事：
1. **排序生效**：候选按「5 小时窗口（商汤）→ 每日（魔塔）」排，商汤内部按 preferred 顺序逐个试；
2. **额度级失败被逐模型学习，不盲目换整个平台**：`deepseek-v4-flash` 得到 `rpm exhausted` → 记 60s 冷却；`deepseek-flash`/`glm-5.2`/`glm-5.3`/`kimi-k3` 得到 `token plan entitlement exhausted` → 记 1799s 冷却（商汤 5 小时窗口）；
3. **冷却后续请求不再撞**：同一进程再发 `free/auto` 会直接跳过这 5 个，落到 `sensenova-6.8-flash`/`-flash-lite`，不必再吃一轮 429。

冷却粒度为 `平台|模型`，成功一次即清除该对；全部候选冷却时走 `cooldown-forced` 软失败而不是直接 503。

复现：

```bash
node .tmp/real-freepool.mjs      # 启网关 8796 → free/auto 真实请求 → 打印冷却表 → 关闭
```

---
## 2g. 控制台产品化：七页 + 17 家注册指引 + 额度看板（真实配置实拍）

目标来自用户原话：**「既有注册指引，也有本地的统一接口，然后能够添加提供商，然后也有后面的调用记录，傻瓜式使用」**。控制台据此重写成七页单文件应用（`ui/index.html`，1206 行，零构建、零 CDN，离线可用）。

**真实配置复核**（`OMNIGATE_PORT=8798 OMNIGATE_CONFIG=config/providers.json`，不碰生产账本）：

| 指标 | 实测值 |
|---|---|
| 已接入平台 | 2（商汤 / 魔搭，均 `hasKey=true`） |
| 免费池候选 | `free/auto=46`、`free/smart=29`、`free/fast=17` |
| 注册指引 | 17 家，已接入 2 家（`GET /admin/api/guide`） |
| 本地三协议地址 | `/v1`（OpenAI）、`/v1/messages`（Anthropic）、`/v1beta`（Gemini），均由 `GET /admin/api/overview` 的 `local` 返回 |
| 管理 API 泄露面 | 所有 provider 视图均**不含明文 Key**（`publicProvider()` 白名单字段） |

**页面级证据（无头 Edge 实拍，1440px，已入库）**：

| 页面 | 文件 | 看到什么 |
|---|---|---|
| 总览 | `docs/screenshots/overview.png` | 紫渐变 hero（地址 + Key + 复制）、四个 KPI、三步接入、免费池三档（46/29/17）、最近调用 |
| 接入指引 | `docs/screenshots/guide.png` | 17 家卡片按免费→试用→付费排序，每张带编号步骤、注册按钮、额度口径与 Key 输入框 |
| 供应商 | `docs/screenshots/providers.png` | 已接入表（协议/模型数/Key 状态/今日请求/测试/删除）+ 新增表单（目录下拉 + 协议选择） |
| 额度看板 | `docs/screenshots/quota.png` | 四个 KPI、近 7 天趋势、按平台的额度周期与池标签 |

**实拍发现并修掉的真缺陷**：深链直接进 `#guide/#providers` 时，左下角状态一直停在「连接中…」——因为状态文案只在 `loadOverview()` 里更新，而非总览页从不调用它。修法：抽出 `setSideState(d)` 与 `loadStatus()`，任何页面启动都刷新，30s 轮询在非总览页改调 `loadStatus()` 而不是整页重绘。并补了回归断言（第 17 条），防止再退回去。

**新增/变更的管理端接口**（均返回 JSON、均不带明文 Key）：

| 端点 | 作用 |
|---|---|
| `GET /admin/api/overview` | 首页聚合：地址、Key 数、免费池、今日用量、最近 8 条 |
| `POST /admin/api/providers` | 加供应商：校验 id/协议/URL/Key → 真实探测 → 写回 `config/providers.json` → 热重建路由与免费池 |
| `DELETE /admin/api/providers/:id` | 删供应商：同步退出免费池，删除后该模型 404 |
| `GET /admin/api/quota` | 额度看板：每家今日 requests/tokens/cost/errors、冷却中模型、所属池 |
| `GET /admin/api/usage?days=7` | 近 N 天序列 + 平台/模型聚合（1–60 天） |
| `GET /admin/api/guide` | 17 家分步注册指引 + 当前接入状态 |
## 2h. Windows 安装包：打包与端到端（真实执行，不是静态检查）

本机安装器的所有步骤都由 `packaging/build-installer.mjs` 重新组装并真实跑过一遍。构建链路：csc（.NET Framework 4.x 自带，C# 5）编译 `packaging/cs/` 下的 WinForms 启动器 / 安装器 / 卸载器 → 把网关负载 + `node.exe` 打进 zip → zlib 内嵌进单个 exe。

**构建**

| 产物 | 大小 | SHA-256 |
|---|---|---|
| `dist/Gate33-Setup-0.2.0.exe` | 32.8 MB | `285152f73a973528…`（完整值见 `dist/SHA256SUMS.txt`） |
| `dist/Gate33-0.2.0-portable.zip` | 32.7 MB | `8598851567036a03…` |

**安装（静默模式，安装到工作区内的测试目录）**

- 命令：`OMNIGATE_INSTALL_DIR=<测试目录> dist/OmniGate-Setup-0.2.0.exe /S` → 退出码 0。
- 进度日志（`install-trace.log`）：`boot args=--silent` → `install: 25/29 (65%)` → `29/29 (75%)` → 快捷方式 → 卸载信息 → `install: done`，**用时 2.2 秒，落地 37 个文件**（含 `Gate33.exe`、`uninstall.exe`、`app\src\server.mjs`、`app\runtime\node.exe`）。
- 桌面快捷方式实测创建成功：`%USERPROFILE%\Desktop\Gate33.lnk`（2088 字节）。

**安装后启动（真实调用，不是 mock）**

| 检查 | 结果 |
|---|---|
| `Gate33.exe --no-open` | 4 秒内 `GET /health` → `{"ok":true,"providers":2,...}` |
| `GET /admin/api/guide` | 17,743 字节，`total: 17` 家平台指引 |
| `GET /v1/models` | 列出 `free/auto`、`free/smart`、`free/fast`、`auto`、`fast` … |
| `GET /` | 控制台 HTML 含「接入指引」 |
| 数据落点 | `<安装目录>\data\`（`providers.json` / `omnigate.db` / `server.log` / `server.pid`） |
| 未配 Key 时对话 | `model=auto` 返回 `UPSTREAM_FAILED`，逐条说明 `missing api key for provider "modelscope"/"sensenova"` —— **这是正确行为**：构建脚本会把模板里的 Key 剥离，安装包不携带任何人的 Key |
| `Gate33.exe --stop` | 之后 `GET /health` → 000（无进程监听） |

**卸载**

- `uninstall.exe --silent --dir=<测试目录>` → 退出码 0；安装目录被延迟删除（复查存在性 = NO），桌面快捷方式同步消失（NO）。

**便携版**

- 解压 `dist/Gate33-0.2.0-portable.zip` → `Gate33.exe --no-open` 4 秒内 `/health` ok → 数据写在解压目录 `data\` → `--stop` 后 000。

**载荷安全与完整性**

- 便携版 zip 共 29 个条目，`ZipFile.testzip()` 返回 `None`（无损坏）。
- 包内**不含任何人的 Key**：`app/config/providers.template.json` 里两个供应商的 `apiKey` 均为空字符串（正则 `sk-[A-Za-z0-9]{6,}` 命中 0 次），zip 内也不存在 `providers.json`；首次启动时由启动器把模板复制成 `<数据目录>\providers.json`。
- 包内 `config/guide.json` 解析出 **17 家**注册指引，`config/catalog.json` 也是 17 家 —— 与源码目录一致，打包没有漏文件。
**诚实说明（本机验证边界）**


> 构建这个安装包的沙箱里，子进程只被允许写工作区与桌面：实测 `%TEMP%`、`%LOCALAPPDATA%`、`%LOCALAPPDATA%\Programs`、`Documents` 与注册表写入全部返回「访问被拒绝」。因此「默认安装到 `%LOCALAPPDATA%\Programs\Gate33`」「写开始菜单快捷方式」「登记卸载信息」这三步在本机走的是**降级分支**：`install-warnings.log` 里记录 `warn: 开始菜单快捷方式跳过… 访问被拒绝` 与 `warn: 卸载登记跳过（不影响使用）… 访问被拒绝`，安装本身照常完成（exit 0）。在正常用户桌面上这三步会走成功分支；界面版安装器已实际弹出过（窗口标题「Gate33 安装程序 0.2.0」），但当时机器处于锁屏，无法截图留证。

---
## 3. 并发压测

配置：24 并发 × 12 轮 = **288 非流式 + 96 流式 = 384 请求**，混合路径。

| 指标 | 第 1 轮 | 第 2 轮 | 目录/接入页 | 免费池后（最新） |
|---|---|---|---|---|
| 吞吐 | 173.3 req/s | ~210 req/s | 465.3 req/s | **257.4 req/s** |
| 延迟 p50 | 86 ms | 68 ms | 32 ms | **55 ms** |
| 延迟 p95 | 221 ms | 223 ms | 93 ms | **131 ms** |
| 延迟 p99 | 262 ms | 272 ms | 113 ms | **155 ms** |
| 错误数 | 0 | 0 | 0 | **0** |
| 账本记录 | 384 / 384 | 384 / 384 | 384 / 384 | **384 / 384 一致** |

吞吐波动来自同机其他进程（同一份代码、同一 mock 上游，0 错误且账本一致才是稳定性判据）。

首次压测曾失败：Windows 下仍被占用的 `bench.db` 无法删除，旧 384 行残留导致计数 768 ≠ 384。已改为**每次运行唯一库文件** `bench-<pid>-<ts>.db`，随后连续通过。

---

## 4. 覆盖到的真实机制（不是"返回 200 就算过"）

- **协议翻译**：请求与响应双向验证，含 system 提升、tool_result 结构差异、Gemini 函数名反查、停止原因映射。
- **流式**：用真实 SSE 解析器逐 chunk 拼接断言，校验增量与 `[DONE]`。
- **回退与熔断**：上游 500 触发候选链下探；全挂返回 502 + attempts。
- **异步一致性**：客户端中断后不产生半条坏记录。
- **成本与配额**：预算、RPM、白名单三条拒绝路径都实际触发过。
- **配置持久化**：别名改动后重新读文件断言已落盘，删除后断言已移除。
- **真实上游诊断**：不是把上游错误原样回吐——按 401/403/404/429/额度/无提供方分类翻译，且模型级 `no provider supported` 会自动换下一个候选。
- **接入链路**：向导（注册页 → 粘贴 → 探测 → 写配置）与控制台「测试」按钮走同一个 `probe.mjs`，避免两套逻辑漂移。
- **语义缓存**：用「同义变体第二次请求不打上游 + 响应头 `semantic` + 指标自增」三处交叉验证，而不是只看返回 200。
- **Redis L2**：两个独立 Cache 实例经真实 TCP 假 Redis 共享，测试值带中文（专门覆盖 RESP 字节长度陷阱）。
- **桌面启动器**：不是「脚本存在」就算过——冒烟里真的 spawn 它并等 `/health` 返回 `true`。

---

## 5. 复现

```bash
cd <repo>
node test/suite.mjs
node scripts/smoke.mjs
node scripts/ui-render.mjs
node scripts/bench.mjs
node scripts/setup.mjs --list          # 17 家免费平台目录
node scripts/doctor.mjs                # 已接入平台体检（退出码 0 = 至少一家可对话）
npm run launch -- --no-open   # 桌面启动器（自等健康检查；去掉 --no-open 会开应用窗口）
npm run build:installer       # 重新打 dist/ 安装包与便携版
```

或 `npm run verify`。

---

## 2d. 调试与缓存增强（本轮新增能力的单独证据）

- **请求对比**：`GET /admin/api/diff?a=req_a&b=req_b` 返回 `{a,b,diff,stats:{same,add,del}}`；日志页勾选两条后点「对比」在抽屉里按 `+`/`-` 着色渲染。diff 是 LCS 行级，不用外部库。
- **对话台**：控制台新增「对话台」页，直接对 `/v1/chat/completions` 发流式请求并逐 chunk 渲染，结束显示字数与耗时；用于验证「网关确实在流」。
- **语义近似缓存**：词频余弦（model 隔离、中文按字切、阈值 0.92、`temperature <= 0.3` 才启用）。e2e 用大小写变体验证：第二次命中且不打上游。**注意它是词频近似，不是向量嵌入**，改写幅度大时不命中。
- **Redis L2**：`src/redis.mjs` 是零依赖 RESP2 客户端（GET/SETEX/DEL/INCR/PING）。实测两个 Cache 实例共享同一 Redis，A 写 B 读成功；Redis 断开后按未命中降级，不抛错。**RESP 的 bulk 长度是字节数**——首版按字符切片导致中文值 JSON 解析失败，已改为 Buffer 解析（测试专门用中文值 `来自 A` 覆盖）。
- **桌面启动器**：`启动网关.cmd` → `scripts/launch.mjs` → 等 `/health` → `msedge --app=` 打开无地址栏窗口。冒烟套件新增第 16 项：spawn 启动器（`--no-open`）并等健康检查通过，实测 exit 0。

---

## 6. 已知限制（诚实清单）

1. **管理 API 与仪表盘无鉴权** —— 默认只能监听 127.0.0.1；对外必须自行加反代鉴权。
2. **语义缓存是词频近似，不是向量嵌入** —— 大小写/标点/少量改词能命中，语义改写或换语言不命中；阈值与候选数可配，但没有 embedding 模型。
3. **Gemini 仅 `v1beta generateContent` / `streamGenerateContent`** —— 不含 batch、文件、count_tokens。
4. **Anthropic 入口仅 Messages API** —— 不含 batch / files / count_tokens。
5. **`/v1/embeddings` 只透传 openai 协议供应商** —— 不做跨协议向量翻译（各家的向量维度与语义不可换算）。
6. **账本用 `node:sqlite`** —— Node 会打印 ExperimentalWarning；接口隔离在 `ledger.mjs`，可替换 better-sqlite3。
7. **压测是本地回环 + mock 上游** —— 不含真实供应商网络时延。
8. **多实例只共享精确缓存** —— 可挂 Redis 做 L2（已实现并测试）；RPM、预算、熔断计数仍是进程内，多实例需自行做粘性会话或外部计数。
9. **未在本机验证 Docker 构建** —— Dockerfile 基于 `node:22-alpine`，仅静态检查。
10. **控制台只做核心运营视角** —— 无多租户、无计费商城、无配额审批流。
11. **模型级限流不会自动换模型** —— 熔断器按 provider 维度统计；同一家内某个模型 `429 rpm exhausted` 时不会自动切到同家另一个模型。规避方式：在别名里写多个 `{provider, model}` 候选（可同家不同模型），或在控制台手动换。
12. **免费额度是账户级、由平台按池分发** —— 网关只负责「选中可用候选」，不能扩充额度；撞限时上游的 429/403 会如实透传。目录里的 `verifiedAt` 是核查时间，不是额度承诺。

---

## 7. 关键文件

- 入口与主流程：`src/server.mjs`
- 协议适配器：`src/adapters/openai.mjs`、`anthropic.mjs`、`gemini.mjs`
- 统一中间表示：`src/ir.mjs`
- 路由与熔断：`src/router.mjs`（含 `平台|模型` 级额度冷却）
- 免费池与额度：`src/freepool.mjs`（三别名池合成）、`src/quota.mjs`（重置时间解析 + 错误归类）
- 账本：`src/ledger.mjs`
- 鉴权 / 预算 / 限流：`src/auth.mjs`
- 配置与持久化：`src/config.mjs`
- 控制台：`ui/index.html`
- 供应商探测与诊断：`src/probe.mjs`
- 免费平台目录：`config/catalog.json`（17 家）、`src/catalog.mjs`（加载/分组/转配置/合并视图）
- 接入向导 / 体检 / 托管模式：`scripts/setup.mjs`、`scripts/doctor.mjs`、`scripts/share.mjs`、`scripts/issue-key.mjs`、`scripts/free.mjs`
- 打包：`packaging/build-installer.mjs`（组装 dist/）、`packaging/cs/{Launcher,Installer,Uninstaller,Common,TraceLog}.cs`（C# 5，csc 编译，单文件内嵌负载）、`docs/INSTALL.md`（安装与首次使用）
- 测试：`test/suite.mjs`（58）、`scripts/smoke.mjs`（16）、`scripts/ui-render.mjs`（17）、`scripts/bench.mjs`、`test/mock-redis.mjs`
- 缓存与 Redis：`src/cache.mjs`（精确 + 语义 + L2）、`src/redis.mjs`（RESP2 客户端）
- 桌面启动：`scripts/launch.mjs`、`启动网关.cmd`