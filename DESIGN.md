# OmniGate — 比现有方案更强的 LLM 网关（v2 设计）

> 结论先行：现有四类方案（One-API / new-api / LiteLLM / 自写 FastAPI）都停留在「API 转发 + 简单负载均衡」。
> 目标软件（网关客户端-Pro）的优势是**桌面化、零门槛、免费额度聚合**，劣势是**闭源、Python 打包重、无多租户、路由原始**。
> OmniGate 的定位：**Rust 级性能（先用 TS/Node 落地）+ 协议翻译内核 + 能力感知路由 + 额度/成本账本 + 桌面/服务器双形态 + 多租户安全**。

---

## 1. 目标软件解剖（实测事实）

| 维度 | 结论 | 证据 |
|---|---|---|
| 打包 | PyInstaller + Python 3.11 | `_internal` 下 cp311-win_amd64 .pyd、base_library |
| 界面 | WebView2（pywebview） | `_internal/WebView2Runtime` |
| 防逆向 | Cython + mypyc 编译核心；expected_hash.txt 完整性校验 | .pyd 与 `__mypyc` |
| 形态 | 本地 OpenAI 兼容 HTTP 网关 | 客户端指向 127.0.0.1:端口/v1 |
| 商业模式 | 聚合多平台新用户免费额度；新版转收费；服务器部署 | announcement.json 自述 |
| 能力 | 一键配置、路由组、模型别名(256k/1m)、额度监控、识图、服务器部署 | 公告 + 使用手册 |

**结构性短板**：Python 打包体积/启动慢；闭源不可审计；路由只有「轮询/权重」；无协议双向翻译；无多租户/RBAC；安全边界弱（Key 明文/回传风险）。

---

## 2. 四方案横向矩阵

| 能力 | One-API | new-api | LiteLLM | 自写 FastAPI | 目标软件 | **OmniGate** |
|---|---|---|---|---|---|---|
| 语言/性能 | Go 单二进制 | Go 单体 | Python | Python | Python 打包 | TS/Node（可迁移 Rust） |
| Provider 数 | 30+（渠道） | 40+ | 100+ | 自己写 | 10+ 国产 | 30+ 起步，插件扩展 |
| 协议翻译 | 仅 OpenAI 格式 | 按渠道路由 | 广但国产弱 | 自己写 | 仅 OpenAI 出 | **OpenAI↔Anthropic↔Gemini 双向 IR** |
| 智能路由 | 权重/优先级 | 权重/优先级 | 成本/延迟/权重 | 无 | 轮询/容灾 | **成本+延迟+剩余额度+能力匹配** |
| 缓存 | 无 | 部分 | Redis 精确+语义 | 无 | 无 | **精确+语义+上游 prompt-cache 透传** |
| 多租户/预算 | Token 分组 | 有 | 付费版 | 无 | 无 | **虚拟 Key+RBAC+预算+审计** |
| 可观测 | 日志 | 日志/统计 | OTel/Prometheus | 无 | 监控面板 | **OTel+Prometheus+逐请求成本账本+回放** |
| 桌面端 | 无 | 无 | 无 | 无 | 有（闭源） | **Tauri/Electron+一键写客户端配置** |
| 本地模型 | 部分 | 部分 | 支持 | 无 | 无 | **Ollama/vLLM/llama.cpp** |
| 扩展机制 | 无 | 无 | 有限 | 无 | 无 | **WASM 插件中间件 + config-as-code** |
| 开源/审计 | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ |

---

## 3. 差异化：为什么 OmniGate 更强

1. **协议翻译内核（最大护城河）**：内部统一 IR（消息/工具/内容块/推理块/停止原因/用量），任意入口协议 ↔ 任意上游协议。这是所有现有方案的真正痛点——国产平台 API 非标准、Claude/OpenAI 工具调用格式不同、流式增量事件不同。
2. **能力感知路由**：不只看权重，而是「这个请求需要视觉/工具/长上下文/推理，哪家能接、最便宜、剩余免费额度最多、延迟最低」。
3. **额度/成本账本**：逐请求记账，实时显示「本月省了多少钱」「各平台免费额度剩余」，这是目标软件做不到的深度。
4. **双形态**：桌面（小白一键） + headless server/Docker（团队/服务器），一套内核。
5. **安全可审计**：虚拟 Key 哈希存储、密钥加密、egress 白名单、PII 脱敏、审计日志。

