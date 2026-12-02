# OmniGate v0.4 控制台（10 页，零构建）

单文件产物 ui/index.html：样式与脚本内联，无构建步骤。改 UI 即改该文件，然后 npm run ui 做无头渲染校验。

## 页面与深链

| # | 页面 | hash | 主要内容 |
|---|---|---|---|
| 1 | 概览 | #overview | KPI、免费池、最近调用 |
| 2 | 快速接入 | #guide | 17 家平台取 Key、客户端片段、自定义平台 |
| 3 | 模型 | #models | 模型卡、自定义模型 |
| 4 | 提供商 | #providers | 增删改、协议、连通测试 |
| 5 | 上游密钥 | #keys | Key 池、冷却、用量 |
| 6 | 路由与降级 | #routing | 档位、策略、降级链、模型组、额度预测 |
| 7 | 分析与额度 | #analytics | 按模型/平台/密钥分布、错误分布 |
| 8 | 请求日志 | #logs | 检索、详情、逐跳 attempts、回放 |
| 9 | 调试台 | #play | 直接发请求、看响应与决策头 |
| 10 | 设置与备份 | #settings | 管理令牌、压缩、缓存、健康、备份、分享链接 |

兼容别名：#quota → #analytics；#backups / #cache / #compression → #settings。

## 认证

- 控制台发请求前读取 localStorage 的 og-admin-token，非空则附加 x-admin-token。
- 设置页可保存或清除令牌；令牌只存本机浏览器。
- 服务端仍按 loopback + admin.token 双重校验，跨源请求 403。

## 校验

npm run ui 用无头 Edge/Chrome 执行页面脚本，26 项断言包含：十页导航、四页控件、models 真实模型行、routing 内置档位、analytics 真实调用分布、settings 健康为「运行正常」且缓存已填充、可见区无报错提示。

后端契约变化时先 npm run docs:api 更新 docs/API-v0.4.md，再 npm run verify。
