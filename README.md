# OmniGate

> **作者 / 著作权人：看月亮的三十三**（Kan Yueliang de Sanshisan）
> Copyright (c) 2026 看月亮的三十三. 本项目由作者独立创作，作者保留全部著作权。
> 以 MIT License 开源；你可以自由使用、修改、商用与再分发，但不得声称本软件由你所创作。

**一个协议无关、成本透明、可自省的 LLM 网关。** 零运行时依赖（Node ≥ 22 内置 `fetch` 与 `node:sqlite`），单进程可跑，自带 Web 控制台。

> 当前版本：**v0.9.2**（2026-11-25）。定位：把「一家一个客户端、一家一套协议、一家一本账」收敛成**一个入口**。
> 你在任意入口说任意协议，网关负责翻译、选路、限流、记账、熔断、回退、缓存、审计。

## v0.9.2 更新（2026-11-25）

把 **dsh-our-free-model** 插件的两条免登录车道接进 OmniGate：**OpenCode Zen** 与 **Kilo Gateway**。新增的不是“模型名字清单”，而是能真正跑通请求的协议指纹与可用性判定。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| OpenCode Zen | 新增内置种子 `opencode-free`（https://opencode.ai/zen/v1），收录 11 个 0 价免费模型（含 `big-pickle`）；按官方客户端补齐 `authorization: Bearer public`、`x-opencode-client`、`x-opencode-project`、`x-opencode-session`、`x-opencode-request` 与 tools 四件套；仅对该节点生效，不污染其他供应商 | 真机 `GET /api/free-nodes`：opencode-free `status=down, detail=chat HTTP 429`，模型列表 11 个 |
| Kilo 扩容 | 免费模型从 6 个扩到 10 个：新增 `openrouter/free`、`recursive/flint-v1.0:free`、`nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`、`stealth/glyph-cluster`，保留 kilo-auto/ernie/nemotron/beam | 真机逐个 chat：`baidu/ernie-5.5-flash-preview:free` 1605ms、`openrouter/free` 849ms、`nvidia/nemotron-3.5-lightning:free` 632ms，均 200，头 `provider=kilo`、`upstream=<请求模型>`、无 model-fallback |
| 探活不再被骗 | `/models` 200 不代表能对话。带 `probeChat` 的节点在 models 通过后再发一次最小 chat；429/401 直接判 down，避免把“列表可见但额度耗尽”的节点并进路由 | OpenCode 当前正是 `/models` 200、chat 429；探活结果 `chat HTTP 429`，没有被并入 providers |
| 回归 | 新增 OpenCode 种子与指纹形态断言；Kilo `seedRev` 升到 3；新增“免费模型节点不可用不静默换模型”用例 | `node test/suite.mjs` **94/94**、smoke **16/16**、ui-render **26/26**、ui-edit **8/8** |
| 不静默换模型 | 已知模型属于某个**已启用 keyless** 节点、但该节点当前不可用时，返回 **503** `FREE_NODE_UNAVAILABLE` 并带 `x-omnigate-free-node(-status)`；不再 auto 回落到别家。需 Key 的收录节点不参与此判定 | 真机 `model=big-pickle` → 503 `free node opencode-free is down: chat HTTP 429`；`model=gpt-4o` → 200 且 `x-omnigate-model-fallback: auto` |

> v0.9.2 证据：8787 真机 PID 31464（watchdog 19724），`/api/version=0.9.2`，`/healthz={"ok":true,"version":"0.9.2","providers":10,"freeNodes":8,"db":"ok"}`；`/api/free-nodes` total=30、ok=8，opencode-free 明确 `down / chat HTTP 429`。诚实边界：OpenCode 免费池按出口限流，当前额度耗尽；网关只保证“额度恢复后自动可用、额度耗尽时不冒充可用”，不保证现在能用。公网 keyless 节点随时可能 429/超时，LLM7 曾超时，本轮已恢复。

## v0.9.1 更新（2026-11-25）

免费节点扩容：新增 **BlockRun / Vireonix / ch.at**，并刷新 Kilo 的免费模型目录；启动探活后自动并入路由，不需要手动刷新。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 新增免登录节点 | 内置种子增至 12 个（8 公网 + 4 本机）：Pollinations、LLM7、OVH AI、OVH Vision、Kilo、**BlockRun**、**Vireonix**、**ch.at**，以及 Ollama / LM Studio / Jan / llama.cpp | 真机 `/api/providers` 10 个、`/api/free-nodes` 29 个 / 8 可用；新节点均 `status=ok, detail=models pinned` |
| BlockRun | 3 个实测可用免费模型：`nvidia/nemotron-3.5-lightning`、`nvidia/nemotron-3.5-bolt`、`poolside/laguna-xs-2.1` | 三个模型逐个 chat 200，响应头 `provider=blockrun`、`upstream=<请求模型>` |
| Vireonix / ch.at | 单模型 `auto`；Vireonix 1M 上下文、每小时 20M 入 / 200K 出 tokens 的免费额度；ch.at 的 `/models` 是 HTML，只能静态声明 `auto` | `vireonix/auto` 200（流式 200 / 376B SSE）、`chat-at/auto` 200 |
| Kilo 刷新 | 免费目录更新为 `kilo-auto/free`、`reflection/beam-free`、`nvidia/nemotron-3.5-lightning:free`、`nvidia/nemotron-3.5-super-vl:free`、`nvidia/nemotron-3-ultra-550b-a55b:free`、`baidu/ernie-5.5-flash-preview:free` | 6 个模型逐个 chat 200；旧种子中已下架的 `step-3.7-flash` / `laguna-m.1` 等已移除 |
| 发现目录 | `DISCOVERY_CATALOG` 增加 BlockRun、Vireonix、ch.at（source=`catalog:github-keyless`） | 全网发现仍可运行，候选数从 43 条增加 |
| 回归 | 新增内置种子静态断言，锁定节点 id、模型与 Kilo `seedRev=2` | `node test/suite.mjs` **93/93** |

> v0.9.1 证据：`node test/suite.mjs` **93/93**、smoke **16/16**、ui-render **26/26**、ui-edit **8/8**；8787 真机 PID 29812（watchdog 19724），`/api/version=0.9.1`，`/healthz={"ok":true,"providers":10,"freeNodes":8,"db":"ok"}`；`/api/providers` 含 blockrun/chat-at/kilo/vireonix；BlockRun 三模型、Vireonix auto、ch.at auto、Kilo 六模型均实测 200。诚实边界：公网 keyless 仍有 RPM/日限/容量限制，节点随时可能失效，网关只保证「不可用就跳过」，不保证长期可用。

## v0.9 更新（2026-11-24）

