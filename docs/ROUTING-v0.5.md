# OmniGate v0.5 路由与守卫

本文覆盖 v0.5 新增的自动档位（auto/*）、16 种路由策略、按请求覆盖、内容守卫与相关管理接口。
对标来源：GitHub 免费 API/AI 网关项目（OmniRoute、LiteLLM、new-api、Portkey、one-api 等）的公开能力清单，clean-room 实现，未复制源码。

## 1. 自动档位

客户端把 model 写成 auto 或 auto/xxx，网关在每次请求时实时选择平台与上游模型。

| 模型 | 策略 | 说明 |
| --- | --- | --- |
| auto | lkgp | 综合可靠性，同一会话优先回到上次成功的平台 |
| auto/fast | latency | 最近实测延迟最低 |
| auto/cheap | cost | 单位价格最低 |
| auto/coding | quality | 成功率优先，适合代码生成 |
| auto/offline | headroom | 剩余日额度百分比最高 |
| auto/smart | smart | 90% 最优 + 10% 探索 |
| auto/lkgp | lkgp | 显式粘上次成功 |
| auto/free | free | 只在免费/零计费平台中选择 |

候选范围：遍历 provider，按 capabilities 过滤（vision/tools 等），跳过熔断中的平台；
上游模型优先取设置 auto_models[providerId]，否则取 provider.models[0]。

请求示例（OpenAI 兼容）：

    curl http://127.0.0.1:8787/v1/chat/completions \
      -H 'content-type: application/json' \
      -d '{"model":"auto/fast","messages":[{"role":"user","content":"hello"}]}'

响应头会回传实际选中的平台与上游模型：

    x-omnigate-provider: mockoa
    x-omnigate-upstream-model: mock-gpt
    x-omnigate-strategy: latency

## 2. 策略库（16 种）

| id | 名称 | 排序依据 |
| --- | --- | --- |
| priority | 优先级 | provider.priority 升序 |
| cost | 成本 | 输出/输入单价升序 |
| latency | 延迟 | 最近平均延迟升序 |
| free | 免费优先 | 免费层在前，付费层兜底 |
| reliability | 可靠度 | 近一小时成功率降序 |
| quality | 质量 | 成功率 + 优先级微调 |
| lkgp | 粘上次成功 | 会话级粘性 |
| round_robin | 轮询 | 均匀轮转 |
| weighted | 权重 | 配置权重 + 随机扰动 |
| p2c | 二选一 | 随机抽两个取更优，降低尾部延迟 |
| least-used | 最少使用 | 近 5 分钟尝试数升序 |
| random | 随机 | 完全打散 |
| headroom | 额度余量 | 剩余日额度百分比降序 |
| reset-aware | 临期重置 | 临近重置且余量低者后置 |
| cache-affinity | 缓存亲和 | 同一会话稳定落到同一平台 |
| smart | 智能探索 | 90% 最优 + 10% 随机探索 |

选择方式（优先级从高到低）：

1. 请求头 x-omnigate-strategy
2. auto/xxx 自带策略
3. 当前档位（profile）的 strategy
4. provider 默认 priority

## 3. 按请求覆盖

| 请求头 | 作用 |
| --- | --- |
| x-omnigate-strategy | 覆盖本次请求策略 |
| x-omnigate-profile | 覆盖本次请求档位 |
| x-omnigate-session | 会话标识，用于粘性与缓存亲和 |
| x-omnigate-client | 客户端标记，写入日志 |

## 4. 内容守卫

管理面 GET/PUT /api/guardrails，字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| enabled | bool | 总开关，默认 false |
| denyModels | string[] | 模型黑名单，支持结尾 * |
| blockPatterns | string[] | 输入正则，命中返回 403 |
| outputPatterns | string[] | 输出正则，命中返回 403 |
| pii | bool | 输入/输出 PII 脱敏 |
| onPii | redact/block | 脱敏或直接拦截 |
| maxInputChars | number | 输入字符上限，超出返回 413 |

PII 规则：邮箱、中国大陆手机号、银行卡号、sk- 密钥、Bearer 令牌。
命中脱敏时响应头带 x-omnigate-redactions: N。
限制：流式响应的输出守卫尚未逐帧执行；输入守卫对流式同样生效。

## 4.1 未知模型兜底（v0.5.1）

有些客户端会把界面上显示的模型名（例如「自己的」）直接当模型 ID 发来。isAutoModel 和别名都匹配不到时，网关按以下顺序决定处置：

1. 运行时设置 `unknown_model`（`PUT /api/settings/unknown_model`，或路由页「未知模型」下拉）；
2. 配置文件 `settings.unknownModel`；
3. 默认 `reject`：返回 404 `MODEL_NOT_FOUND`。

设为 `auto` 时回落到自动选路，并带响应头：

| 响应头 | 含义 |
| --- | --- |
| x-omnigate-model-fallback: auto | 本次请求发生了未知模型回落 |
| x-omnigate-model-requested | 原模型名，百分号编码（响应头只能是 Latin-1） |

覆盖入口：`/v1/chat/completions`、`/v1/responses`、`/v1/completions`、Ollama `/api/chat` 与 `/api/generate`。请求记录仍保存客户端原始模型名，便于在日志里追溯是哪个显示名触发的回落。
## 5. 管理面接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/routing | 档位、策略、粘性、降级链、模型组、autoModels、strategies |
| PUT | /api/routing | 保存档位/策略/粘性/降级链/模型组 |
| GET | /api/profiles | 内置 6 套 + 自定义档位 |
| GET | /api/quota-forecast | 按平台额度与速率估算耗尽时间 |
| GET | /api/penalty-inspector | 冷却与惩罚状态 |
| GET | /api/guardrails | 守卫配置与摘要 |
| PUT | /api/guardrails | 保存守卫配置 |
| GET | /v1/models | 含 8 个 auto 占位模型与元数据 |
| GET | /v1/models/auto | 单个自动档位卡片 |

管理面共 88 条路由、26 个分组，见 docs/API-v0.5.md。

## 6. 验证

    node test/suite.mjs        # 88/88
    node scripts/smoke.mjs     # 16/16
    node scripts/ui-render.mjs # 26/26
    node scripts/ui-edit.mjs   # 8/8
    npm run verify

新增用例：auto 档位在 /v1/models 与管理面可见；model=auto 自动挑选上游且请求头可覆盖策略；
守卫的模型黑名单、输入规则、PII 脱敏与关闭后恢复。
