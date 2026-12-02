# 免费节点（v0.7）

> 零账号可用：全新安装、一条 Key 都没填时，也能先跑通一次对话；有 Key 时免费节点与账号额度叠加。

> **v0.9.2 当前清单（2026-11-25）**：内置 13 个 keyless 来源（9 公网 + 4 本机）。下方 v0.7 表格是历史清单，当前新增以本表为准。

| id | 名称 | 地址 | 模型 / 说明 |
| --- | --- | --- | --- |
| pollinations | Pollinations | https://text.pollinations.ai | `chatPath=/openai`，openai-fast 等 |
| llm7 | LLM7 | https://api.llm7.io/v1 | gpt-oss:20b、codestral-latest |
| ovh-ai | OVH AI Endpoints | https://oai.endpoints.kepler.ai.cloud.ovh.net/v1 | 6 个文本模型 |
| ovh-vision | OVH Vision | 同上 | Qwen2.5-VL-72B-Instruct 等视觉模型 |
| blockrun | BlockRun | https://blockrun.ai/api/v1 | nvidia/nemotron-3.5-lightning、nvidia/nemotron-3.5-bolt、poolside/laguna-xs-2.1 |
| vireonix | Vireonix | https://vireonix.ai/v1 | auto（1M 上下文） |
| chat-at | ch.at | https://ch.at/v1 | auto（/models 是 HTML，静态声明） |
| kilo | Kilo Gateway | https://api.kilo.ai/api/gateway/v1 | 10 个免费模型：kilo-auto/free、reflection/beam-free、openrouter/free、ernie-5.5-flash、flint-v1.0、nemotron-3.5-lightning/super-vl、nemotron-3-ultra-550b、nemotron-3-nano-omni、glyph-cluster |
| opencode-free | OpenCode Zen（免登录） | https://opencode.ai/zen/v1 | 11 个 0 价模型（含 big-pickle）；需官方客户端指纹 + tools 四件套；当前出口 429，探活判 down，恢复额度后自动可用 |
| ollama-local | 本机 Ollama | http://127.0.0.1:11434/v1 | 本地推理 |
| lmstudio-local | 本机 LM Studio | http://127.0.0.1:1234/v1 | 本地推理 |
| jan-local | 本机 Jan | http://127.0.0.1:1337/v1 | 本地推理 |
| llamacpp-local | 本机 llama.cpp | http://127.0.0.1:8080/v1 | 本地推理 |

2026-11-25 真机（v0.9.2）：`/api/free-nodes` total=30、ok=8、enabled=true；`/api/providers` 10 个（modelscope、sensenova + 8 个公网 keyless）。BlockRun 三模型、Vireonix auto、ch.at auto、Kilo 十模型（抽测 ernie/openrouter/lightning）均实测 chat 200；opencode-free 为 `down / chat HTTP 429`；LLM7 曾 timeout，本轮已恢复。已知免费模型所属 keyless 节点不可用时返回 503，不静默换模型。`/models` 200 不代表能对话，带 `probeChat` 的节点会被再打一次最小 chat，429/401 直接判 down。

## 1. 它是什么

免费节点是一类 **keyless 上游**：不需要登录、不需要 API Key，直接说 OpenAI 兼容协议。网关把它们当作普通 provider 接入统一选路、记账、重试与熔断。

v0.7 当时内置 5 个来源（当前 13 个，见顶部）：

| id | 名称 | 地址 | 类型 |
| --- | --- | --- | --- |
| pollinations | Pollinations（免登录） | https://text.pollinations.ai | 公网 keyless，OpenAI 兼容（chatPath=/openai） |
| ollama-local | 本机 Ollama | http://127.0.0.1:11434/v1 | 本地推理 |
| lmstudio-local | 本机 LM Studio | http://127.0.0.1:1234/v1 | 本地推理 |
| jan-local | 本机 Jan | http://127.0.0.1:1337/v1 | 本地推理 |
| llamacpp-local | 本机 llama.cpp | http://127.0.0.1:8080/v1 | 本地推理 |

本机服务没装只会显示 down，不报错、不影响其它来源。

