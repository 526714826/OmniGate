# Changelog

版本更新记录（倒序，最新在前）。产品功能说明见 [README.md](README.md)。

---

## v0.9.2 更新（2026-11-25）

把 **dsh-our-free-model** 插件的两条免登录车道接进 Gate33：**OpenCode Zen** 与 **Kilo Gateway**。新增的不是“模型名字清单”，而是能真正跑通请求的协议指纹与可用性判定。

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

> **为什么原版客户端能用、Gate33 可能不能？** 现场对比确认：两套配置里的商汤/魔搭 Key 完全相同（SHA-256 一致），但原版此刻出字走的是它自己的云端官方通道（响应 `model: 官方 · glm-5.3-flash`，日志里 `channel-proxy` 返回 200），并不是这两把 Key 的直连额度。同一时刻直连商汤返回 429（`rps exhausted` / `token plan entitlement exhausted`），直连魔搭返回 403（`魔粒限制使用至 2026-11-24 20:25`）。Gate33 只使用你配置的上游 Key，不复用原版私有中转；上游限额恢复或换成别的平台 Key 后即可用。控制台的「调用记录」会显示真实上游原因与冷却时间，不会把限流伪装成可用。

## v0.3.1 修复（2026-11-22）

修复 0.3.0 安装包在部分机器上抛 `System.UnauthorizedAccessException`：从受限目录构建出的 exe 带 Windows「低完整性」标签，无法写入 `%LOCALAPPDATA%` 等 Medium 完整性目录。0.3.1 在构建时把 Setup / 启动器 / 卸载器显式标记为 Medium 并断言；安装失败时也会给出可操作提示并写日志。C 盘与 D 盘两个安装路径均完成静默安装、启动、`/health` 与停止验证。

---
