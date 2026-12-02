# OmniGate v0.8 · 免费节点：周期探活、独立权重与全量免费档

> 版本：v0.8.2（2026-11-24）。上游参考：FreeLLMAPI 0.16.38（Electron 解包 `build/server.mjs`），只提取「可匿名直连」与「官方免费档」两类，不复制其代码。
> 原则：**能免登录就直连，需要 Key 就一键导入**；额度会变，文档给的是落地模板与验证方法，不承诺永久免费。

## 1. 这一版解决什么

v0.7 只有 5 个内置节点、只会在启动时探活一次，且免费节点在路由里没有自己的优先级。v0.8 补齐三件事：

| 能力 | 实现 | 验证 |
| --- | --- | --- |
| 周期探活 | `runFreeProbe` + `scheduleFreeProbes`，默认每 15 分钟，可配 1–1440 分钟；定时轮只补测到期节点，手动刷新强制全量 | `GET /api/free-nodes` 的 `intervalMin/lastProbe/nextProbe/scheduler`；suite 断言 intervalMin/clamp/scheduler |
| 独立权重 | `free_nodes.weight`（1–10），映射为 provider `priority = 90 - (weight-1)*10`；权重越高越先被默认策略选中 | suite 断言 weight 9 → priority 10、weight 2 → priority 80、99 → clamp 10 |
| 全量免费节点 | 9 个内置免登录节点（4 公共 + 1 视觉 + 4 本机）+ 19 家官方免费档预设，支持 `presetId + apiKey` 一键落地 | suite 断言预设 ≥15、groq 含 baseUrl/quota、Cloudflare 需 accountId |

## 2. 内置免登录节点（9 个）

| id | 平台 | 权重 | 匿名额度 | 备注 |
| --- | --- | ---: | --- | --- |
| `pollinations` | Pollinations | 5 | 匿名限速 | `openai-fast`，chat 路径 `/openai` |
| `llm7` | LLM7 | 4 | 100 请求/小时 | 2026-11-24 实测匿名仅 `gpt-oss:20b` 与 `codestral-latest`；免费 token 额度耗尽会 429 并冷却 1 小时 |
| `ovh-ai` | OVH AI Endpoints | 6 | 匿名低限速 | 已固定 6 个文本模型白名单，避免把 TTS/嵌入模型当对话模型 |
| `ovh-vision` | OVH AI Endpoints（视觉） | 6 | 匿名低限速 | 同端点拆出的视觉节点，固定 `Qwen2.5-VL-72B-Instruct`、`qwen3-vl-30b-a3b`、`nemotron3-omni-30b`；`meta.capabilities=['text','vision']`，图片请求只命中这里 |
| `kilo` | Kilo Gateway | 3 | 200 请求/小时/IP | 4 个 `:free` 模型；本机 2026-11-24 探测超时，能连通时自动并入 |
| `ollama-local` | 本机 Ollama | 10 | 本机无限 | `127.0.0.1:11434/v1` |
| `lmstudio-local` | 本机 LM Studio | 9 | 本机无限 | `127.0.0.1:1234/v1` |
| `jan-local` | 本机 Jan | 8 | 本机无限 | `127.0.0.1:1337/v1` |
| `llamacpp-local` | 本机 llama.cpp | 8 | 本机无限 | `127.0.0.1:8080/v1` |

> 本机节点默认也参与探活：没装就 `down`，装了且 `/v1/models` 有模型就 `ok`，无需额外配置。
> `pinnedModels` 节点探活成功时保留人工白名单，不用上游 `/models` 的全量列表覆盖——LLM7 的 `:pro` 模型和 OVH 的音频模型都需 Key，混进来只会在真实请求时 401/429。
> `meta.capabilities` 是节点级能力声明（当前支持 `text/vision/tools/audio`），`toProviderConfig()` 会把它展开成 provider 的 `capabilities`；没有声明的节点默认仍是 `['text']`。
> 2026-11-24 真机：图片请求命中 `ovh-vision / Qwen2.5-VL-72B-Instruct`，200 / 925ms，内容 `Gray`；OVH 匿名档连续视觉请求会 429，这是上游限速，网关会按冷却回落。

## 2.1 与 FreeLLMAPI 0.16.38 的对照（为什么是这些）

上游 `build/server.mjs` 里注册了 60+ provider，但「免费节点」不是按数量算，而是按「不付费能不能真的发对话请求」算：

| 上游类别 | 上游条目 | 本版处置 | 原因 |
| --- | --- | --- | --- |
| keyless LLM | Kilo Gateway、LLM7、OVH AI Endpoints、Pollinations | **4/4 全量内置** | 无需注册，OpenAI 兼容，已逐个实测 |
| 免费档 LLM | Groq、Cerebras、Google AI Studio、Mistral、NVIDIA NIM、OpenRouter、Cloudflare 等 | **19 家做成预设**，填 Key 一键导入 | 有免费额度但必须注册；不把用户 Key 预置进代码 |
| 搜索工具 | Parallel、Keenable | 不并入对话节点 | 它们是搜索/检索 API，不是 chat completions；OmniGate 的 `/v1/search` 是另一条能力线 |
| 非 OpenAI 协议 | AI Horde | 不并入 | 协议不兼容，接入需要单独适配层，收益低于维护成本 |
| 纯付费/试用即停 | 其余 40+ 家 | 不并入 | 没有可持续免费额度，放进来只会制造 402/429 |