## 2. 开关与探活

- 配置：`settings.freeNodes = { enabled: true, probeOnStartup: true }`；运行期开关写入 SQLite（`free_nodes_enabled` / `free_nodes_auto_probe`），优先级高于配置文件。
- 启动探活：服务启动时并发探测所有启用节点，只有 `status=ok` 的节点会并入 provider 列表；不可用节点不会污染路由。
- 手动探活：`POST /api/free-nodes/refresh` 重新探测并同步 provider；单个节点 `POST /api/free-nodes/:id/probe`。
- 探活成功后会用 `modelsUrl`（或 OpenAI 兼容的 `/models`）拉取模型清单，最多保留 80 个。

## 3. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/free-nodes | 汇总（total/ok/enabled/autoProbe）+ 节点明细 |
| GET/PUT | /api/free-nodes/settings | 开关、自动探活、自定义来源列表 |
| POST | /api/free-nodes/refresh | 重新探活并同步进路由 |
| POST | /api/free-nodes | 新增/覆盖节点（默认自动探活，201） |
| PUT | /api/free-nodes/:id | 启停或修改地址/协议/模型 |
| POST | /api/free-nodes/:id/probe | 单节点探活 |
| DELETE | /api/free-nodes/:id | 删除（同时从 provider 列表移除） |

`/admin/api/free-nodes*` 与 `/api/free-nodes*` 等价（控制台走前者）。

## 4. 控制台

设置页新增「免费节点（免登录）」卡片：

- 开关：启用免费节点、启动时自动探活；
- 表格：名称/地址、状态 badge、延迟、模型、启停/探测/删除；
- 添加表单：显示名、Base URL、模型（逗号分隔，可留空靠探活）、是否无需 Key。

ui-render 的 settings 断言同时要求 `stFreeOn`、`stFreeBody` 与 `pollinations` 出现，防止卡片被静默挤掉。

## 5. 与账号 Key 的关系

- 免费节点与「平台 + Key」是两类候选，进入同一个 `Policy.plan`；
- 偏好、评测分、体量、成本策略对两者一视同仁；
- 免费节点 `pricing=0`，`auto/cheap` 会自然偏向它们；
- 账号有 Key 时不会强制走免费节点，可靠性/质量策略仍可选付费上游。

## 6. 安全与限制

- 免费节点条目不写入 `config/providers.json`（`persistProvidersNow` 会过滤 `freeNode` 标志），避免把运行时探活结果写进配置。
- 自定义 `baseUrl` 由管理面写入，属于管理员权限；**未做内网地址黑名单**（例如 169.254.169.254），部署在不可信网络时应只开给可信管理员。
- 公网 keyless 端点通常有限流、随时可能失效；网关只保证「不可用就跳过」，不保证长期可用。
- 单个请求超时沿用 provider 的 `timeoutMs`（免费节点默认 20s 级别）；探活超时 5s。

## 7. 验证

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 单元/契约 | v0.7 **90/90**；v0.9.1 **93/93** | `node test/suite.mjs` 的 free-nodes 用例：添加→探活 ok→并入 /v1/models→chat 200 且 provider=mockfree→删除后消失→关闭开关；v0.9.1 增加内置种子静态断言 |
| 控制台渲染 | **26/26 通过** | settings 页含免费节点卡片，表格出现 pollinations/ollama-local |
| 真机实测 | 200 + `PONG` | 8787 上 `model=openai-fast` 无 Key 调用，响应头 `x-omnigate-provider: pollinations`、`x-omnigate-upstream-model: openai-fast` |
| 启动探活 | 1/5 可用 | 启动日志「免费节点探活: 1/5 可用，已并入 1 个」（pollinations ok，四个本机服务未装） |

## 8. 已知缺口

- 没有「按节点权重/额度」的独立策略：如需优先某个免费节点，用模型偏好或 `x-omnigate-strategy: priority`。
- 免费节点暂不支持流式以外的特殊协议（anthropic/gemini 走统一翻译层，未单独实测）。
- 探活只在启动与手动触发时进行；长期运行后节点失效，由请求失败计数与冷却自然降权，不会自动重新探活。