解决「进程没了只能人工重启」，并把免费节点从「内置清单」升级成「全网发现 + 需 Key 端点收录」。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 进程守护 | 新增 `scripts/watchdog.mjs`：10s 健康检查、退出 1.5s 拉起、连续 3 次不健康强杀重启、指数退避、单实例 pid | 真机 kill 服务 PID 27616，7s 后自动拉起 26724，watchdog 19724 不变 |
| 健康与崩溃面 | 新增 `/healthz`、`/livez`；`uncaughtException` 记日志后退出交给 watchdog；`clientError` 回 400；keep-alive/headers 超时收紧 | `GET /healthz` 返回 `{ok:true,version:"0.9.0",uptime}` |
| 全网发现 | 内置 43 条候选 + cool-ai-stuff（raw 与 jsDelivr 双源）+ Bing 4 条查询；`/models` 与匿名 chat 双探活；SSRF 防护（私网/IP/DNS 复核、禁止跳转跟随） | 真机 75 个候选、24 个探测、**9.9s** 完成；6 个来源全部成功 |
| 自动加入 | 匿名可用的 keyless 节点直接启用并并入路由；需 Key 端点以 `enabled=false,status=needsKey` 收录，控制台「补 Key」后自动探活启用；周期轮跳过未补 Key 的端点 | 真机新增 17 个需 Key 节点，全部禁用、0 个进入路由；手动刷新 4365ms，17 个 `skipped:reason=needs-key`；suite 覆盖补 Key→启用→可对话 |
| Key 脱敏 | 免费节点所有读接口统一移除 `apiKey`，只回 `hasKey` | 真机 `GET /api/free-nodes` 26 个节点 `hasKey` 正常、无 `apiKey` 字段 |
| 控制台 | 全网发现区：搜索词、最多探测、收录需 Key 开关、结果逐条状态；节点表新增「补 Key / 换 Key」 | ui-render 26/26（断言 `stFreeDiscoverNeedsKey`） |

> v0.9.0 证据：`node test/suite.mjs` **92/92**、smoke **16/16**、ui-render **26/26**、ui-edit **8/8**；8787 真机当时 PID 29348（watchdog 19724），`/api/version=0.9.0`、`/healthz` ok；全网发现 200 / 9884ms：候选 75、探测 24、新增 17（全为需 Key 禁用收录）、来源 6/6 成功；免费节点 9 内置当前 4 可用（kilo 时好时坏）+ 17 待补 Key。v0.9.0 当时结论：匿名 keyless LLM 只有 Pollinations / LLM7 / OVH / Kilo 四家，发现引擎不会把需 Key 端点误并入路由。详见 [docs/DISCOVERY-v0.9.md](docs/DISCOVERY-v0.9.md)。

## v0.8.2 更新（2026-11-24）

修 `auto/bench` 的「请求一长就 404」：长上下文被误当成平台能力，图片请求也没有任何视觉候选。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 长上下文 | 不再把 `long` 塞进 provider 能力过滤；长只是请求属性，由模型上下文上限与回退处理 | 真机 25k / 80k prompt 均返回 200；落到哪家由评测分与额度动态决定（实测 `ovh-ai/gpt-oss-120b`、`sensenova/sensenova-6.8-flash-lite`） |
| 全熔断软失败 | 所有平台同时熔断时不再直接 404，保留候选按冷却顺序尝试 | suite 长上下文用例断言 `x-omnigate-candidates > 0` |
| 可诊断的 422 | 无候选时返回 `NO_CANDIDATE` + `detail.caps/approxTokens/longPrompt/strategy`，而不是笼统 404 | 图片请求旧行为 404，现在能直接看到缺的是 `vision` |
| 视觉节点 | 新增内置 `ovh-vision`（OVH 同端点，3 个视觉模型，keyless），free node 可用 `meta.capabilities` 声明视觉能力 | 真机图片请求 200 / 925ms，`provider=ovh-vision`、`upstream=Qwen2.5-VL-72B-Instruct`、内容 `Gray` |

> v0.8.2 证据：`node test/suite.mjs` **91/91**（新增 21k 长上下文与图片视觉路由断言）、smoke **16/16**、ui-render **26/26**、ui-edit **8/8**；8787 真机 PID 34676，`/api/version=0.8.2`；免费节点 4/9 可用（`kilo` 时好时坏），图片请求不再 422。

## v0.8.1 更新（2026-11-24）

修 `auto/bench` 的三个断点：启动不抓榜、每个平台只取第一个模型、榜首平台额度耗尽时回退太浅。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 榜自动刷新 | 启动 0.5s 后检查，榜单为空或超过 TTL（默认 24h）才抓；之后每小时复查；`GET /api/leaderboard` 返回 `status`；手动抓取保留 | 清空榜单后重启：自动抓回 106 条 / 1739ms，`reason=startup` |
| 全模型候选 | `benchmark`/`largest`/`preferred` 遍历平台全部对话模型，过滤 embed/rerank/tts/image 等；不再只看 `models[0]` | suite 断言 `mock-best` 进入候选并生效 |
| 冷却与分散 | 候选带 `cooldownUntil`，冷却中排最后；同一平台最多先占 2 个坑；benchmark 至少 16 次回退 | suite 用 3 个高分故障平台验证能落到第 4 个可用平台 |
| 真实选路 | 榜首 modelscope/sensenova 额度耗尽时，自动落到当前可用最高分节点 | 8787 实测 `ovh-ai / gpt-oss-120b` 200 / 5388ms / 57 个候选；流式 200 / 3 chunks / 3882ms + `[DONE]`，响应头回传 `sensenova-6.8-flash-lite` |

> v0.8.1 证据：`node test/suite.mjs` **91/91**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**、`node scripts/ui-edit.mjs` 8/8；8787 真机 PID 7696，`/api/version=0.8.1`，清空榜单重启后自动抓回 106 条（1739ms），`auto/bench` 非流式 200 / 5388ms、流式 200 / 3882ms 且响应头带实际上游模型。详见 [docs/AUTO-BENCH-v0.8.1.md](docs/AUTO-BENCH-v0.8.1.md)。

## v0.8 更新（2026-11-24）

把免费节点从「启动时探一次」升级成「周期探活 + 独立权重 + 全量免费档」，并对齐 FreeLLMAPI 0.16.38 的全部免登录来源。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 周期探活 | 默认 15 分钟一轮（1–1440 可配），定时轮只补测到期节点，手动刷新强制全量；同一时刻只允许一轮在跑 | 设置页周期输入；`GET /api/free-nodes` 的 `intervalMin/lastProbe/nextProbe/scheduler`；suite 断言 intervalMin 与 clamp |
| 独立权重 | 节点新增 1–10 权重，映射 `priority=90-(weight-1)*10`；本机节点默认高权重，公共节点按可用性排序 | suite 断言 weight 9→priority 10、weight 2→priority 80 |
| 免登录节点 | 8 个内置（v0.8.2 增加 `ovh-vision` 后为 9 个）：Pollinations、LLM7、OVH AI Endpoints、Kilo Gateway + 本机 Ollama/LM Studio/Jan/llama.cpp | 真机 keyless chat；启动探活日志 |
| 官方免费档 | 19 家 BYOK 预设（Groq、Cerebras、Google AI Studio、Mistral、NVIDIA、OpenRouter、Cloudflare 等），`presetId+apiKey` 一键导入 | `GET /api/free-nodes/presets`；suite 断言预设目录与缺 Key 拒绝 |
| 控制台 | 周期输入、权重下拉、免费档下拉+Key/Account ID 导入、上次/下次探活时间 | `node scripts/ui-render.mjs` 26/26（断言 stFreeEvery/stFreePreset/data-free-weight） |

