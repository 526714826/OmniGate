# OmniGate v0.5 控制台

单文件控制台：ui/index.html（无构建、无外部依赖）。v0.5 在 v0.4 十页结构上补了两块：

- 路由与降级页：「自动档位」表 + 「策略库」表，策略下拉改为服务端下发
- 设置与备份页：「内容守卫」卡片（开关、PII、字符上限、三类规则）

## 页面（10 页 / 5 组）

| 组 | 页面 | hash | 内容 |
| --- | --- | --- | --- |
| 工作台 | 概览 | #overview | 今日请求、错误、成本、平台状态 |
| 工作台 | 快速接入 | #guide | 平台取 Key / 客户端接入 |
| 资源 | 模型 | #models | 模型卡片、自定义模型、auto 档位 |
| 资源 | 提供商 | #providers | 平台配置、连通测试、编辑 |
| 资源 | 上游密钥 | #keys | Key 池、冷却、用量 |
| 编排 | 路由与降级 | #routing | 档位、16 策略、自动档位、降级链、模型组、惩罚、额度预测 |
| 运行 | 分析与额度 | #analytics | 按模型/平台/密钥分布、错误分布 |
| 运行 | 请求日志 | #logs | 过滤、详情、重放、diff |
| 运行 | 调试台 | #play | 直接发请求并看原始响应 |
| 系统 | 设置与备份 | #settings | 令牌、压缩、缓存、健康、守卫、备份、分享链接 |

旧深链别名：#quota → #analytics；#backups / #cache / #compression → #settings。

## 认证

- 服务端启用 admin token 后，控制台从 localStorage 的 og-admin-token 读取并注入 x-admin-token。
- 设置页可保存/清除；令牌只存本机浏览器。

## v0.5 新增控件

| 控件 | id | 数据源 |
| --- | --- | --- |
| 自动档位表 | rtAutoModels | GET /api/routing → autoModels |
| 自动档位计数 | rtAutoCount | 同上 |
| 策略库表 | rtStrategies | GET /api/routing → strategies |
| 策略计数 | rtStrategyCount | 同上 |
| 策略下拉 | rtStrategy | 同上（服务端下发，含 p2c/smart 等） |
| 守卫开关 | stGrOn | GET /api/guardrails → config.enabled |
| PII 开关 | stGrPii | config.pii |
| 输入上限 | stGrMax | config.maxInputChars |
| 模型黑名单 | stGrDeny | config.denyModels |
| 输入规则 | stGrBlock | config.blockPatterns |
| 输出规则 | stGrOut | config.outputPatterns |
| 保存 | stGrSave | PUT /api/guardrails |

## 断言

node scripts/ui-render.mjs 共 26 项，v0.5 相关：

- routing 页无加载失败，且同时出现 value="balanced"、auto/fast、「二选一」
- settings 页无加载失败，且 stHealth 为「运行正常」、stGrDeny 控件在位
- 四个 v0.4 新页（models/routing/analytics/settings）动态数据已填充，不只验壳

## 已知限制

- 流式响应的输出守卫尚未逐帧执行（输入守卫对流式生效）。
- 控制台不展示 auto 请求的实时命中平台历史，需看日志页的 x-omnigate-provider 落库值。