---

## 4. 架构

### 4.1 模块图

```
客户端(Cherry/ChatBox/Cline/SDK)
        │  OpenAI / Anthropic / Gemini 协议
        ▼
┌─────────────────────────────────────────────┐
│ Edge API 层 (Fastify)                        │
│  /v1/chat/completions /v1/messages /v1beta   │
│  鉴权·限流·请求体归一化                       │
├─────────────────────────────────────────────┤
│ 协议翻译内核 (IR)                            │
│  ingress adapter → IR → egress adapter       │
├─────────────────────────────────────────────┤
│ Router 策略引擎                              │
│  能力匹配→成本→延迟→剩余额度→熔断→fallback    │
├─────────────────────────────────────────────┤
│ 缓存层 (精确/语义/prompt-cache)              │
├─────────────────────────────────────────────┤
│ Provider 适配器 (openai/anthropic/gemini/国产/本地) │
└─────────────────────────────────────────────┘
        │
        ▼
   上游 LLM API
横向：额度账本 · OTel/Prometheus · 审计 · 配置中心 · WASM 插件
存储：SQLite(单机) / Postgres(服务) + Redis(可选)
```

### 4.2 关键数据流（一次 chat 请求）

1. 客户端 POST /v1/chat/completions（OpenAI 格式）。
2. 鉴权（虚拟 Key）→ 限流 → 读取租户策略。
3. 请求体解析为 IR：messages、tools、content parts、reasoning、stop、stream。
4. 模型别名解析（如 `auto-best` / `cheap` / `256k`）→ 候选 provider 列表。
5. Router 打分排序：capability 硬过滤 → 成本/延迟/剩余额度加权 → 熔断剔除。
6. 缓存查询（精确 hash，可选语义）命中则直接返回。
7. 取首个候选，IR → 上游协议，附 Key，发起流式请求。
8. 上游 SSE → 归一化为统一事件 → 转回入口协议 SSE。
9. 记账（tokens/成本/延迟/成功），失败则 fallback 下一候选。
10. 写 OTel span + Prometheus 指标 + 审计日志。

### 4.3 协议翻译要点

- 消息角色：system/developer/user/assistant/tool 映射。
- 工具调用：OpenAI `tool_calls` ↔ Anthropic `tool_use/tool_result` ↔ Gemini `functionCall/functionResponse`。
- 流式：Anthropic `content_block_delta` ↔ OpenAI `choices[].delta`；工具参数增量需缓冲拼接。
- 推理：OpenAI `reasoning_content` ↔ Anthropic `thinking` ↔ Gemini `thought`。
- 多模态：image_url(base64/url) ↔ Anthropic image source ↔ Gemini inlineData。
- 停止原因：stop/length/tool_use/content_filter 统一枚举。
- 用量：input/output/cached/reasoning tokens 归一。

### 4.4 路由策略（DSL 示例）

```yaml
routes:
  - name: cheap-first
    match: { model_alias: cheap }
    strategy: cost
    fallback: [deepseek, zhipu, siliconflow]
  - name: best-quality
    match: { model_alias: best }
    strategy: capability_then_latency
    require: [tools, vision]
  - name: free-quota
    match: { model_alias: free }
    strategy: quota
    prefer_free: true        # 优先消耗免费额度
    budget: { monthly_usd: 0 }
```

### 4.5 安全

- 虚拟 Key：`og-` 前缀，哈希存储，可吊销、可设预算/模型白名单。
- 上游 Key：AES-256-GCM 加密落库，主密钥来自 OS keychain/环境变量。
- egress 白名单：仅允许配置的上游域名。
- PII 脱敏中间件（可选插件）。
- 审计：谁、何时、用了哪个模型、花了多少。

---

## 5. 技术选型与理由