> v0.8 证据：`node test/suite.mjs` **91/91**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**、`node scripts/ui-edit.mjs` 8/8；
8787 真机 0.8.0 启动探活 4/8 可用，周期 1 分钟档实测触发（reason=timer），无 Key `openai-fast` / `gpt-oss-120b` 均返回 200。详见 [docs/FREE-NODES-v0.8.md](docs/FREE-NODES-v0.8.md)。

## v0.7 更新（2026-11-23）

补上「零账号也能用」：内置免登录免费节点，与账号 Key 叠加，统一进路由。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 免费节点 | 5 个内置 keyless 来源（Pollinations + 本机 Ollama/LM Studio/Jan/llama.cpp），不填任何 Key 也能对话 | 8787 实测 `model=openai-fast` 返回 PONG，provider=pollinations |
| 探活与同步 | 启动并发探活，只有 ok 的节点并入 provider；支持手动刷新与单节点探测；停用后自动从路由移除 | 启动日志「1/5 可用」；suite free-nodes 用例 |
| 管理面 | 新增 `/api/free-nodes` 增删改查、`/settings`、`/refresh`、`/:id/probe`；契约见 [docs/API-v0.7.md](docs/API-v0.7.md) | `npm run docs:api`；suite 90/90 |
| 控制台 | 设置页新增「免费节点」卡片：开关、探活、状态/延迟/模型表格、添加表单 | `node scripts/ui-render.mjs` 26/26（断言 stFreeOn 与 pollinations） |

> v0.7 证据：`node test/suite.mjs` **90/90**、`node scripts/smoke.mjs` 16/16、`node scripts/ui-render.mjs` **26/26**、`node scripts/ui-edit.mjs` 8/8。详见 [docs/FREE-NODES-v0.7.md](docs/FREE-NODES-v0.7.md)。

## v0.6 更新（2026-11-23）

按「我想优先用某个模型」与「用评测最强的模型」两条主线补齐选路能力。

| 能力 | 这一版做了什么 | 怎么验证 |
| --- | --- | --- |
| 模型偏好 | 有序关键字列表（最多 50 条），匹配平台 ID 或上游模型名；`auto` / `auto/prefer` 先按偏好、再按评测分 | 控制台「模型偏好」卡片；`PUT /api/model-preferences`；suite 偏好用例 |
| 评测排行 | 抓取 OpenRouter 的 Artificial Analysis 指标，综合分 = 智能 0.6 + 编程 0.25 + 智能体 0.15，缓存进 `model_scores` 表；支持离线 `items` 手动导入 | `POST /api/leaderboard/refresh`；`GET /api/leaderboard`；suite 手动导入用例 |
| 评测选路 | 新增 `auto/bench`（评测最强）与 `auto/large`（上下文窗口最大）两个档位，策略库增加到 20 种 | `curl /v1/models` 可见；`x-omnigate-strategy: benchmark` 可按次覆盖 |
| 本地匹配 | 去前缀/日期/`-latest` 后精确匹配，再最长包含匹配；路由页显示本地模型对应的评测分 | `GET /api/leaderboard` 的 `matched`；ui-render 断言 |
| 控制台 | 路由页新增「模型偏好」「模型排行榜」两张卡片（上下移、抓取、本地匹配） | `node scripts/ui-render.mjs` 26/26 |

> v0.6 证据：`node test/suite.mjs` **89/89**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**。详见 [docs/MODEL-PREFS-v0.6.md](docs/MODEL-PREFS-v0.6.md)。

## v0.5.1 更新（2026-11-23）

| 领域 | 变更 | 证据 |
| --- | --- | --- |
| 兼容性 | 新增「未知模型兜底」：客户端把展示名（如「自己的」）当模型 ID 发送时，可按 `unknown_model` / `settings.unknownModel` 回落到 `auto`，并在 `x-omnigate-model-fallback` / `x-omnigate-model-requested` 标明；默认仍为严格 404 | `node test/suite.mjs` 的未知模型用例（含 `/v1/responses`） |
| 覆盖面 | 兜底同时作用于 `/v1/chat/completions`、`/v1/responses`、`/v1/completions`、Ollama 入口 | 线上 `curl` 两个入口各返回 200 + 回落头 |
| 流式兼容 | 修复中文模型名写入流式响应头 `x-omnigate-model` 时抛 `ERR_INVALID_CHAR` 导致 502 的问题：非 ASCII 一律 URI 编码 | 用 WorkBuddy 同款流式请求（Bearer sk-local、stream:true）实测 200 并收到 `data:` 内容 |
| 控制台 | 路由页新增「未知模型」下拉，保存走 `PUT /api/routing`；`GET /api/routing` 返回 `unknownModel` | `node scripts/ui-render.mjs` 26/26 |
| 配置 | 本机 `config/providers.json` 的 `settings.unknownModel` 设为 `auto`，WorkBuddy 可直接使用 | 8787 实测 200 |

> v0.5.1 证据：`node test/suite.mjs` **88/88**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**。

## v0.5 更新（2026-11-23）

对标 GitHub 上的免费 API / AI 网关项目（OmniRoute、LiteLLM、new-api、Portkey、one-api 等公开能力清单，clean-room 实现），补上「自动选路 + 策略可编排 + 内容守卫」三块。

| 能力 | 这一版做了什么 | 怎么验证 |
|---|---|---|
| 自动档位 | 8 个 `auto/*` 模型：`auto`、`auto/fast`、`auto/cheap`、`auto/coding`、`auto/offline`、`auto/smart`、`auto/lkgp`、`auto/free`；客户端只写模型名，网关实时挑平台与上游模型 | `curl /v1/models` 可见；suite「model=auto 自动挑选上游」 |
| 策略库 | 16 种策略：priority/cost/latency/free/reliability/quality/lkgp/round_robin/weighted/p2c/least-used/random/headroom/reset-aware/cache-affinity/smart；P2C 降低尾部延迟，smart 保留 10% 探索 | suite「auto 档位可见」；`/api/routing` 返回 strategies |
| 按请求覆盖 | `x-omnigate-strategy`、`x-omnigate-profile`、`x-omnigate-session`、`x-omnigate-client` 四个请求头，便于 A/B 与多客户端共用 | suite「策略可被请求头覆盖」 |
| 内容守卫 | 模型黑名单、输入/输出正则、PII 脱敏（邮箱/手机/卡号/sk-/Bearer）、输入上限；默认关闭，命中返回 403/413 与错误码 | suite「guardrails: 模型黑名单/输入规则/PII 脱敏」 |
| 管理面 | 88 条路由 / 26 分组；新增 `/api/guardrails`，`/api/routing` 增加 autoModels 与 strategies；契约见 [docs/API-v0.5.md](docs/API-v0.5.md) | `npm run docs:api` |
| 控制台 | 路由页新增「自动档位」「策略库」两张表，策略下拉改为服务端下发；设置页新增「内容守卫」卡片 | `npm run ui`（26 项，含路由/设置动态断言） |