> 结论：**免登录 LLM 已全量覆盖（4/4）**；免费档以预设形式覆盖，避免把「需要 Key」伪装成「免登录」。上游额度与模型名会漂移，本版以 2026-11-24 实测为准。

## 3. 官方免费档预设（19 家，BYOK）

| 分类 | 平台 |
| --- | --- |
| 高速推理 | Groq、Cerebras、SambaNova |
| 大厂免费层 | Google AI Studio（Gemini）、Mistral、Cohere、Reka |
| 模型聚合 | OpenRouter、Requesty、GitHub Models、OpenCode Zen |
| 国内/亚洲 | 智谱 BigModel、ModelScope、SiliconFlow 国际站、Agnes |
| 托管/边缘 | NVIDIA NIM、Hugging Face Inference、Ollama Cloud、Cloudflare Workers AI |

每条预设含 `baseUrl`、注册地址、代表模型、免费额度说明；Cloudflare 额外要求 `accountId`（URL 模板里的 `{accountId}`）。
需要 Key 的平台不会自动写入任何凭据：Key 只进本机 SQLite `free_nodes.api_key`，管理面返回 `hasKey`，不回传明文。

## 4. 周期探活怎么跑

```
启动 ──> runFreeProbe(reason=startup, force=true) ──> 全量探活 ──> 同步 provider
                     │
启用免费节点 ──> scheduleFreeProbes() ──> setInterval(probeIntervalMin, unref)
                     │
定时触发 ──> probeRound()：只测 lastCheck 超过周期的节点
手动刷新 ──> refreshFreeNodes(force=true)：全量 + 来源发现
```

- 同一时刻只允许一轮探活在跑（in-flight 去重）；手动与定时不会并发打上游。
- 每轮结束写 `free_nodes_last_probe`，并在 `GET /api/free-nodes` 返回 `intervalMin / lastProbe / nextProbe / scheduler`。
- 关闭「启用免费节点」会停掉定时器，并把所有免费 provider 从路由移除；重新打开立即重建定时器。
- 定时器 `unref()`，不会阻止进程退出。

## 5. 权重与选路

```js
priority = 90 - (clamp(weight, 1, 10) - 1) * 10
```

| weight | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| priority | 90 | 80 | 70 | 60 | 50 | 40 | 30 | 20 | 10 | 0 |

- 默认 `priority` 策略按 priority 升序取第一，因此 weight 10 的本机节点会优先于 weight 3 的公共节点。
- 冷却、熔断、配额仍优先于权重：节点失败会进冷却并垫底，恢复后回到原权重。
- `cost` / `latency` / `quota` 等策略不受 weight 影响，仍按各自指标排序。
- 权重只影响同策略内的先后，不会把 `down` 节点拉进候选；只有 `ok` 且启用、且有模型的节点才会并入。

## 6. 管理 API（v0.8 新增/变更）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/free-nodes` | 顶层 `total/ok/enabled/.../intervalMin/lastProbe/nextProbe/scheduler` + `nodes` + `presets`（含 baseUrl/quota/signup） |
| GET | `/api/free-nodes/presets` | 19 家免费档全量定义（含注册地址与额度） |
| GET/PUT | `/api/free-nodes/settings` | `enabled` / `autoProbe` / `sources` / `intervalMin`（1–1440） |
| POST | `/api/free-nodes/refresh` | 全量探活 + 来源发现，返回本轮摘要与 `intervalMin/lastProbe/nextProbe/scheduler` |
| POST | `/api/free-nodes` | 自定义节点，或 `{presetId, apiKey, accountId}` 一键导入 |
| PUT | `/api/free-nodes/:id` | 改启停、名称、地址、协议、模型、Key、`weight`(1–10)、`meta` |
| POST | `/api/free-nodes/:id/probe` | 单节点探活 |
| DELETE | `/api/free-nodes/:id` | 删除并从路由收起 |

完整路由表见 [API-v0.8.md](API-v0.8.md)（102 条 / 29 分组，自动生成）。

## 7. 控制台

设置页「免费节点」卡片新增：
- 周期（分钟）输入，改完即持久化并重建定时器；
- 表格「权重」列，1–10 下拉，选中即写回并同步 provider priority；
- 「官方免费档」下拉 + Key（+ Cloudflare Account ID）一键导入，导入后自动探活；
- 状态行显示上次探活时间、可用数、下次探活时间与调度器状态。

## 8. 验证记录（2026-11-24）

| 项目 | 结果 | 命令 |
| --- | --- | --- |
| 单元/契约 | **91/91** | `node test/suite.mjs` |
| 控制台渲染 | 26/26 | `node scripts/ui-render.mjs` |
| 控制台编辑 | 8/8 | `node scripts/ui-edit.mjs` |
| 冒烟 | 待复跑 | `node scripts/smoke.mjs` |
| 真机 | 待复跑 | 8787 重启后 `GET /api/free-nodes`、keyless chat |

## 9. 已知限制

- 免费额度与模型名由平台随时调整；预设里的模型是 2026-11-24 的快照，导入后发现某模型 404，改节点模型列表即可。
- Kilo 在部分网络不可达（本机探测 8s 超时），状态会是 `down`，不影响其他节点；换网络后周期探活会自动恢复。
- LLM7 匿名档连续请求会返回 429 + `retry_after`，网关会把该节点垫底冷却，恢复后自动回到权重位。
- 公共节点没有 SLA；生产流量仍应配置至少一个付费/自建 provider 作为兜底。