| 层 | 选型 | 理由 |
|---|---|---|
| 运行时 | Node 25 / TypeScript（后期可 Rust 重写热路径） | 本机已有 Node，SSE/流式原生强，零依赖可跑；Rust 需额外工具链 |
| HTTP | Fastify（或零依赖 node:http 起步） | 性能好、生态成熟；M0 用零依赖保证可立即运行 |
| 存储 | SQLite（`better-sqlite3`）/ Postgres | 单机零运维，服务端可切换 |
| 缓存 | 内存 LRU + Redis 可选 | 单机够用，集群可扩 |
| 前端 | React + Vite + Tailwind | 生态好，可打包 WebView |
| 桌面 | Electron（Tauri 需 Rust，后期可换） | 立即可用 |
| 可观测 | OpenTelemetry + Prometheus | 标准 |
| 插件 | WASM（wasmtime） | 沙箱、跨语言 |

---

## 6. 功能对齐矩阵

| 功能 | 目标软件 | OmniGate | 状态 |
|---|---|---|---|
| OpenAI 兼容网关 | ✅ | ✅ | 复刻+ |
| 多平台 Key 管理 | ✅ | ✅ | 复刻+ |
| 一键配置 | ✅ | ✅ | 复刻+（自动探测客户端） |
| 模型别名 | ✅ | ✅ | 复刻+（能力别名） |
| 额度监控 | ✅ | ✅ | **超越**（成本账本+免费额度池） |
| 识图 | ✅ | ✅ | 复刻+（多模态归一） |
| 服务器部署 | ✅ | ✅ | 复刻+（Docker/headless） |
| 协议双向翻译 | ❌ | ✅ | **超越** |
| 能力感知路由 | ❌ | ✅ | **超越** |
| 语义缓存 | ❌ | ✅ | **超越** |
| 多租户/RBAC | ❌ | ✅ | **超越** |
| 可观测/回放 | 部分 | ✅ | **超越** |
| 本地模型 | ❌ | ✅ | **超越** |
| 开源可审计 | ❌ | ✅ | **超越** |
| 多账号薅额度/绕限流 | 疑似 | ❌ 明确不做 | 放弃（合规红线） |

---

## 7. 路线图

| 里程碑 | 交付 | 验收标准 |
|---|---|---|
| M0 骨架 | 零依赖 Node 网关：OpenAI 兼容 chat/stream、provider 注册、别名、健康检查 | `node src/server.mjs` 启动；curl 能透传流式响应 |
| M1 协议内核 | IR + OpenAI/Anthropic/Gemini 三向翻译；工具调用/流式/用量归一 | 单元测试覆盖三向转换；真实上游联调通过 |
| M2 路由+账本 | 策略引擎、fallback、熔断、逐请求成本账本、SQLite | 模拟上游故障自动切换；账本数字与实际一致 |
| M3 桌面端 | Electron 壳 + 配置 UI + 客户端一键写入 | 双击可运行；写入 Cherry/ChatBox 配置成功 |
| M4 安全多租户 | 虚拟 Key、预算、RBAC、审计、Key 加密 | 越权/超额请求被拒；审计可查 |
| M5 缓存+可观测 | 精确/语义缓存、OTel、Prometheus、回放 | 缓存命中率可测；trace 可下钻 |
| M6 本地模型+插件 | Ollama/vLLM 适配、WASM 中间件 | 离线可用；插件热插拔 |

---

## 8. 风险与开放问题

| 风险 | 等级 | 说明 | 缓解 |
|---|---|---|---|
| 协议翻译边界 | 高 | 各家非标准字段、流式增量差异 | 以真实报文做契约测试 |
| 国产平台 API 变动 | 中 | 接口不稳定 | 适配器隔离+快速热更 |
| 上游限流/封禁 | 中 | 高频调用触发风控 | 退避、配额感知路由 |
| 合规 | 高 | 不可做多账号薅额度/转卖 | 仅用自有合法 Key；文档声明 |
| 桌面打包体积 | 低 | Electron 较大 | 后期 Rive/Tauri |
| 性能 | 中 | Node 单进程 | 集群模式 + 后期 Rust 热路径 |

**开放问题**：目标平台清单优先级？是否需要 Team/企业版？是否需要计费对账对接？