> v0.5 证据：`node test/suite.mjs` **87/87**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**、`node scripts/ui-edit.mjs` **8/8**。路由说明见 [docs/ROUTING-v0.5.md](docs/ROUTING-v0.5.md)。

## v0.4 更新（2026-11-23）

| 能力 | 这一版做了什么 | 怎么验证 |
|---|---|---|
| 管理面 v2 | 新增 86 条管理端点，契约文档由路由表自动生成（`npm run docs:api` → `docs/API-v0.4.md`）；`/api/*`、`/admin/api/v2/*` 双挂载，旧 `/admin/api/*` 未命中 v0.3 处理器时自动回落 | `curl /api/health`、`curl /admin/api/backups` |
| 协议扩展 | 补齐 `/v1/responses`、`/v1/completions`、`/v1/rerank`、`/v1/search`、`/v1/usage`、`/v1beta/models/:m:countTokens`、Ollama `/api/*`、MCP `/mcp`（协议版本 2025-06-18） | `node test/suite.mjs` 的 responses/completions/Ollama/MCP 用例 |
| 密钥池 | `src/keys.mjs`：AES-256-GCM（主密钥 `data/.secret`），按 Key 记成功/失败/429 冷却与用量；无 Key 时回落配置 Key | 管理面 `/api/keys`、`/api/penalty-inspector` |
| 路由编排 | 6 套内置档位（均衡/免费优先/省钱/速度/可靠/轮询）、粘性会话 30 分钟、降级链、模型组、额度预测；评分含稳定性与惩罚衰减 | `/api/profiles`、`/api/routing`、`/api/quota-forecast` |
| 数据与运维 | 备份创建/下载/恢复/删除/定时（小时）、上下文压缩预览与配置、分享链接令牌（明文只回一次）、请求逐跳 attempts 回放与 `/logs/:id/trace` | `/api/backups`、`/api/compression/preview`、`/api/url-tokens` |
| 控制台 | 7 页 → **10 页**（概览/快速接入/模型/提供商/上游密钥/路由与降级/分析与额度/请求日志/调试台/设置与备份）；旧深链 `#quota/#backups/#cache/#compression` 自动别名；控制台统一注入 `x-admin-token`，后退键恢复可用 | `npm run ui`（26 项，含四个新页动态数据断言） |
| 硬化 | 请求体上限 25 MB（`REQUEST_BODY_LIMIT_MB`，413 `request_too_large`）、端口占用自动 +1 回退、备份文件名与恢复校验 | suite 84/84、smoke 16/16 |

> v0.4 证据：`node test/suite.mjs` **84/84**、`node scripts/smoke.mjs` **16/16**、`node scripts/ui-render.mjs` **26/26**；契约见 [docs/API-v0.4.md](docs/API-v0.4.md)、控制台见 [docs/UI-v0.4.md](docs/UI-v0.4.md)、自验见 [VERIFY.md](VERIFY.md)。

## v0.3 更新（2026-11-22）

| 能力 | 这一版做了什么 | 怎么验证 |
|---|---|---|
| 智能路由 | 请求先做**硬过滤**（协议/能力/视觉/上下文/Key/冷却），再按复杂度分档打分（成本、EWMA 延迟、免费额度、稳定性），响应头 `x-omnigate-decision` 给出选中理由；预算护栏与 `quota` 策略用真实用量 | `GET /admin/api/explain` 或看响应头；`OMNIGATE_ROUTE_LEGACY=1` 一键回退 |
| 傻瓜化 | 首启 **3 步向导**（选平台 → 粘贴 Key 并连通测试 → 复制地址/Key 并真实试跑）；「快速接入」双 Tab：平台取 Key / 客户端接入（6 类客户端片段） | 打开控制台或 `GET /admin/api/onboarding` |
| 可诊断 | `/admin/api/{diagnose,advice,clients}` 给出 10 项体检、按优先级排序的建议、可直接粘贴的客户端配置 | 控制台「运行洞察/体检抽屉」 |
| 可解释、可回放 | 每条请求把路由决策（候选、排除原因、选中理由）与策略写进账本 `route_json/strategy`，日志里可回看 | `GET /admin/api/logs?limit=1` |
| 安全加固 | Host 白名单（防 DNS 重绑定）、CSP/`x-frame-options`/`nosniff`、管理 API 可选 token、控制台响应 `no-store` | 测试用例与 `curl -H 'Host: evil.example'` → 403 |
| 界面 | 七页重构：概览 / 快速接入 / 提供商 / 额度与用量 / 请求日志 / 访问密钥 / 调试台；亮暗主题、移动端侧栏、向导与体检抽屉 | `npm run ui`（无头浏览器 17 项断言） |

> 所有新增能力都有回归与证据，见 [VERIFY.md](VERIFY.md) 的 v0.3 章节；设计与取舍见 [docs/PRD-v0.3.md](docs/PRD-v0.3.md)、[docs/V0.3-REVERSE-DEEP-REPORT.md](docs/V0.3-REVERSE-DEEP-REPORT.md)。

## v0.3.2 修复（2026-11-22，最新）

修复「商汤 / 魔塔等平台接入后无法修改」：提供商表格每行新增 **编辑** 按钮，点开自动回填协议、Base URL 与模型；API Key 留空表示**保留原 Key**，粘贴新 Key 则替换。快速接入页已接入的平台卡片新增「改地址 / 模型」直达同一表单。后端同 ID 更新时把空 Key 视为保留，不再误报 `NO_API_KEY`；更新仍会真实探测（可取消勾选）并写回配置。控制台「一键体检」也新增了**上游实际可用性**检查：最近至少 3 次调用里失败率 ≥50% 时直接标红，不再只看配置齐全就报「可用」。

> **为什么原版客户端能用、OmniGate 可能不能？** 现场对比确认：两套配置里的商汤/魔搭 Key 完全相同（SHA-256 一致），但原版此刻出字走的是它自己的云端官方通道（响应 `model: 官方 · glm-5.3-flash`，日志里 `channel-proxy` 返回 200），并不是这两把 Key 的直连额度。同一时刻直连商汤返回 429（`rps exhausted` / `token plan entitlement exhausted`），直连魔搭返回 403（`魔粒限制使用至 2026-11-24 20:25`）。OmniGate 只使用你配置的上游 Key，不复用原版私有中转；上游限额恢复或换成别的平台 Key 后即可用。控制台的「调用记录」会显示真实上游原因与冷却时间，不会把限流伪装成可用。

## v0.3.1 修复（2026-11-22）

修复 0.3.0 安装包在部分机器上抛 `System.UnauthorizedAccessException`：从受限目录构建出的 exe 带 Windows「低完整性」标签，无法写入 `%LOCALAPPDATA%` 等 Medium 完整性目录。0.3.1 在构建时把 Setup / 启动器 / 卸载器显式标记为 Medium 并断言；安装失败时也会给出可操作提示并写日志。C 盘与 D 盘两个安装路径均完成静默安装、启动、`/health` 与停止验证。

---
## 0. 装到电脑上（不用装 Node）

| 想做的事 | 用哪个 | 怎么做 |
|---|---|---|
| 像普通软件一样装上 | `dist/OmniGate-Setup-0.3.2.exe`（32.8 MB） | 双击 → 下一步 → 装完自动打开控制台。免管理员，内置 Node 运行时 |
| 不装、放 U 盘里跑 | `dist/OmniGate-0.3.2-portable.zip`（32.8 MB） | 解压即用，数据留在解压目录 `data\` |
| 从源码跑（改代码用） | 本仓库 | `node src/server.mjs`，见第 3 节 |
| 重新打安装包 | `packaging/build-installer.mjs` | `npm run build:installer`，产物在 `dist/` |
| 校验下载 | `dist/SHA256SUMS.txt` | `sha256sum -c SHA256SUMS.txt`；哈希以该文件为准（构建时生成） |

安装位置：程序 `%LOCALAPPDATA%\Programs\OmniGate`，数据 `%LOCALAPPDATA%\OmniGate`（`providers.json` / `omnigate.db` / `server.log`），卸载不删数据。
**完整图文步骤、静默参数、常见问题见 [安装与首次使用](docs/INSTALL.md)。**

### 首次三步

1. 打开 `http://127.0.0.1:8787`（启动器会自动用 Edge/Chrome 应用窗口打开）。
2. 首启向导会直接弹出：选一家平台（商汤免注册最快）→ 按步骤拿 Key → 粘贴后点「测试并保存」。已有 Key 就点「跳过，直接接客户端」。
3. 在向导第 3 步复制 Base URL 与 Key，或到「调试台」发一句话验证；客户端 Base URL 填 `http://127.0.0.1:8787/v1`，未开启鉴权时 Key 填 `sk-local`。

---

## 1. 它解决什么

| 痛点 | OmniGate 的做法 |
|---|---|
| 各家协议不同（OpenAI / Anthropic / Gemini） | 三进三出**全向协议翻译**，含 SSE 流式与工具调用 |
| 供应商挂了一家就全线崩 | 候选链 + 能力过滤 + 熔断器 + 自动回退 |
| 不知道钱花在哪 | SQLite 账本逐请求记账（token、单价、成本、延迟、错误） |
| 多人共用一套 key，出事查不到人 | 虚拟 Key：预算 / RPM / 模型白名单 / 吊销，明文只回一次 |
| 同一问题重复付费 | 精确缓存 + **语义近似缓存**（措辞/大小写不同也能命中），可挂 Redis 做跨实例 L2 |
| 出问题无法复盘 | 请求体留存 + 一键回放 + **两条请求逐行 diff** + 内置对话台 |
| 监控系统无处对接 | Prometheus `/metrics` + 管理 API + 内置仪表盘 |
| 不想开终端 | `启动网关.cmd` 双击即起，自动用 Edge/Chrome 应用窗口打开控制台 |

---

## 2. 架构

```
        ┌──────────── 入口（协议 = 你说的） ────────────┐
        │ /v1/chat/completions      OpenAI              │
        │ /v1/messages              Anthropic           │
        │ /v1beta/models/{m}:generateContent  Gemini    │
        └───────────────────┬───────────────────────────┘
                            ▼
                   ┌─────────────────┐
                   │  统一 IR 中间层  │  system / messages / parts
                   │  (ir.mjs)       │  text·image·tool_call·tool_result·reasoning
                   └────────┬────────┘
             ┌──────────────┼───────────────┐
             ▼              ▼               ▼
       ┌──────────┐   ┌──────────┐   ┌──────────┐
       │ 鉴权/预算 │   │ 路由/熔断 │   │ 缓存     │
       │ auth.mjs │   │router.mjs│   │cache.mjs │
       └────┬─────┘   └────┬─────┘   └────┬─────┘
            └──────────────┼──────────────┘
                           ▼
                  ┌──────────────────┐
                  │  出口适配器       │  provider.protocol 决定
                  │ openai/anthropic │  openai.mjs / anthropic.mjs / gemini.mjs
                  │      /gemini     │
                  └────────┬─────────┘
                           ▼
              ┌────────────────────────┐
              │ 账本 / 指标 / 日志 / 回放 │ ledger · metrics · admin API · UI
              └────────────────────────┘
```

**IR 是唯一事实**：入口解析成 IR，路由只看 IR 的结构与能力需求，出口再把 IR 编码成目标协议。新增一家供应商 = 实现一个 `parse/build` 适配器，路由、账本、控制台全部复用。

---

## 3. 三步接入（傻瓜模式）

```bash
cd omnigate
npm run setup        # 选平台 → 自动打开注册页 → 粘贴 Key → 实时探测 → 写入配置
npm start            # 控制台 http://127.0.0.1:8787/
```

Windows 下也可以直接**双击 `启动网关.cmd`**：它会拉起服务、等健康检查通过、再用 Edge/Chrome 的 `--app` 模式打开一个无地址栏窗口（等价 `npm run launch`；加 `-- --no-open` 则不自动开窗）。没配 Key 时它会先提示跑向导。

`npm run setup` 实际做了什么：打开对应平台的 Key 页面 → 接收你粘贴的 Key → 真实发起 `GET /models` 与一次 1-token 对话 → 把上游错误翻成中文诊断（Key 无效 / 额度受限 / 模型无提供方 / 网络不通）→ 成功后写入 `config/providers.json`，并把 `auto` 别名指向探测通过的模型。探测失败也会保存配置并说明是不是平台侧限制（例如魔塔的"魔粒"额度），额度恢复后直接可用，无需重跑。

接了两家以上 → `auto` 自动故障转移（默认让最后探测通过的平台接管，`--keep-alias` 可保留原指向）；只想用一家也行。手工配置以 `config/providers.template.json` 为模板（商汤/魔搭的 Base URL 已填好，只留 Key）。

### 控制台：七个页面，一条龙走完（`npm start` → http://127.0.0.1:8787/）

| 页面 | 深链 | 你在这页做什么 |
|---|---|---|
| 概览 | `#overview` | 首屏就是**3 步向导入口 + 接口地址 + Key + 可复制 curl**；KPI（今日请求/Token/平台/成本）；免费池三档；运行洞察；最近调用 |
| 快速接入 | `#guide` | **平台 / 客户端双 Tab**：17 家平台的分布注册指引（每步点哪里、预计耗时、额度口径、是否要代理/绑卡），粘贴 Key 当场「测试并保存」；另一 Tab 给 Cherry Studio / ChatBox / LobeChat / Open WebUI / Cline / Claude Code 等 6 类客户端的一键片段与自检三问 |
| 提供商 | `#providers` | 已接入平台表格（协议、模型数、Key 状态、所属池），行内「编辑/测试/删除」；编辑自动回填，Key 留空=保留原 Key；表单可从目录下拉选平台，或手填自定义 OpenAI 兼容端点 |
| 额度与用量 | `#quota` | 今日请求/输入/输出 Token/冷却中模型；7/30 天趋势与成本；按平台列额度周期、用量条、池标签、冷却倒计时 |
| 请求日志 | `#logs` | 按平台/条数筛选，点行看详情（IR、上游、usage、成本、耗时、**路由决策**），可回放与逐行 diff |
| 访问密钥 | `#keys` | 签发带预算 / RPM / 模型白名单的 Key（明文只显示一次），列表内即时吊销 |
| 调试台 | `#play` | 不装客户端直接在页面里发消息、切流式、调 temperature，右侧看落到了哪个供应商、耗时、缓存命中与路由理由 |

右上角可切换**亮/暗主题**（记忆在 localStorage），左侧导航常驻，深链可直接分享某一页。
管理 API 全部不带明文 Key：`GET /admin/api/catalog|guide|quota|usage|overview`。

> 页面自己也是「零依赖」：单文件 `ui/index.html`，没有构建步骤、没有 CDN，离线可用。

![概览（v0.3）](docs/screenshots/v03-overview.png)

![3 步向导](docs/screenshots/v03-wizard.png)

![快速接入](docs/screenshots/v03-guide.png)

![额度与用量](docs/screenshots/v03-quota.png)

![深色主题](docs/screenshots/v03-dark.png)

> 以上为无头 Edge 执行页面真实 JS 后的实拍（mock 上游、真实配置形状），不是设计稿；窄屏见 `docs/screenshots/v03-mobile.png`。

### 免费平台池：17 家目录，一条命令加一家

`config/catalog.json` 内置 17 家「有官方免费额度或免费模型」的平台（13 家免费 / 3 家试用 / 1 家付费对照），每家都带注册取 Key 地址、Base URL、免费机制、是否需要代理或绑卡、以及最近一次核查状态。

```bash
npm run setup -- --list                                    # 看目录（含免费机制与可达性）
npm run setup -- --id sensenova --key sk-xxx               # 接一家（真实探测后写配置）
npm run setup -- --ids sensenova,openrouter --keys sensenova=sk-1,openrouter=sk-or-2   # 批量
npm run doctor                                             # 体检所有已接入平台（可用模型/耗时/429 诊断）
```

| 平台 | 免费机制（以平台控制台为准） | 本机可达性 |
|---|---|---|
| 商汤日日新 `sensenova` | Token Plan 公测 ¥0，5 小时/每周积分，分通用池与商汤专属池 | **Key 实测可对话**（flash-lite） |
| 魔搭 `modelscope` | 每日魔粒/积分换推理额度 | 公开模型表可达；本机账号额度受限中 |
| OpenRouter `openrouter` | 17 个 `:free` 模型 + `openrouter/free` 路由 | 公开模型表可达 |
| OpenCode Zen `opencode-zen` | `-free` 模型与 big-pickle 免费，约 30 RPM / 500 RPD | 公开模型表可达 |
| 智谱 `bigmodel` | GLM-4-Flash / GLM-Z1-Flash / GLM-4.7-Flash 等永久免费 | 需 Key，国内直连 |
| 硅基流动 `siliconflow` | 一批 10B 以下模型 0 元 | 需 Key，国内直连 |
| Agnes / 幻城 / 讯飞 Lite | 全免费 / 每日签到 / Lite 免费 | 需 Key |
| 阿里百炼 / Gitee 方舟 / NVIDIA NIM | 新人各模型约 100 万 token / 每日 100 次 / 开发者额度 | 需 Key |
| 蚂蚁百灵 `ant-ling` | 每日 50 万 token（需绑支付宝，不扣款） | 需 Key |
| Groq / Gemini | Free Plan / AI Studio 免费层 | 本机需代理 |

**为什么原软件看起来「两个账号 ≈ 无限 tokens」？** 因为它是把 N 家平台各自的免费/试用额度**聚合成一个 OpenAI 兼容端点**，再在限额内做自动切换：单家一天给 50 万～100 万 token，几家叠起来对个人对话量就显得「用不完」。这里没有破解，也没有共享号池——只是「多供应商 + 失败转移」的路由问题。

**但它不是真的无限**，别被宣传骗了：
- 免费池几乎都按 RPM / 日限 / 周限分发，撞上就是 `429 rpm exhausted` / `entitlement exhausted`（本项目会照实透传并换候选）；
- 免费模型会轮换、下架、降级，目录里的 `verifiedAt` 只是核查时间，不是承诺；
- 部分平台要代理、要绑卡、要实名，条款也禁止多账号刷额度和转售——本项目不提供这类能力，只做「一平台一账号 + 官方额度内的路由」。

### 免费额度池：一个模型名，用完自动换

接了两家以上免费平台后，网关会按目录里的 `freeQuota` 合成三个只读别名（同名用户别名优先；管理 API 会拒绝覆盖，返回 `400 RESERVED_ALIAS`）：

| model | 内容 | 适合 |
|---|---|---|
| `free/auto` | 全部免费对话模型，按重置周期排序 | 默认，什么能用就用什么 |
| `free/smart` | 只留大模型（排除 flash/lite/turbo/mini 等） | 要质量 |
| `free/fast` | 只留小而快（匹配 flash/lite/turbo/mini/fast/nano 等） | 要低延迟 |

排序规则：**5 小时窗口 < 每日 < 每周 < 每月 < 长期**，快过期的先用；同一模型只保留重置最快的平台；`category=trial` 或 `billingRisk` 的平台默认不进池（会从免费转付费，属于地雷）。

额度用尽时不再硬撞：上游错误里的重置时间会被解析（`2026-11-24 20:25` / `retry-after` / `reset in 2 hours`），对「平台+模型」这一对精确冷却，冷却期间直接跳过；全部候选都冷却时软失败（仍会尝试，避免停摆）。

```bash
npm run free        # 打印三个池：每家平台、重置周期、模型数
```

控制台概览新增「免费池」卡片（三池模型数与平台分布）与「冷却中」列表；管理端点 `GET /admin/api/free-pool`、`GET /admin/api/cooldowns`。

> 诚实边界：冷却状态在内存里，重启清零（重启后第一次撞 429 会重新学）；上游不返回重置时间时只能按类别估（429+RPM=60s、429=30min、402=6h、403+额度关键词=6h）。
### 共享给别人用（托管模式，用户零配置）

```bash
npm run share                                    # 监听 0.0.0.0 + 开启虚拟 Key 鉴权
npm run key -- --name 小王 --budget 2 --rpm 60    # 签发一把 og- 开头的 Key
```

用户侧只要两行：`Base URL = http://你的地址:8787/v1`、`API Key = og-...`——不用注册任何模型平台、不用装任何东西。预算（美元）、RPM、可用模型都在网关侧约束，越界返回 402/429 并记账。

### 直接调 API

```bash
curl http://127.0.0.1:8787/v1/chat/completions \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer og-你的虚拟key' \
  -d '{"model":"auto","messages":[{"role":"user","content":"用一句话解释网关"}]}'
```

同一个网关，Anthropic 协议入口：

```bash
curl http://127.0.0.1:8787/v1/messages \
  -H 'content-type: application/json' \
  -H 'x-api-key: og-你的虚拟key' \
  -d '{"model":"auto","max_tokens":256,"messages":[{"role":"user","content":[{"type":"text","text":"hi"}]}]}'
```

Gemini 协议入口：

```bash
curl 'http://127.0.0.1:8787/v1beta/models/auto:generateContent' \
  -H 'content-type: application/json' -H 'x-api-key: og-...' \
  -d '{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}'
```

三者可以交叉：OpenAI 入口 → Anthropic 上游、Anthropic 入口 → Gemini 上游，工具调用与流式都能翻译。

控制台「路由与供应商」里每个供应商有 **测试** 按钮，点一下即真实复测（走 `/admin/api/providers/:id/test`），结果以 toast 显示中文诊断。

---

## 4. 配置

`config/providers.json`：

```jsonc
{
  "providers": {
    "deepseek": {
      "baseUrl": "https://api.deepseek.com/v1",
      "protocol": "openai",              // openai | anthropic | gemini
      "apiKeyEnv": "DEEPSEEK_API_KEY",   // 优先读环境变量，其次 apiKey
      "models": ["deepseek-chat"],
      "capabilities": ["text", "tools"], // text | tools | vision | long
      "priority": 10,                    // 越小越优先
      "pricing": { "input": 0.27, "output": 1.1 },  // 美元 / 百万 token
      "timeoutMs": 120000
    }
  },
  "aliases": {
    "auto":  { "candidates": [
                 { "provider": "deepseek", "model": "deepseek-chat" },
                 { "provider": "zhipu",    "model": "glm-4-plus" }
               ], "strategy": "priority" },
    "cheap": { "provider": "deepseek", "model": "deepseek-chat" },
    "claude-*": { "provider": "anthropic", "model": "{model}" }   // 通配别名
  }
}
```

- **别名**：单目标 / 候选链（自动回退）/ 通配前缀（`claude-*`）/ `{model}` 透传。
- **策略**：`priority` `cost` `latency` `quota` `round_robin`；可按请求覆盖：`x-omnigate-strategy: cost`。
- **环境变量**：`OMNIGATE_CONFIG` `OMNIGATE_PORT` `OMNIGATE_HOST` `OMNIGATE_LEDGER` `OMNIGATE_AUTH`（`1` 即开启虚拟 Key 鉴权）。

缓存与 Redis（可选，`settings.cache`）：

```jsonc
{
  "settings": {
    "cache": {
      "enabled": true, "ttlSeconds": 300, "maxEntries": 500,
      "semantic": { "enabled": true, "threshold": 0.92, "maxCandidates": 300 },
      "redis": { "enabled": false, "host": "127.0.0.1", "port": 6379, "prefix": "omnigate:", "ttlSeconds": null }
    }
  }
}
```

语义缓存只对 `temperature <= 0.3`（或未指定）的请求生效，按模型隔离、只和同模型比；Redis 断开时自动降级为未命中，不影响请求。

---

## 5. API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/chat/completions` | OpenAI 协议入口（流式 / 非流式 / 工具调用） |
| POST | `/v1/messages` | Anthropic 协议入口 |
| POST | `/v1beta/models/{m}:generateContent` | Gemini 协议入口 |
| POST | `/v1/embeddings` | 向量接口透传（走 OpenAI 兼容供应商） |
| GET | `/v1/models` | 模型与别名清单 |
| GET | `/health` `/metrics` | 健康检查 / Prometheus |
| GET | `/healthz` `/livez` | 就绪探针（含 SQLite 检查）/ 存活探针 |
| GET | `/admin/api/stats?since=24h` | 聚合统计（token / 成本 / 延迟 / 错误 / 供应商分布） |
| GET | `/admin/api/logs?limit=50`、`/logs/:id` | 请求日志 / 单条详情 |
| POST | `/admin/api/replay/:id` | 回放历史请求 |
| GET / POST | `/admin/api/keys` | 列出 / 签发虚拟 Key |
| DELETE | `/admin/api/keys/:id` | 吊销 Key |
| GET | `/admin/api/providers` | 供应商与别名（自动隐藏明文 key） |
| POST / DELETE | `/admin/api/aliases` | 运行时增删别名，并写回配置文件 |
| GET | `/admin/api/diff?a=<id>&b=<id>` | 两条历史请求逐行 diff（请求体按 JSON 格式化后比较） |
| GET | `/admin/api/overview` | 首页聚合：本地地址、Key 数、免费池、今日用量、最近调用 |
| POST / DELETE | `/admin/api/providers`、`/admin/api/providers/:id` | 同 ID POST 即更新：`apiKey` 留空/缺省保留原 Key，传新值则替换；成功后写回配置并即时生效；DELETE 删除 |
| GET | `/admin/api/quota` | 额度看板：每家平台今日 requests/tokens/cost/errors、冷却中模型、所属池 |
| GET | `/admin/api/usage?days=7` | 近 N 天序列 + 按平台 / 按模型聚合（1–60 天） |
| GET | `/admin/api/guide` | 注册指引：17 家分步说明、额度口径、注册链接与当前接入状态 |

响应头：`x-omnigate-request-id`、`x-omnigate-provider`、`x-omnigate-upstream-model`、`x-omnigate-cache`（`exact` / `semantic`，仅命中时出现）。

**错误码**：`AUTH_MISSING`/`AUTH_INVALID`(401)、`BUDGET_EXCEEDED`(402)、`MODEL_FORBIDDEN`(403)、`RATE_LIMITED`(429，带 `Retry-After`)、`MODEL_NOT_FOUND`(404)、`UPSTREAM_FAILED`(502)、`NO_API_KEY`(400，供应商缺 Key)。

**管理 API**：`GET /admin/api/providers`（含 `hasKey`）、`POST /admin/api/providers/:id/test`（真实探测 + 中文诊断）、`GET /admin/api/stats|logs`、`POST /admin/api/keys`、`POST/DELETE /admin/api/aliases`、`POST /admin/api/replay/:id`、`GET /admin/api/catalog`、`GET /admin/api/free-pool`、`GET /admin/api/cooldowns`。

---

## 6. 安全

- 虚拟 Key 明文**只在创建时返回一次**，库中仅存 `sha256`。
- 预算（402）+ RPM 滑窗限流（429）+ 模型白名单（403）+ 即时吊销。
- 管理 API 与仪表盘默认无鉴权 → **只监听 127.0.0.1**；对外请置于反向代理 + 鉴权之后。
- 请求体默认留存最近 8KB 供回放；不需要时把 `log.requestBodies` 设为 `false`。
- 上游 key 只从环境变量 / 配置文件读取，不会出现在任何 API 响应或日志里。

---

## 7. 测试与验证

```bash
node test/suite.mjs      # 92 个单元 + 端到端用例（跨协议、流式、回退、鉴权、限流、中断、嵌入、供应商自检、语义/Redis 缓存、平台目录、免费池与额度冷却、auto/bench 深回退、全网发现与补 Key、控制台管理 API）
npm run smoke            # 16 项进程级冒烟（真实 HTTP、真实子进程，含控制台脚本语法）
npm run free             # 打印免费池（free/auto · free/smart · free/fast）
npm run ui               # 26 项控制台真机渲染（无头 Edge/Chrome 执行页面 JS，断言十个页面能落地、KPI 真出数、指引 17 张卡、免费节点发现区与表单/按钮在位、深链页侧栏状态也刷新）
npm run ui:edit          # 8 项真实浏览器交互：点编辑→回填→改模型→保存→校验 Key 未被清空
node scripts/bench.mjs   # 并发压测：吞吐 / 分位延迟 / 账本一致性
node scripts/start-watchdog.cjs  # 生产启动：healthz 守护 + 异常自动拉起
npm run verify           # test + smoke + ui + ui:edit（一条命令全绿，142 例）
```

证据与结果见 [VERIFY.md](./VERIFY.md)。

---

## 8. 目录

```
src/
  server.mjs         HTTP 服务、代理主流程、流式管道、管理 API
  translate.mjs      适配器注册表 + 能力推导
  ir.mjs             统一中间表示
  adapters/          openai.mjs / anthropic.mjs / gemini.mjs
  router.mjs         候选解析、能力过滤、打分、熔断、回退
  auth.mjs           虚拟 Key、预算、RPM、模型白名单
  ledger.mjs         SQLite 账本与 Key 表
  cache.mjs          精确缓存（LRU + TTL）+ 语义近似缓存 + Redis L2
  redis.mjs          零依赖 RESP2 客户端（跨实例缓存共享）
  probe.mjs          供应商真实探测（models + 1-token 对话）与中文诊断
  catalog.mjs        免费平台目录加载、分组、转 provider 配置、与控制台合并（不泄露 Key）
  guide.mjs          注册指引加载，与目录 + 当前配置合并成控制台视图（17 家分步说明）
  freepool.mjs       免费池合成（free/auto·smart·fast）、按重置周期排序、排除付费地雷
  quota.mjs          额度错误归类 + 重置时间解析（日期 / retry-after / 相对时间 / 类别兜底）
  metrics.mjs        Prometheus 文本输出
  sse.mjs            SSE 解析 / 编码
  config.mjs         配置加载、深合并、env 覆盖
ui/index.html        单文件控制台（概览 / 快速接入 / 提供商 / 额度与用量 / 请求日志 / 访问密钥 / 调试台；向导+体检抽屉+亮暗主题）
smart.mjs            智能路由：上下文/视觉/代码/复杂度分析 + 候选打分与解释
onboarding.mjs       客户端片段 / 体检 / 上手进度 / 建议四件套
test/                mock 上游 + mock Redis + 用例
scripts/             setup（目录驱动向导）/ doctor（全平台体检）/ free（打印免费池）/ issue-key / share（托管模式）/ launch（桌面启动）/ smoke / ui-render / ui-edit / bench / mock-run
packaging/           Windows 安装器源码（C# 5，csc 编译）+ build-installer.mjs（组装 dist/）
docs/                INSTALL.md（安装指引）+ screenshots/（控制台实拍）
config/              catalog.json（17 家免费平台目录）/ guide.json（17 家分步注册指引）/ providers.template.json（两平台模板）/ 生成的 providers.json
```

---

## 9. 与同类方案的差异

| | OmniGate | One-API / new-api | LiteLLM |
|---|---|---|---|
| 运行时依赖 | **0**（Node 内置即可跑） | Go + 数据库 + 前端 | Python + 依赖栈 |
| 协议翻译 | **三向全向**（OpenAI ↔ Anthropic ↔ Gemini，含流式） | 以 OpenAI 为中心 | 多向（较重） |
| 中间表示 | **显式 IR**，适配器可插 | 结构耦合较紧 | 内部模型较大 |
| 熔断 / 回退 | 内置熔断器 + 候选链 | 有重试 / 渠道 | 有 fallback |
| 账本 | SQLite 单文件 | MySQL / PG | 需外部 |
| 回放 | 请求体 + 一键回放 + 请求间 diff | 有限 | 无 |
| 缓存 | 精确 + 语义近似 + Redis L2 | 精确 | 有缓存，需配置 |
| 免费额度池 | **内置**：17 家目录 + `free/auto·smart·fast` + 按重置周期排序 + 模型级冷却 | 需手工建渠道 | 需手工配置 |
| 内置调试 | 对话台（流式渲染）+ 供应商自检按钮 | 有调试页 | 需外部工具 |
| 定位 | 单机 / 边缘 / 自用，可读可改 | 多租户运营平台 | 企业代理 |

取舍：**不做计费商城、不做多租户运营 UI**，把「协议、路由、账本、可观测」做到单文件可审计。

---

## 10. 边界（重要）

- 本网关**只是路由器**：额度、计费、条款来自你配置的上游供应商。请勿用它绕过限流、批量注册套取免费额度或转售账号 —— 那违反上游条款，也可能违法。
- 想省钱的正当做法：用自己多个**合法**账号 / 供应商做成本路由、开缓存、按能力选便宜模型。
- 上游协议可能变化，适配器需按官方文档维护；本项目不含任何厂商的私有接口。
---

## 11. 作者与授权

| 项 | 内容 |
| --- | --- |
| 作者 | **看月亮的三十三** |
| 著作权 | Copyright (c) 2026 看月亮的三十三，作者保留全部著作权 |
| 开源协议 | [MIT License](LICENSE) —— 允许使用、修改、商用、再分发、闭源集成 |
| 唯一要求 | 保留版权声明与许可声明；不得声称本软件由你所创作 |
| 商标与命名 | "OmniGate" 名称与作者署名为作者所有，未经授权不得用于暗示官方背书 |

> 换句话说：**你可以拿它赚钱，但你不能说这是你写的。** 这句话在 MIT 协议下是成立的——
> MIT 只限制「版权声明必须保留」，不限制商用。若你需要「禁止商用」，那要换 AGPL-3.0 或 BSL，
> 代价是很多公司会直接不用你的项目；当前版本按 MIT 发布。