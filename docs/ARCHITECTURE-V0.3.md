# OmniGate v0.3 架构提炼与架构蓝图

> 角色：Software Architect（agency-engineering-so-da4217b91e）· 2026-11-22
> 输入：docs/V0.3-REVERSE-DEEP-REPORT.md（Penetration Tester，E1/E2/E3）、docs/V0.3-RESEARCH-BRIEF.md、docs/PRD-v0.3.md、docs/FEATURE-MATRIX-v0.3.md、omnigate 工作树实测（2026-11-22 09:40–09:52）。
> 本文只做架构分析与设计，不写实现代码。路径为工作区相对路径；行号会随并发编辑漂移，**符号与路由字符串才是稳定锚点**。

## 0. 结论先行

1. **原版不是「cheroot 托管的 Flask 页面」，而是 FastAPI + uvicorn + Starlette + Jinja2 的本地单体，外加 pywebview/WebView2 壳与云端控制面**。真正可借鉴的是它的**失败解释链路**与**三层降级路由**，不是界面皮肤（证据：报告 §0、§2、§3）。
2. **OmniGate 应继续保持零依赖 Node 的模块化单体**，不要因为 v0.3 的「更智能」去引入 Fastify/React/ORM。当前 68/69 的测试基线说明骨架健康，问题集中在**边界侵蚀与契约漂移**，不是技术栈。
3. **最需要先修的是「诚实性」缺陷**：缺失定价被归一成 0，导致所有供应商被当作免费、账本成本恒为 0，而 UI 又把 USD 显示成 ¥。这会让 v0.3 的「成本可视化」卖点直接失真（src/catalog.mjs:47、src/server.mjs:149、ui/index.html:660）。
4. **v0.3 已经长出了正确的芽**：onboarding.mjs 的纯函数（诊断/向导/建议/客户端配方）就是应用层服务的雏形；但它新增的 5 个管理端点**没有任何前端消费者**，UI 另写了一份 6 条客户端配方（服务端 9 条），这是当前最大的集成债务。
5. **Clean-room 边界可执行**：把「观察记录 → 行为规格 → 独立设计 → 实现 → 原创性审查」做成五段流水线，仓库内禁止出现原版代码、模板、样式、图标、文案与截图；许可证/激活模块整体列入不可借鉴区。

---

# 第一部分 原版架构提炼（Phase 1）

## 1. 证据分级与置信边界

| 级别 | 含义 | 本文使用范围 |
|---|---|---|
| E1 | 本机文件直接读取，可给 path:line | 打包结构、模板、models_meta、announcement、数据文件格式 |
| E2 | 本机运行中服务只读 GET，可给状态码/响应结构 | /v1/models、/api/providers、/api/usage、/api/preset-info、Host 头行为 |
| E3 | 由日志/数据反推，未做破坏性验证 | 云端 route-decision 语义、排序权重、pin demote 触发细节 |
| I | 本文的架构推断 | 模块职责、模式命名；均标注「推断」 |

**必须先说的限制**：没有反编译核心 .pyd、没有抓 HTTPS、没有读取 license/*.py、没有做浏览器端 DNS rebinding 实证。因此本文对「算法内部」只到**行为契约级**，不假装到实现级。PT 报告的 U-01～U-07 仍是未验证项（见 §11）。

## 2. 系统上下文（C4-L1）

    用户 / 本机客户端（Cherry、Chatbox、WorkBuddy、Cursor…）
            │  OpenAI 兼容 HTTP，Bearer local_api_key
            ▼
    ┌──────────────────────────────────────────────┐
    │ 网关客户端-Pro（本机单用户）                   │
    │  ┌────────────────┐   ┌───────────────────┐  │
    │  │ WebView2 壳     │──▶│ FastAPI/uvicorn    │  │
    │  │ Jinja2 仪表盘   │   │ 127.0.0.1:8001     │  │
    │  └────────────────┘   │ /api/*  /v1/*      │  │
    │                       └─────────┬─────────┘  │
    │  本地 JSON 账本/配置 ◀──────────┘            │
    └───────────────┬──────────────────────────────┘
                    │ HTTPS，约 60s 轮询；route-decision 每日 03:05
                    ▼
            云端控制面（presets / announcement / legal /
            check-license / route-decision / client-sync-status）

结论：**桌面壳只是浏览器容器，真正的系统是一个本地 Web 服务 + 一组 JSON 文件 + 一个可选云端大脑**。这解释了它为什么没有数据库、没有消息队列、没有迁移机制——单用户、低并发、以「能跑起来」为第一目标。

## 3. 容器与模块分解

### 3.1 容器图（C4-L2）

    [pywebview/WebView2] ──HTTP──▶ [FastAPI edge: api_admin]
                                        │
                  ┌─────────────────────┼──────────────────────┐
                  ▼                     ▼                      ▼
           [配置/注册表]          [代理数据面]            [遥测/健康]
           config, providers,      proxy, proxy_tools,     poller, usage.jsonl,
           routers, models_meta    failover, vision_pipe,  quality_data, call-log,
                                   channel_client          gateway.log
                  │                     │
                  ▼                     ▼
           [决策] decision_client ──▶ 云端 route-decision
                  │                     │
                  └──── decision_cache.json（离线兜底）────┘
                  [授权/合规] license.*, security, anti_tamper, legal, updater
                  [集成] WorkBuddy sync

### 3.2 模块责任表

| 层 | 模块（证据） | 责任（观察/推断） | 置信 | 可借鉴性 |
|---|---|---|---|---|
| 桌面壳 | webview(42)、pystray、pythonnet/clr_loader、_internal/webview | 窗口、托盘、开机自启、WebView2 承载；模板由 Jinja2 注入版本与 local_api_key | E1 | 低：壳不是价值所在 |
| 边缘/管理面 | api_admin；FastAPI/uvicorn/Starlette（TOC 37/39/22） | 30+ /api/* 管理端点、/v1/* 数据面、Bearer 校验、静态模板渲染 | E1/E2 | 中：端点划分可借鉴，实现不借鉴 |
| 配置/注册表 | config、providers.json、routers.json、models_meta.json、preset 缓存 | 上游清单、路由组、模型能力矩阵、云端预设缓存；JSON 即数据库 | E1 | 高：数据驱动配置 |
| 代理数据面 | proxy、proxy_tools、failover、vision_pipe、channel_client | OpenAI 兼容入口、上游调用、失败切换、视觉预处理、渠道适配 | E1（模块名）/E3（细节） | 高：概念，不复制代码 |
| 路由决策 | decision_client、decision_cache.json、routers.json | 组名→候选；云端预编排；本地缓存与离线降级；能力/健康排序 | E2/E3 | 高：三层降级 |
| 遥测/健康 | poller、usage.jsonl、quality_data.json、history.jsonl、gateway.log | 定时体检、90 格健康窗口、用量流水、调用日志（≤100） | E1/E2 | 高：窗口而非单点 |
| 授权/合规 | license.{device,manager,validator}、security、anti_tamper、legal、updater | 设备绑定、激活/续费、协议接受、更新校验 | E1（存在）/未读（实现） | **零**：明确不可借鉴 |
| 集成 | WorkBuddy status/sync、channel_client | 把本地 base URL/key 合并写入唯一客户端 | E1/E2 | 中：合并写入的谨慎做法 |

**架构判断**：这是「**分层单体 + 数据驱动策略 + 云端可选增强**」。它没有 DDD 的聚合/领域事件，也没有六边形架构的显式端口；用模式语言说，是**事务脚本 + 策略表 + 责任链**，而不是「领域模型」。对单用户工具这是合理取舍，不应为了「架构正确」把它抬成微服务。

## 4. 依赖与打包结构

| 项 | 事实 | 架构含义 |
|---|---|---|
| 打包 | PyInstaller onedir（_internal），2,155 个模块名、250 个顶层包 | 启动快、可离线；但体积大、更新包大、攻击面大 |
| Web 栈 | FastAPI + uvicorn + Starlette + Jinja2 + pydantic v2 | 同步/异步混合的本地 HTTP 服务；模板服务端注入 |
| 桌面 | pywebview + WebView2 + pythonnet（WinForms）+ pystray | 壳与业务解耦，业务只认 HTTP |
| 数据 | 全部 JSON/JSONL；无 SQLite/Postgres、无迁移 | 写入简单、并发弱、无 schema 版本；崩溃可能留下半写文件 |
| 云控 | config.json 内 server_url；60s 轮询 + 每日决策预热 | 功能依赖云端可用性；靠本地缓存降级 |
| 供应链 | 正式包内含 _pytest/pluggy/gunicorn/bottle/cheroot/werkzeug 等 | 非运行必需依赖未裁剪（报告 R-05） |

**给 OmniGate 的反向约束**：如果坚持「单文件、零依赖、可便携」，就必须用**显式 schema 版本 + 原子写 + 迁移函数**补上 JSON 方案缺的工程能力；否则会重复原版「配置漂移、无审计」的老路。

## 5. 数据流与关键时序

### 5.1 请求数据面（含失败切换）

    Client            Gateway edge          Router/Decision        Upstream
      │ model=日常          │                     │                   │
      ├────────────────────▶│ 鉴权/解析            │                   │
      │                     ├─ 组名? ────────────▶│ 取组候选           │
      │                     │  具体模型? ─────────▶│ pin 该模型         │
      │                     │                     ├─ 读 decision_cache│
      │                     │                     │  （miss→本地规则） │
      │                     │◀─ 候选序列 ─────────┤                   │
      │                     ├─ 能力硬过滤/健康窗口/延迟/降权             │
      │                     ├─────────────────────────────────────────▶│
      │                     │◀── 429/400/空响应/stall ────────────────┤
      │                     ├─ 切下一候选（Chain of Responsibility）    │
      │                     ├─────────────────────────────────────────▶│
      │◀── 200/SSE ─────────┤◀── 正常响应/usage ──────────────────────┤
      │                     ├─ usage 缺失→本地估算 pt/ct              │
      │                     ├─ 写 usage.jsonl（无金额）                │
      │                     └─ 连续 3 败→pin demote，同款备胎顶上       │

关键观察：
- **失败是常态**：报告中 429 1,916 次、400 1,898 次、pin demote 1,104 次、空响应 298 次。它的稳定性来自「承认上游会坏」。
- **统计不能断档**：usage 缺失时本地估算（122 次），这是账本可信度的关键设计，OmniGate 目前没有等价机制。
- **没有请求级路由审计**：decision 只在缓存里，按「组|特征位|平台列表」聚合；无法回答「这一条为什么走它」——这正是 OmniGate 的差异化机会。

### 5.2 首启/控制面时序

    startApp
      ├─ checkLegal → 云端 /api/legal → 未接受则模态锁死（data-lock=1）
      ├─ checkLicense → 标题栏到期时间；未激活可跳过（不在本文范围）
      ├─ announcement 60s 轮询 → 新公告角标 → 点击/3 次启动已读
      ├─ load()/loadUsage()/loadCallLog()
      └─ startPolling：providers 5s、health 3s、model-details 30s、log 5s

**架构评价**：启动序列把「合规 → 授权 → 公告 → 数据」串成硬依赖；任何一步网络慢都会拖慢首屏。OmniGate 的正确做法是**本地优先**：协议/公告/更新都不得阻塞主界面；只有用户主动点「检查更新」才联网（PRD R7 已定）。

### 5.3 一键配置时序（最有借鉴价值）

    点击 ⚡ → GET /api/preset-info?force=1（云端，失败用缓存）
      → 渲染平台卡（auth_hint / key_page_url / 已有配置徽标）
      → 用户填 Key（空=保留，新=覆盖前 confirm）
      → 全部缺失平台都填了才允许「一键应用」
      → 关闭配置窗 → 常驻等待弹窗（约 1 分钟）
      → 逐平台结果弹窗：✓/✗ +「怎么解决」+ 重试；不自动消失
      → 刷新 providers / health / WorkBuddy 状态

**可迁移的规格**（不迁移实现）：
1. 空值语义 = 保留旧配置，覆盖必须二次确认。
2. 应用按钮的 disabled 是**解释性的**（红字列出缺哪家），不是单纯置灰。
3. 结果页必须**常驻、逐项、可重试**；toast 不适合承载失败原因。
4. 429/402 判为「Key 有效、配置成功、稍后恢复」，避免用户误判 Key 错。
5. 结果话术由 **verify_rules 数据**驱动，不是散落在前端 if/else。

## 6. 数据结构与不变量

| 文件 | 关键字段（E1/E2） | 不变量 / 风险 |
|---|---|---|
| config.json | local_api_key(64 hex)、port、host、server_url、preset_applied_version、poll_settings | Key 明文；无 schema 版本 |
| providers.json | name、base_url、api_key（明文）、models[]、disabled_models[] | 同名/同模型冲突无约束；Key 泄露面 |
| routers.json | {"组名": ["平台:模型", …]} | 组名即客户端 model 名；一个模型只能绑一个平台 |
| decision_cache.json | 键=组名|b1|b2|b3|平台列表；值含 provider/model/url/vision/coding/tools/reasoning/context/max_output/params/desc | 特征位语义未验证（U-01）；缓存无版本/过期策略 |
| models_meta.json | aliases(2)、context_limits(32)、supports_vision(21)、supports_coding(16)、supports_tools(18)、supports_reasoning(15)、reasoning_levels(11)、max_output_tokens(11)、model_params(15)、model_descriptions(18)、non_chat_keywords(53) | 能力矩阵是**数据**而非代码；值得直接借鉴的形态 |
| quality_data.json | {平台||模型: {status_window:[90], latencies:[]}} | 窗口而非单点；无时间衰减 |
| usage.jsonl | {ts, model, provider, pt, ct, tt} | **无 cost 字段**；只能做 token 统计 |
| history.jsonl | 每次体检的 status/code/latency/detail/checked_at | 只保留 52 条；趋势能力弱 |
| preset-info | version、platforms[]、routers、verify_rules[5]、doc_url/usage_url/official_url | 云端可改文案/规则；供应链信任面 |

**设计启示**：原版把「能力矩阵、错误话术、平台模板」都做成了数据；这比把规则写进代码更抗漂移。OmniGate 目前恰好相反：上下文窗口与能力判断硬编码在 src/smart.mjs（CONTEXT_EXACT/FAMILY_CONTEXT/正则），17 家平台一变就要改代码。这是 v0.3 必须纠正的方向。

## 7. 关键算法（行为级）

### 7.1 路由解析与绑定唯一性

    输入 model 字符串
      ├─ 命中路由组名 → 该组候选列表
      ├─ 命中具体模型 → pin
      ├─ provider/model 直连 → 指定上游
      └─ 别名规范化：_canonPlat 别名表；_normModel 取最后一段并小写
    约束：同一模型只能绑定一个平台；已被占用的选项在 UI 禁用并给 title 解释
    输出模型：/v1/models 只暴露路由组名（实测仅 ["日常"]，U-02）

**评价**：用「组名即 model 名」把路由概念藏进 OpenAI 协议，客户端零改造即可用；代价是概念不透明（用户不知道组里有什么）。OmniGate 的 free/auto 是同一思想，但应把组内容与选择理由显式展示。

### 7.2 候选排序与降权（E3）

    硬过滤：能力（vision/tools/reasoning/context）
      → 健康窗口（90 格，fail/ok/error）
      → 延迟
      → 固定/pin 降权（连续 3 败 → 同款备胎，恢复后回切）
      → 云端预编排顺序（cache）优先于本地临时排序
    失败触发：429 / 400 / 连接错误 / 空响应(stall) / 流连接错误
    用量兜底：上游无 usage → 本地估算 pt/ct 后记账

**评价**：没有成本维度、没有请求内容分类、没有 A/B 质量分；本质是「能力过滤 + 预编排 + 健康降权」。这反证了 OmniGate 用**确定性启发式**（复杂度/上下文/成本/延迟）先落地是合理的，不需要 LLM 分类器。

### 7.3 预设差异合并

    existing provider + 空 Key        → 保留
    existing provider + 新 Key        → confirm 列出覆盖项 → 覆盖
    new provider + Key                → 新增
    任一缺失平台未填 Key               → 应用按钮禁用 + 红字列出平台名
    结果                               → 逐平台 ✓/✗ + 解决建议 + 重试

### 7.4 错误分类（verify_rules）

    401/403                → 认证/Key 问题
    429/529/402            → Key 有效，但上游限流/额度中；配置判成功
    超时                   → 查网络/代理
    平台特定关键字          → 实名/绑定/邮箱验证等专属话术
    规则形态：{status:[...], msg_any:[...], verdict, message, retryable}

### 7.5 用量聚合

    窗口：今日 / 近 7 天 / 近 30 天
    维度：total{pt,ct,tt,requests} + by_model{provider,model,requests,pt,ct,tt}
    缺口：无金额、无单价、无剩余额度、无导出、无图表

## 8. 设计模式清单（只命名有证据的）

| 模式 | 在原版的体现 | 证据 | 对 OmniGate 的取舍 |
|---|---|---|---|
| 分层单体 | WebView/HTTP/管理面/数据面/JSON 存储 | §3 | 保留；不要拆服务 |
| Facade | api_admin 把 30+ 端点收在一个管理面 | E2 | 保留；OmniGate 的 /admin/api/* 已是 |
| Adapter | proxy/proxy_tools 适配不同上游协议与鉴权 | 模块名+日志 | 保留；OmniGate adapters/* 更彻底（IR） |
| Strategy | 路由组选择候选；预设平台模板 | routers.json | 保留；策略应可配置、可解释 |
| Chain of Responsibility | 候选逐个尝试，失败切下一个 | 日志 1,104 次 demote | 保留；补 attempt 级审计 |
| Cache-aside | decision_cache 先读缓存，miss 走本地规则 | E1/E3 | 保留；加版本与 TTL |
| 降级（Graceful degradation） | 云端不可达仍可服务 | 日志 route-decision unreachable | **必须保留**；OmniGate 不应引入必需云依赖 |
| 轮询/观察者 | 前端 3–60s 轮询各端点 | §5.2 | 谨慎：OmniGate 应优先事件/按需刷新，轮询只用于日志流 |
| 状态机 | 启动序列、弹窗、向导 | index.html:2653+ | 保留；把状态放服务端契约，UI 只做呈现 |
| 数据驱动策略 | models_meta、verify_rules、preset 模板 | E1/E2 | **最值得借鉴**；OmniGate 应外置模型元数据 |
| Null Object | 空 Key = 保留旧配置 | :1855 | 保留；语义要写进 API 契约 |
| 软失败 | 全候选冷却仍强行尝试 | router.mjs:138（OmniGate 已有同思想） | 保留；解释里必须写明 |
| 仓储（弱） | JSON 文件即存储，无 repository 接口 | 数据文件 | 不照搬：OmniGate 用 SQLite，需显式 DAO |

**不要命名的模式**：原版没有真正的领域模型、聚合、领域事件、CQRS、事件溯源、熔断器（它只有健康窗口+降权，不是标准 breaker）。把这些词贴上去是架构宇航员行为。

## 9. 从原版提炼的 8 条架构原则

1. **本地优先，云端可选**：任何云控都必须有本地兜底；离线时功能降级而不是不可用。
2. **失败必须可解释**：错误分类是数据（规则表），结果页常驻、逐项、可重试。
3. **能力是数据，不是 if/else**：模型能力矩阵/上下文/非对话关键词外置，按版本维护。
4. **健康看窗口，不看单点**：90 格窗口 + 连续失败降权，避免抖动。
5. **统计不能断档**：上游不返回 usage 时本地估算，并标注估算来源。
6. **配置写入要可逆**：空值保留、覆盖确认、失败不跳转、写前备份。
7. **概念藏进协议，但解释要露出来**：组名即 model 名降低接入成本；UI 必须能展开组内容与选择理由。
8. **安全默认值不能靠用户**：Host 校验、CSP、Key 不进 HTML、管理令牌不进 URL。

## 10. 明确不可借鉴 / 不应复制

| 项 | 原因 |
|---|---|
| license/activation/设备绑定/卡密/续费 | 法律与伦理红线；且与产品定位无关 |
| 云端下发预设作为**必需**路径 | 隐私、离线可用性、供应链风险 |
| Key 明文落盘、/api/providers 回传明文 | 安全缺陷（R-03） |
| Key 注入 HTML、无 Host 校验、无 CSP | DNS rebinding + XSS（R-01/R-04） |
| 无 schema 版本的 JSON 写入 | 配置漂移、无迁移、崩溃半写 |
| 全站轮询、无图表、无金额、无导出 | 体验与信息密度短板（R-17 反例） |
| macOS 玻璃拟态 + 0 响应式断点 | 视觉负债；OmniGate 保留自己的紫色体系即可 |
| 打包测试依赖、无裁剪 | 供应链面膨胀（R-05） |

## 11. 原版架构的未验证项（不得当结论）

| ID | 未验证 | 影响 |
|---|---|---|
| U-01 | 三个特征位的具体语义 | 无法确认「按需增强」的触发条件 |
| U-02 | /v1/models 只暴露 1 个组的原因 | 可能是配置/过滤策略，不能推断为设计意图 |
| U-03 | 云端 route-decision 的入参/出参 | 只能确认「云端预编排 + 本地缓存」的存在 |
| U-04 | presets 刷新/回退阈值 | 不能量化离线降级时延 |
| U-05 | DNS rebinding 全链路可利用性 | 只能确认 Host 头未校验 + Key 在 HTML；未做浏览器实证 |
| U-06 | 公告属性注入是否真能执行 | 静态推断，未构造 payload |
| U-07 | expected_hash 的生成语义 | 不能据此判断文件是否被替换 |

## 12. 第一部分交付物核对

- 模块图：§2/§3（上下文 + 容器 + 模块表）。
- 关键时序：§5.1/§5.2/§5.3。
- 数据结构：§6（字段、不变量、风险）。
- 设计模式：§8（有证据才命名）。
- 证据：报告章节与行号；未验证项单列 §11。
- 结论：可借鉴的是「失败解释 + 数据驱动 + 三层降级」，不可借鉴的是授权/云依赖/安全缺陷/视觉壳。

---

# 第二部分 OmniGate v0.3 架构蓝图（Phase 2）

## 13. 现状基线与差距

### 13.1 实测基线（2026-11-22 09:40–09:52）

| 项 | 事实 | 证据 |
|---|---|---|
| 形态 | 零运行时依赖、纯 ESM、Node ≥22、单文件 UI | package.json；src/*.mjs |
| 版本 | package.json 仍 0.2.0，但 src 已有 v0.3 端点 | package.json vs server.mjs |
| 模块 | adapters 3 个、ir、router、smart、onboarding、ledger、cache、redis、auth、quota、freepool、guide、probe、server ~1,040 行 | src/ |
| 存储 | node:sqlite（DatabaseSync）、WAL、requests/keys 两表 | src/ledger.mjs |
| 测试 | node test/suite.mjs：**68 / 69 通过**；1 条 UI 导航断言失败 | 实测输出（§28） |
| 新端点 | explain/clients/onboarding/diagnose/advice 已实现 | src/server.mjs:1008–1050 |
| 新端点消费者 | **0 个**：ui/index.html 不请求它们 | grep 实测 |
| 客户端配方 | 服务端 9 条；UI 静态 6 条 | onboarding.mjs vs ui/index.html:989 |
| 金额 | 服务端 cost_usd（USD/百万 token）；UI 显示 ¥ | README.md:228；ui:660/1018 |
| 定价 | catalog 17 家全部无 pricing；providers.json 两家 pricing={0,0} | 实测 |
| 决策持久化 | requests 表无 strategy/decision 字段 | ledger.mjs |

### 13.2 DESIGN.md v2 与实现的偏差

DESIGN.md 宣称 Fastify + TypeScript、React/Vite/Tailwind、SQLite/Postgres、Electron/Tauri、WASM 插件、OTel；实际是**零依赖 ESM + 原生单页 + node:sqlite**。这不是「实现落后」，而是**文档没有随取舍更新**。本文以实际代码为准，并把 DESIGN.md 的 M3（Electron 前置）正式撤销（ADR-011）。

### 13.3 当前最重要的 6 个架构问题

1. **定价诚实性**：缺失定价 → {input:0,output:0} → 被当作免费 + 成本 0 + UI ¥0.00。破坏成本卖点与路由正确性。
2. **契约漂移**：服务端 5 个新端点无消费者；UI 自写 6 条配方；同一概念两套实现。
3. **评分不可比**：router.score 返回的量纲随策略变化（cost 可达数百、latency 可达 100000、quota 是 token 数、priority 是 0–100），smart 再叠加 ±6 的常量惩罚；决策里的 score 没有单位，无法解释。
4. **能力兜底绕过硬过滤**：providers 的 capabilities 只有 ["text"]，工具请求 needs=['tools'] 时 router.plan 会走 forced 兜底，smart 只检查图片不检查 tools，可能把工具请求发给不支持工具的模型。
5. **审计缺口**：failover 的中间失败只拼进 error 文本；无 attempts 表、无 route_id/decision，历史请求无法回答「为什么走它」。
6. **管理员令牌不可用**：UI 不发送 x-admin-token；一旦 settings.admin.token 配置，控制台全 401；且服务端接受 URL query token，存在泄露面。

## 14. 架构目标与质量属性

| 质量属性 | v0.3 目标 | 验证方式 |
|---|---|---|
| 可解释性 | 100% 代理响应带 route-id + 决策摘要；UI 可展开候选/排除原因 | e2e 断言 + /admin/api/decisions/:id |
| 确定性 | 同输入同配置 → 同决策；并列有稳定 tie-break | 单测：重复 100 次结果一致 |
| 延迟 | 路由决策纯内存 p99 < 2ms；端到端 p50 ≤ 65ms（PRD） | bench + 计时用例 |
| 诚实性 | 未知定价不显示 0/免费；未计价请求计数可见 | 单测 + UI 空态/徽标 |
| 可维护性 | 领域层零 I/O；边界由 arch-check 强制 | scripts/arch-check.mjs |
| 可回滚 | 新策略可一键回退（配置或环境变量） | OMNIGATE_ROUTE_V2=0 回归 |
| 安全 | Host 白名单、CSP、令牌仅 header、Key 不进 HTML | 安全回归用例 |
| 兼容性 | 旧配置/旧账本可读；旧管理 API 不破坏 | 迁移夹具 + 旧 URL 用例 |

**非目标**：多租户、计费商城、卡密/DRM、云端必需依赖、完整聊天客户端、插件市场（v0.5+）。

## 15. 目标架构：模块化单体（4 层 + 组合根）

### 15.1 逻辑分层

    L0 Edge（HTTP/SSE/静态资源）
      server.mjs：路由表、鉴权、解析、响应编码、错误映射
        │ 只调用应用服务；不直接写 SQL、不直接打分
        ▼
    L1 Application（用例编排）
      proxy-service：鉴权→解析→路由→缓存→尝试→记账→指标
      runtime-facts / diagnostics-service：采集事实，调用纯规则
      onboarding-service：事实→进度/建议/客户端视图
        │ 依赖领域策略 + 基础设施端口
        ▼
    L2 Domain（纯函数，无 I/O）
      ir（协议中间表示）
      routing-policy（画像/硬过滤/打分/解释）
      model-registry（上下文/能力/价格查询，带来源）
      pricing（三态定价/成本/未计价）
      diagnostics / onboarding / client-recipes（纯数据变换）
        │ 不 import 任何 node:fs/net/sqlite
        ▼
    L3 Infrastructure（适配器）
      ledger（SQLite）、cache（内存+可选 Redis）、provider adapters、
      config-store、probe、metrics、clock
        │ 实现 L2 定义的端口；可被 L1 调用
        ▼
    L4 Platform（脚本/打包/文档/测试）

### 15.2 依赖规则（唯一允许方向）

| 从 \ 到 | Edge | Application | Domain | Infrastructure |
|---|---|---|---|---|
| Edge | — | ✅ | ✅（类型/纯函数） | ⚠️ 仅组合根（创建实例） |
| Application | ❌ | — | ✅ | ✅（通过端口） |
| Domain | ❌ | ❌ | — | ❌ |
| Infrastructure | ❌ | ❌ | ✅（实现其类型） | — |

- 禁止：Domain → Infra、Infra → Application、Edge → SQL/文件、Domain 里出现 Date.now() 之外的 I/O。
- 时间、随机数、ID 生成通过参数注入（clock/id 端口），保证可测与可回放。
- 用 scripts/arch-check.mjs 扫描 import 图；违反即 npm test 失败。

### 15.3 文件落点（v0.3 最小改动，v0.4 再物理搬迁）

| 逻辑模块 | v0.3 落点 | 说明 |
|---|---|---|
| Edge | src/server.mjs | 保留，但只留路由/解析/编码；handleProxy 编排迁出 |
| 代理用例 | src/app/proxy-service.mjs（新） | 从 handleProxy 抽出；可单测（注入假 router/ledger/fetch） |
| 事实采集 | src/app/runtime-facts.mjs（新） | 现在嵌在 server.mjs:236；抽成可测函数 |
| 路由策略 | src/routing-policy.mjs（新；从 smart.mjs 拆） | 纯函数：rank({candidates, profile, policy})；smart.mjs 保留兼容 re-export |
| 模型注册表 | src/model-registry.mjs（新） | 读 config/models.meta.json + catalog；纯查询 |
| 定价 | src/pricing.mjs（新） | 三态、成本、聚合；UI 与账本共用 |
| 诊断/建议 | src/onboarding.mjs 拆分：diagnostics.mjs / advice.mjs | 保持导出兼容，避免破坏测试 |
| 客户端配方 | src/client-recipes.mjs（新） | 校验 config/clients.json；buildClients 变薄 |
| 基础设施 | src/ledger.mjs、cache.mjs、redis.mjs、adapters/*、probe.mjs | 暂不移动；加端口注释与 arch-check 例外 |
| 组合根 | server.mjs 顶部 createApp | 创建 ledger/cache/router；禁止其他模块 new 基础设施 |

**为什么先逻辑分层、不物理搬迁**：v0.3 是并行开发 + 17 条 UI 断言 + 无 git 的环境，整树搬迁的回归风险高于收益。先让边界可执行（arch-check + 纯函数单测），v0.4 再按层移动目录；这是可逆决策。

## 16. 应用服务契约（签名级，不含实现）

    // src/app/proxy-service.mjs
    export async function proxyChat(ctx, req, res, ingress, body, modelHint)
    // ctx: { settings, providers, aliases, router, ledger, cache, metrics, auth, fetchImpl, clock, idGen }
    // 返回：void（写 res）；抛出：HttpError（由 Edge 映射）
    // 职责：auth → parse → route → cache → attempt loop → ledger/metrics → encode
    // 不在本函数内：HTTP 路由匹配、JSON 解析、静态资源

    // src/routing-policy.mjs
    export function buildProfile(ir, { maxTokens, strategy, complexityOverride })
    // → { tokens, maxOut, needed, caps, hasTools, hasImages, intent, complexity, strategy }
    export function rankCandidates({ profile, candidates, policy, telemetry })
    // → { decision, ordered }  // 纯函数；不读文件、不发网络
    export function explainDecision(decision) // → 一句话人话 + 结构化 why[]

    // src/model-registry.mjs
    export function createModelRegistry({ meta, catalog, providers })
    // → { lookup(providerId, model) → ModelInfo, list() → ModelInfo[] }
    // ModelInfo: { contextWindow, maxOutput, capabilities[], pricing: PriceTriState, tier, source, verifiedAt, confidence }

    // src/pricing.mjs
    export function priceOf(modelInfo) // → { known:boolean, free:boolean, input, output, currency, source }
    export function costOf(modelInfo, usage) // → number|null（null=未计价）
    export function summarizeCosts(rows) // → { usd, pricedRequests, unpricedRequests, freeRequests }

    // src/onboarding.mjs（兼容导出）
    export function buildDiagnose(facts) // 纯；facts 版本化
    export function buildOnboarding(facts) // 纯；只描述进度，不持久化
    export function buildAdvice(facts) // 纯；规则表驱动
    export function buildClients({ baseUrl, apiKey, model, catalog }) // 纯；从 clients 数据渲染

## 17. 路由策略 v2（核心决策）

### 17.1 处理流水线

    1. 归一化 model：别名（最长前缀通配）→ provider/model 直连 → providers[].models 扫描
    2. 硬过滤（任何一条不满足即排除，原因可枚举）
       - 非对话模型（embed/rerank/tts/…）
       - 能力：vision / tools / reasoning / long（模型级 capabilities）
       - 上下文：ctx < ceil(needed × 1.05)
       - 协议不支持 / provider disabled / key 缺失
       - breaker open（熔断）→ 除非全池都 open
    3. 复杂度分层：light / standard / heavy（阈值可配置；支持 x-omnigate-complexity 覆盖）
    4. 打分（0–100，分量可解释）
    5. 排序：分数降序 → provider priority → provider id → model id（稳定）
    6. 冷却：有新鲜候选时不用冷却候选；全冷却时软失败并标注 cooldown-forced
    7. 决策对象：id / policyVersion / inputs / chosen / components / alternatives / excluded / notes
    8. 输出：x-omnigate-route-id + 紧凑 x-omnigate-decision（不放大段 JSON）

### 17.2 评分模型（替换当前量纲混用的 score）

    total = 100 × Σ(w_i × component_i) − penalty
    component ∈ [0,1]；权重按复杂度档位配置；所有分量写入 decision.components

| 分量 | 定义 | light | standard | heavy |
|---|---|---|---|---|
| quality | 意图/能力匹配（代码/视觉/工具/推理专精 + 档位匹配） | 0.15 | 0.25 | 0.40 |
| cost | 已知价格按候选集 min-max 归一（越低越高分）；未知=0.5 中性 | 0.25 | 0.25 | 0.20 |
| latency | EWMA 延迟归一（越低越高分）；未知=0.5 | 0.35 | 0.20 | 0.10 |
| free | 明确免费=1；明确付费=0；未知=0.3 | 0.15 | 0.15 | 0.10 |
| headroom | clamp((ctx − needed) / ctx, 0, 1) | 0.05 | 0.10 | 0.15 |
| reliability | 1 − errorRate（窗口）；冷却/熔断=0 | 0.05 | 0.05 | 0.05 |

    penalty：刚失败过（同 provider/model 最近 60s）+8；上下文 < needed×1.5 +5；非专精代码模型接代码请求 +3。

**为什么不用当前 score**：当前 score 在 latency 策略下可能是 100000（未知延迟默认值），在 cost 策略下是数百，在 priority 下是 0–100，再叠加 ±6 的常量；同一决策里比较「分数」没有意义，也无法向用户解释。归一化后每个分量都有界、可加权、可拆解。

**为什么不用纯字典序**：字典序（先能力、再成本、再延迟）更简单，但无法表达「轻请求更看重延迟、重请求更看重质量」的连续权衡，也无法给用户「差一点被选中」的量化解释。加权 + 分量展示是 PRD F3 要求的形态。

**确定性**：所有输入来自请求、配置、内存遥测；排序有完整 tie-break；同一输入重复调用结果一致。禁止在打分中读文件/发网络/用随机数。

### 17.3 决策对象 schema（v1）

    {
      "id": "rt_01J...",
      "policyVersion": "route-v2",
      "createdAt": 1760000000000,
      "request": {
        "model": "free/auto",
        "strategy": "auto",
        "tokens": 812,
        "maxOut": 1024,
        "needed": 1836,
        "intent": "chat",
        "complexity": "light",
        "caps": ["text"]
      },
      "chosen": {
        "provider": "sensenova",
        "model": "sensenova-6.8-flash-lite",
        "contextWindow": 131072,
        "pricing": { "known": true, "free": true, "currency": "USD", "input": 0, "output": 0, "source": "catalog" },
        "score": 78.4,
        "components": { "quality": 0.6, "cost": 1, "latency": 0.9, "free": 1, "headroom": 0.98, "reliability": 0.95 }
      },
      "alternatives": [
        { "provider": "modelscope", "model": "Qwen/Qwen3.5-27B", "score": 71.2, "reasonNotChosen": "延迟更高" }
      ],
      "excluded": [
        { "reason": "context", "count": 3 },
        { "reason": "capability:tools", "count": 2 },
        { "reason": "breaker", "count": 1 }
      ],
      "notes": ["所有免费候选均可用", "未计价候选 0 个"]
    }

隐私约束：**不存 prompt 文本、不存 system、不存 tool 参数**；只存 token 估算、意图、能力、分数。完整 JSON 仅内存 + 可选落库（≤2KB，截断 alternatives/excluded）。

### 17.4 响应头契约

    x-omnigate-route-id: rt_01J...
    x-omnigate-decision: <percent-encoded compact string>
    x-omnigate-intent: chat|code|vision
    x-omnigate-tier: light|standard|heavy
    x-omnigate-tokens-est: 812
    x-omnigate-provider: sensenova
    x-omnigate-upstream-model: sensenova-6.8-flash-lite
    x-omnigate-request-id: req_...
    Access-Control-Expose-Headers: x-omnigate-route-id, x-omnigate-decision, ...

**当前缺陷**：server.mjs:350 设置的是 x-omnigate-access-control-allow-expose-headers，不是标准 access-control-expose-headers；浏览器跨域客户端读不到这些头。修复是改一个头名 + e2e 断言。

### 17.5 失败语义

- 非流式：逐候选尝试；全部失败 → 502，错误体含 attempts（provider/model/status/reason），并落一条 error 账本 + attempts 表逐条。
- 流式：响应头一旦写出就不能切候选；上游失败 → SSE error 事件 + 结束，并在账本标记 stream_partial；**不得**静默挂起。
- 冷却：有新鲜候选时跳过冷却；全冷却时按 cooldownUntil 升序强行尝试，decision.notes 写明「所有候选都在冷却，已强行尝试 X」。
- 熔断：breaker open 的 provider 默认排除；全 open 时软失败（forced），并标注风险。

## 18. 定价与成本（回答 PRD Q1）

### 18.1 三态定价

    type PriceTriState =
      | { known: true, free: true,  input: 0, output: 0, currency: "USD" }
      | { known: true, free: false, input: number, output: number, currency: "USD" }
      | { known: false, free: false, currency: "USD" }

- **未知 ≠ 免费 ≠ 0**。未知显示「—」/「未计价」，不参与 cost 归一（component=0.5），不进入「免费」计数。
- 只有 billing.free === true（或价格显式为 0 且 source=free-tier）才显示「免费」。
- 成本公式：(input/1e6)*price.input + (output/1e6)*price.output；未计价返回 null。
- 账本：cost_usd 允许 NULL；新增 cost_status TEXT（known/free/unknown）与 currency TEXT DEFAULT 'USD'；旧行迁移为 unknown（诚实），不是 0。
- UI：KPI 显示 $0.00 仅当有已知成本；否则显示「—」+「未计价 N 次」徽标；人民币换算推迟到 v0.4，需 fx:{cnyPerUsd,source,asOf} 配置，不能硬编码。

### 18.2 数据来源与优先级（Q1 答案）

    provider.model.pricing（显式，最高）
      > models.meta[provider/model].pricing（显式，按模型）
      > models.meta[model].pricing（显式，全局）
      > catalog.pricing（若未来补充）
      > 未知
    上下文/能力同理：explicit > provider/model > 全局 model > 家族推断 > 默认（并标 source=heuristic）

- 维护责任：catalog 维护者每月核对一次免费平台价格；付费模型由用户显式填写（UI 表单 + JSON 均可）。
- 不从上游客服端响应推断价格（没有标准字段）。
- 每条元数据带 source、verifiedAt、confidence，UI 可展开「这个数从哪来」。

## 19. 诊断 / 建议 / 向导 / 客户端配方契约

### 19.1 诊断（buildDiagnose）

    facts v1：{ providers, pools, keyCount, requestCount, modelCount, authEnabled,
               adminTokenSet, loopback, ledgerOk, cacheEnabled, catalogOk,
               routeSample, stats, cooldowns, now }
    check：{ id, label, status: pass|warn|fail, detail, nextAction: {label,type,target}|null }
    约束：纯函数；不联网；status 只用三态；每个 fail 必须有 nextAction；
          规则 id 稳定（UI 深链/测试依赖），文案可改、id 不可改。

### 19.2 建议（buildAdvice）

    advice：{ level: error|warn|info, id, title, detail, action, impact?, evidence? }
    规则：最多 3 条（服务端可返回全部，UI 截断）；按 impact 降序；只读，不自动改配置；
          每条必须给账本证据数字（否则是猜）；规则表驱动，单测逐条覆盖。

### 19.3 向导状态机

    服务端只回答「事实 + 进度」，不持久化向导状态：
      steps: env → provider → key → model → first   （5 个检查点）
      UI 把 5 个检查点压成 3 屏：欢迎/协议 → 选平台+填 Key（含探测）→ 测试并接入客户端
    客户端状态：localStorage 的 wizardDismissedAt / lastStep；不存 Key。
    不变量：
      - 探测中不得整屏转圈；逐项点亮（key 格式 → /models → 1-token 对话 → 写配置）。
      - 写配置前 diff + 覆盖确认 + .bak；失败停在失败项，不前进。
      - 成功必须真实调用一次（可跳过，但跳过要标记为未验证）。
      - 任何一步可退出，退出后可恢复。

### 19.4 客户端配方（config/clients.json）

    {
      "version": 1,
      "updatedAt": "2026-11-22",
      "clients": [{
        "id": "cherry",
        "name": "Cherry Studio",
        "kind": "desktop",
        "site": "https://cherry-ai.com/",
        "baseUrlPath": "/v1",
        "model": "free/auto",
        "steps": ["…三步文字…"],
        "snippet": { "lang": "json", "template": "{...}" },
        "confidence": "high|medium|low",
        "verifiedAt": "2026-11-22",
        "versionRange": ">=1.4 <2",
        "source": "E2|E3"
      }]
    }

- 服务端校验：id 唯一、必填字段、URL https、snippet 模板变量只允许 {{baseUrl}}/{{apiKey}}/{{model}}；不执行模板。
- UI 只消费 /admin/api/clients，不再内置配方。v0.3 只复制，不写配置。
- 置信度 low 的卡片显示「界面可能不同」+ 通用 OpenAI 兼容兜底；verifiedAt 超过 90 天显示「待复核」。
- 安全：不把真实 Key 写进日志；复制内容由浏览器本地拼接；不引入第三方图标资源（用文字缩写/自绘 SVG）。

## 20. 数据模型与迁移

### 20.1 账本（SQLite，增量、向后兼容）

    -- 既有 requests 保持不变；新增列（失败则跳过，迁移幂等）
    ALTER TABLE requests ADD COLUMN route_id TEXT;
    ALTER TABLE requests ADD COLUMN strategy TEXT;
    ALTER TABLE requests ADD COLUMN decision_json TEXT;   -- ≤2KB 摘要
    ALTER TABLE requests ADD COLUMN cost_status TEXT;     -- known|free|unknown
    ALTER TABLE requests ADD COLUMN currency TEXT DEFAULT 'USD';

    CREATE TABLE IF NOT EXISTS attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      attempt_no INTEGER NOT NULL,
      provider TEXT,
      upstream_model TEXT,
      status TEXT,              -- ok|http_error|network|timeout|stream_error
      http_status INTEGER,
      latency_ms INTEGER,
      error TEXT,
      cooldown_seconds INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_attempts_request ON attempts(request_id);

    CREATE VIEW IF NOT EXISTS v_daily_cost AS
      SELECT date(ts/1000,'unixepoch','localtime') day, provider,
             SUM(CASE WHEN cost_status='known' THEN cost_usd ELSE 0 END) usd,
             SUM(CASE WHEN cost_status='unknown' THEN 1 ELSE 0 END) unpriced
      FROM requests GROUP BY 1,2;

- 迁移策略：启动时 PRAGMA user_version + 幂等 ALTER；失败只告警不阻塞服务；旧库可读。
- 写入时机：先写 attempts（每次尝试），请求结束写 requests（最终结果）；同一事务写 requests + 最终 attempt。
- 回放：requests 存 body_preview（可选）；decision_json 只存摘要，回放时重新计算并 diff，不依赖历史 prompt。

### 20.2 配置新增（全部可选，缺省即当前行为）

    {
      "settings": {
        "smart": { "enabled": true, "policyVersion": "route-v2", "weights": null },
        "pricing": { "currency": "USD", "fx": null },
        "security": { "hostCheck": true, "allowedHosts": [] },
        "admin": { "token": "", "allowQueryToken": false }
      },
      "models": { "metaPath": "config/models.meta.json" },
      "clients": { "path": "config/clients.json" }
    }

- smart.enabled=false 回退 v0.2 的 router.plan；OMNIGATE_ROUTE_V2=0 作为运维应急开关（PRD R1 要求的回退路径）。
- allowQueryToken 默认 false；true 仅用于脚本兼容，并在响应头/日志提示弃用。

## 21. API 契约与前端接线

### 21.1 版本与兼容

- 所有 /admin/api/* 响应增加 apiVersion: 1（不改变既有字段）；破坏性变更走 /admin/api/v2/*，v0.3 不做。
- 管理令牌：仅 x-admin-token header；移除 query token 作为默认路径；CORS 对 /admin/api/* 限制为同源（/v1/* 保持 *）。
- 新增 POST /admin/api/explain（body：model/prompt/maxTokens/strategy），保留 GET 作为弃用兼容；GET 不落日志、不回显 prompt 之外的文本。
- 新增 GET /admin/api/decisions/:routeId（摘要）；GET /admin/api/attempts?requestId=（审计）。

### 21.2 接线矩阵（当前 → 目标）

| UI 面 | 目标数据源 | 现状 | 动作 |
|---|---|---|---|
| 3 步向导 | /admin/api/onboarding + /admin/api/guide + /admin/api/providers | UI 自算、只调 guide/providers | 改为读 onboarding 进度；保留本地步骤状态 |
| 体检/建议卡 | /admin/api/diagnose、/admin/api/advice | 未调用 | 首页健康条 + 额度页建议卡接入；失败态可重试 |
| 客户端接入 Tab | /admin/api/clients | 静态 6 条 | 删除静态数组，渲染 API 9 条；缺字段用通用卡 |
| 路由解释 | /admin/api/explain + 响应头 route-id | 未调用 | 日志详情「为什么走它」；对话台显示 route-id |
| 额度/成本 | /admin/api/quota、/usage、/overview | 已用，但 ¥/未知不分 | 统一 USD、未计价计数、图表格回退 |
| 路由页（新增） | /admin/api/aliases、/free-pool、/cooldown | 无页面 | P1：别名 CRUD + 预览；空组拦截 |

## 22. 信息架构、页面契约与视觉

### 22.1 页面（保留 7 页 + 新增路由页）

| 页 | 主要问题 | 首屏动作 | 空态动作 | 数据源 |
|---|---|---|---|---|
| 概览 #overview | 今天该做什么 | 继续向导 / 发第一条测试 | 3 步向导 | overview/onboarding/advice |
| 快速接入 #guide | 平台怎么接、客户端怎么接 | 选平台填 Key / 复制配方 | 推荐 3 家免费平台 | guide/clients |
| 提供商 #providers | 上游是否健康 | 新增/测试 | 从目录添加 | providers/catalog |
| 额度与用量 #quota | 钱花在哪、额度够不够 | 看未计价/冷却 | 去发一条请求 | quota/usage/advice |
| 请求日志 #logs | 为什么慢/失败 | 打开详情看路由解释 | 发一条请求 | logs/decisions |
| 访问密钥 #keys | 谁能用、限额 | 签发 Key | 签发第一个 | keys |
| 调试台 #play | 通不通 | 发一条消息 | 预填 free/auto | chat |
| 路由 #routing（新） | 组里有什么、为什么选它 | 新建别名/预览 | 用免费池模板 | aliases/free-pool/explain |

### 22.2 视觉与图表

- 保留现有紫色 accent（#7c3aed / #a855f7）；语义色只用于状态；不引入第三种饱和色。
- 数字统一 font-variant-numeric: tabular-nums；金额 USD，未知显示「—」。
- 零依赖内联 SVG：7 天 sparkline、按平台成本堆叠条、免费池构成环形；每图带标题/单位/截止时间/空态/**表格回退**。
- 骨架屏替代「加载中…」；空态必须带动作；错误态给「重试 + 复制诊断」。
- 响应式：<900px 侧栏变顶部 Tab；键盘可达；对比度 ≥4.5:1；尊重 prefers-reduced-motion。
- 字体/图标：系统字体 + 自绘 SVG symbol；不引入原版图标/截图/字体。

## 23. Clean-room 边界与原创性治理

### 23.1 五段流水线

    ① 观察（E1/E2）：只记录文件元数据、API 形状、交互行为，不复制内容
    ② 行为规格：用「输入→状态→输出→错误」描述，不含代码/HTML/CSS/文案原文
    ③ 独立设计：本文的模块、契约、数据模型（不参考原版实现）
    ④ 实现：仅依据规格；禁止打开原版模板/JS/资源对照写代码
    ⑤ 审查：代码相似性 + 文案/资源比对 + 许可证检查；产出 ORIGINALITY.md

### 23.2 允许 / 禁止清单

| 允许 | 禁止 |
|---|---|
| 架构思想（本地优先、三层降级、数据驱动规则） | 原版 Python/JS/HTML/CSS 代码片段 |
| 行为规格（空 Key 保留、覆盖确认、逐项结果） | 原版模板、样式、图标、截图、字体、announcement 文案 |
| 公开协议（OpenAI/Anthropic/Gemini） | license/activation/DRM 相关代码或绕过方法 |
| 竞品公开文档中的概念 | 逐字节复制二进制/资源；把反编译产物入库 |
| 自己重写的 UI 文案 | 原版营销句/错误话术原文（如「同款备胎顶上直至恢复」） |

### 23.3 证据与仓库卫生

- _recon/、_gw_probe/、目标安装目录**不得**进入仓库/打包产物；打包 allowlist 只含 src/ui/config/docs/scripts/test。
- 原版资源（模板 149,870 B、announcement.json、models_meta.json）不得复制进 config；只允许**重新表达**的字段（如上下文窗口数值属于事实，可独立核实后录入）。
- 依赖：继续零运行时依赖；若未来引入，许可证白名单 MIT/Apache-2.0/BSD/ISC，禁 GPL/AGPL（分发二进制），生成 NOTICE。
- 无 git 的现状：用 docs/PROVENANCE.md 记录「功能 → 规格来源 → 实现文件 → 审查人 → 相似性检查」；每次交付附文件哈希清单。

### 23.4 审查清单（给 Code Reviewer）

1. 是否出现原版字符串/样式类名/HTML 结构？用禁用词表 grep。
2. 是否复制了原版资源文件（图片/SVG/字体/JSON）？比对哈希。
3. 路由/诊断规则是否能用本文规格解释？不能解释的实现视为「来源不明」。
4. 是否读取/引用 license 模块？一旦出现即阻断。
5. UI 文案是否为团队原创？与公告/模板做相似度抽查。
6. 依赖与许可证是否在白名单？

## 24. 架构决策记录（ADR）

### ADR-001 模块化单体，不拆服务
- 状态：Accepted
- 上下文：单用户本机、零依赖、低并发；拆服务会引入进程管理、端口、序列化、部署复杂度。
- 决策：保留单进程 + 逻辑分层；应用服务可用进程内调用。
- 备选：微服务（否决：运维成本 > 收益）；插件进程（否决：v0.5 再评估）。
- 后果：边界靠 arch-check/单测强制；未来多用户时可把 proxy-service 抽成独立进程。
- 验证：依赖矩阵检查；p50 基线不退化。

### ADR-002 零依赖 Node 22 + 原生单页
- 状态：Accepted
- 上下文：便携包、离线、供应链最小化；现有 63–160 KB 单页 UI 已验证。
- 决策：不引入 Fastify/React/ORM/图表库；用 node:http、node:sqlite、内联 SVG。
- 备选：Fastify+TS（否决：构建链/依赖/分发复杂度）；React+Vite（否决：v0.3 无组件化收益）。
- 后果：HTTP/UI 细节自维护；用测试与 lint 补；触发迁移条件：多用户/团队 >3/UI >300 KB 且组件复用显著。
- 验证：package.json dependencies 为空；构建产物无 node_modules。

### ADR-003 IR 优先的协议翻译
- 状态：Accepted（沿用）
- 上下文：OpenAI/Anthropic/Gemini 三进三出；两两翻译是 N²。
- 决策：所有入口 → IR → 所有出口；适配器只做 IR↔协议。
- 备选：成对适配器（否决：组合爆炸）；直通（否决：无法跨协议）。
- 后果：新协议只加一个 adapter；IR 需保留 passthrough 字段以防信息丢失。
- 验证：三协议 e2e；未知字段透传用例。

### ADR-004 路由策略纯函数化
- 状态：Accepted
- 上下文：当前 rankSmart 直接依赖 router 实例、读 latency Map、做过滤+打分+解释，难单测、难回放。
- 决策：routing-policy 只接收 candidates/profile/policy/telemetry，返回 decision/ordered；I/O 留在应用层。
- 备选：继续在 Router 内打分（否决：职责混杂、无法解释）；独立规则引擎（否决：过度设计）。
- 后果：需要把候选快照传入；Router 只负责别名解析、冷却、熔断状态。
- 验证：纯函数单测（无 mock I/O）；同输入 100 次一致。

### ADR-005 归一化加权评分，替换量纲混用
- 状态：Accepted
- 上下文：现有 score 随策略量纲变化，无法比较/解释；PRD F3 要求分数拆解。
- 决策：0–100，六分量，权重按复杂度档位；分量入 decision；tie-break 固定。
- 备选：字典序（简单但无法连续权衡）；学习型排序（无数据、不可解释，否决）。
- 后果：需维护权重与归一化；未知值用中性 0.5，不伪装成最优。
- 验证：单测覆盖 light/heavy/未知价格/全冷却；决策 JSON schema 校验。

### ADR-006 三态定价与未计价可见
- 状态：Accepted
- 上下文：catalog 无价格、providers 补 0 → 全部“免费”、成本恒 0；UI 又把 USD 显示为 ¥。
- 决策：PriceTriState；未知=NULL；账本 cost_status；UI 显示「—/未计价 N 次」；USD 为唯一显示币种，CNY 换算需显式 fx 配置（v0.4）。
- 备选：缺省 0（否决：误导）；只支持付费（否决：免费池是核心）。
- 后果：图表可能出现缺口；必须给「未计价」解释与补价入口。
- 验证：单测 unknown→null；UI 快照不含 ¥0.00 假免费；KPI 与账本对账。

### ADR-007 决策摘要 + attempts 表，不存 prompt
- 状态：Accepted
- 上下文：需要回答「为什么走它/失败在哪」，但不能扩大隐私面与库体积。
- 决策：requests 增 route_id/strategy/decision_json（≤2KB）+ cost_status；attempts 逐次；不存 prompt/system/tool 参数。
- 备选：存全量请求（否决：隐私/体积）；不存（否决：无法审计）。
- 后果：历史解释是「摘要 + 重算 diff」；调试需开 log.requestBodies。
- 验证：迁移夹具；decision_json 大小上限；隐私 grep（无 prompt 字段）。

### ADR-008 诊断/建议/向导纯规则化
- 状态：Accepted（onboarding.mjs 已是雏形）
- 上下文：规则散落会造成 UI 与服务端两套判断；PRD 要求可测试、可解释。
- 决策：纯函数 + 稳定 rule id；facts 版本化；UI 只呈现；建议只读不自动应用。
- 备选：把规则写进 server（否决：不可测）；LLM 生成建议（否决：成本/不确定性）。
- 后果：规则变更需版本与测试；文案与 id 分离。
- 验证：每条规则一个用例；facts 缺字段时的降级用例。

### ADR-009 客户端接入 v0.3 只复制，不直写
- 状态：Accepted
- 上下文：跨版本路径不稳、写坏他人配置代价高；PRD D2 已定复制为主。
- 决策：clients.json + 复制片段 + 置信度/复核日期；直写推迟 v0.4，需显式同意+备份+回滚。
- 备选：自动写配置（否决：风险/测试矩阵）；只做文档（否决：体验不够）。
- 后果：多两次粘贴；用「检测到首请求」补偿确认感。
- 验证：9 张卡字段齐全；low 置信度卡有兜底；无写文件代码路径。

### ADR-010 管理 API 增量兼容，不 breaking rename
- 状态：Accepted
- 上下文：UI/脚本/测试依赖现有形状；无 git 环境下大规模改名的回归成本高。
- 决策：加 apiVersion/新端点；旧字段保留；query token 弃用但可配置兼容；CORS 分路径。
- 备选：一次性 v2（否决：回归风险）；永久不版本化（否决：无法演进）。
- 后果：短期存在重复字段；文档标注弃用时间。
- 验证：旧端点契约测试；新端点 schema 测试。

### ADR-011 撤销 Electron 作为功能前置
- 状态：Accepted（supersedes DESIGN.md M3）
- 上下文：客户端配置写入只需要 Node fs；Electron 只影响分发形态。
- 决策：v0.3 不做 Electron/Tauri；便携包 + 安装包仍是分发问题；托盘/自启推迟。
- 备选：Electron 壳（否决：体积/安全面/与用户价值无关）；Tauri（否决：Rust 工具链）。
- 后果：没有原生托盘/自动更新；用脚本与文档补。
- 验证：打包产物仍可运行；功能不依赖桌面壳。

### ADR-012 本机安全基线
- 状态：Accepted
- 上下文：原版 R-01/R-03/R-04 证明本地服务也会被 DNS rebinding/XSS 打穿。
- 决策：Host 白名单、CSP、XFO、Key 不进 HTML、管理令牌仅 header、CORS 分路径、静态资源 no-store。
- 备选：仅绑定 127.0.0.1（不足以防 rebinding）；依赖用户浏览器（否决）。
- 后果：内联脚本需 'unsafe-inline'（单页妥协），以「不渲染不可信 HTML」补偿；未来可改 nonce。
- 验证：Host: evil → 403；GET / 不含密钥；admin 无 header → 401；CSP 头存在。

## 25. 迁移计划与验收

### 25.1 分阶段（每阶段可独立回滚）

| 阶段 | 内容 | 完成门槛 |
|---|---|---|
| P0-1 诚实性 | 三态定价、USD 统一、未计价徽标、catalog/providers 不再补 0 | 单测 + UI 快照；KPI 对账 |
| P0-2 契约接线 | UI 改用 /clients、/onboarding、/diagnose、/advice；删除静态配方 | 端点消费者 grep >0；UI 9 卡 |
| P0-3 决策可解释 | routing-policy 纯函数、decision v1、route-id、attempts/decision 落库、expose-headers 修正 | e2e 带头；决策 schema；历史可查 |
| P1-1 能力元数据 | config/models.meta.json、model-registry、tools/vision 硬过滤 | 工具请求不再落到非工具模型 |
| P1-2 体检/建议 | 首页健康条、额度页建议卡、路由页（别名 CRUD/预览） | 12 项体检、建议 ≤3 条 |
| P1-3 视觉 | 骨架屏、SVG 图表 + 表格回退、空态动作、900px | ui-render 断言全绿 |
| P2 | 直写配置（2 家）、迁移包、CNY 换算 | 单独 ADR + 安全评审 |

### 25.2 验收用例（与风险一一对应）

| ID | 用例 | 期望 | 对应风险 |
|---|---|---|---|
| A-01 | pricing 缺失的 provider 发一条请求 | decision.chosen.pricing.known=false；cost=null；UI 显示「—」 | R1 |
| A-02 | GET / 与 /admin/api/clients 的客户端数量 | UI 渲染 9 条，且 grep 无静态 CLIENTS | R2 |
| A-03 | node test/suite.mjs | 全绿（含导航断言接受「快速接入」） | R3 |
| A-04 | tools 请求且 provider caps 只有 text | 不选非工具模型；无候选时明确失败，不 forced | R4 |
| A-05 | 17 家 catalog + 自定义模型加载 | 元数据来源可追溯；无硬编码家族猜测优先于显式值 | R5 |
| A-06 | settings.admin.token 配置后打开控制台 | 出现解锁面板；header 正确；query token 默认拒绝 | R6 |
| A-07 | 流式请求上游中途失败 | SSE error 事件 + 账本 stream_partial；不挂起 | R7 |
| A-08 | 历史请求详情 | 能看到 route_id、候选、排除原因、attempts | R8 |
| A-09 | smart.enabled=false / OMNIGATE_ROUTE_V2=0 | 回退旧策略；响应仍可用 | R9 |
| A-10 | Host: evil.example | 403；CSP/XFO 存在；HTML 不含密钥 | R10 |
| A-11 | 旧账本（无新列）启动 | 自动迁移/跳过；旧行 cost_status=unknown | R11 |
| A-12 | 900px 宽 + 键盘遍历 | 7+1 页可达；焦点可见；图表有表格回退 | R12 |

### 25.3 命令与证据

    node test/suite.mjs                  # 当前 68/69，目标全绿
    node scripts/smoke.mjs               # 端到端
    node scripts/ui-render.mjs           # 真机 DOM 断言
    node scripts/bench.mjs               # 性能基线
    node scripts/arch-check.mjs          # 新增：依赖方向
    node scripts/check-copy.mjs          # 新增：禁用文案/资源相似性

## 26. 风险登记（位置 / 触发 / 影响 / 验证）

| ID | 风险 | 位置 | 触发 | 影响 | 验证 / 最小修复 |
|---|---|---|---|---|---|
| R1 | 未知定价被当成免费，成本恒 0，UI 又显示 ¥ | src/catalog.mjs:47；src/server.mjs:149；ui:660/1018 | 任何未配 pricing 的 provider | 成本卖点失真；路由偏向“伪免费”；用户误判花费 | 单测 unknown→null；UI 断言无 ¥0.00；修复：三态 + USD |
| R2 | 服务端 5 个新端点无消费者；UI 6 条配方 vs 服务端 9 条 | server.mjs:1008–1050；ui:989 | 打开客户端 Tab / 体检 / 建议 | 功能“已实现”但用户看不到；两套文案漂移 | grep 端点消费者；UI 9 卡；修复：删静态数组、接线 |
| R3 | UI 改名导致测试契约漂移（68/69） | ui:588；test/suite.mjs 导航断言 | 运行 npm test | CI 红；发布门槛不可信 | 已复现；修复：更新断言或恢复「接入指引」 |
| R4 | tools/vision 能力兜底绕过硬过滤 | smart.mjs:85/121；router.mjs:112 forced | 工具请求 + provider caps 仅 text | 上游 400；用户以为网关坏 | 单测 tools 请求；修复：rank 内二次硬过滤 + 无候选明确失败 |
| R5 | 上下文/能力硬编码在 smart.mjs，17 家模型漂移 | smart.mjs:8–37 | 新模型/改名/上下文变化 | 误判超限或选错模型 | 元数据来源用例；修复：models.meta.json + 优先级 |
| R6 | 管理令牌：UI 不发送；服务端接受 query token；CORS * | server.mjs:719；ui api() 不带头 | 配置 admin.token 后打开控制台 | 控制台全 401；token 泄露到 URL/日志 | 401 解锁用例；修复：header-only + UI 解锁面板 |
| R7 | 流式失败无法切候选，可能挂起/半截 | server.mjs handleProxy 流分支 | 上游中途断流 | 客户端一直等；账本不完整 | SSE error 用例；修复：明确 error 事件 + stream_partial |
| R8 | 无 attempts/decision 持久化，failover 不可审计 | ledger.mjs schema | 任意失败/切换 | 无法回答“为什么走它/失败在哪” | 历史详情用例；修复：ADR-007 |
| R9 | smart 默认开启且无可配置开关/回退 | server.mjs:297；config DEFAULT_SETTINGS 无 smart | 新策略引入回归 | 无法一键回退；故障面扩大 | 设 smart.enabled=false 用例；修复：默认配置 + 环境开关 |
| R10 | 本地暴露面（若照抄原版） | server.mjs:57/656/719；CSP 已加 | DNS rebinding / 恶意页面 | Key 泄露、配置被改 | Host:evil→403；HTML 无 Key；修复：保持并加测试 |
| R11 | SQLite 迁移失败/旧库不可读 | ledger.mjs init | 旧版本升级 | 启动失败或数据丢失 | 旧库夹具；修复：幂等 ALTER + 备份 |
| R12 | IA 新增路由页/改 DOM 打破 17 条断言 | scripts/ui-render.mjs | 前端重构 | 发布门槛失败 | 先跑旧断言再跑新；修复：只追加不改旧选择器 |

## 27. Handoff（给 lead 与其他角色）

### 给 lead 的拍板项（按优先级）
1. **定价数据维护责任**：catalog 维护者每月核对免费平台；付费模型由用户填。若无人维护，v0.3 只显示「未计价」，不猜价（推荐）。
2. **Q2 是否支持 auto:cheap / auto:fast**：建议 v0.3 不做，保留 free/auto + 别名 strategy 字段；v0.4 再评估（避免 /v1/models 与接入文档膨胀）。
3. **Q5 decision_json 粒度**：建议摘要 ≤2KB + attempts 表；不存 prompt。
4. **Electron 前置**：正式撤销（ADR-011），只作为分发形态。
5. **客户端直写**：v0.3 只复制；v0.4 再开 2 家 + 备份/回滚。

### 给 Backend
- 实现顺序：定价三态 → 决策 schema/落库 → attempts → rank 纯函数 → models.meta → 管理令牌/CORS。
- 迁移必须幂等；旧库/旧配置夹具进测试。
- 流式错误语义与账本状态需要明确枚举。

### 给 Frontend
- 删除 ui:989 的静态 CLIENTS，改消费 /admin/api/clients；向导进度读 /onboarding；建议卡读 /advice；日志详情读 /decisions/:id。
- 金额统一 USD；未知显示「—/未计价」；不要用 ¥ 格式化 cost_usd。
- 保留 7 页选择器，新增路由页只追加；先跑 ui-render 旧断言。

### 给 Code Reviewer
- 按 §23.4 清单审查；重点：原版文案/资源、license 模块、静态配方重复、¥ 符号。
- 要求每轮交付附 docs/PROVENANCE.md 更新与禁用词 grep 结果。

### 给 Benchmarker
- 基线：当前 68/69；端到端 p50 未测（本轮未跑 bench）；决策延迟目标 p99 <2ms。
- 对比维度：TTFSC、错 Key 恢复、429 成功率、未计价比例、决策可解释覆盖率。

### 缺失材料 / 未覆盖
- 原版云端 route-decision 的字段与权重（U-03）——不影响本地启发式落地，但影响“借鉴云端预编排”的深度。
- 原版 license 实现——明确不纳入。
- 17 家平台的真实价格与上下文——需要产品/运营提供可核实来源；本文只给 schema 与优先级，不编造数值。
- 本轮未运行 bench/ui-render（并发编辑 + 时间预算）；数据以 test/suite 实测为准。

## 28. 附：本文用到的实测证据索引

    # 测试基线（68/69，失败项为导航文案）
    cd omnigate && node test/suite.mjs

    # 新端点无消费者
    for p in clients onboarding diagnose advice explain; do grep -c "/admin/api/$p" ui/index.html; done
    # → 0 0 0 0 0

    # 配方数量
    node -e "import('./src/onboarding.mjs').then(m=>console.log(m.buildClients({baseUrl:'x',apiKey:'k'}).length))"
    # → 9；UI 静态数组 → 6

    # 定价全为 0
    node -e "const c=require('./config/catalog.json');console.log(c.providers.filter(p=>p.pricing).length)"
    # → 0
    node -e "const c=require('./config/providers.json');for(const [k,p] of Object.entries(c.providers))console.log(k,p.pricing)"
    # → 两家均为 {input:0,output:0}

    # 关键锚点（行号随编辑漂移）
    src/server.mjs:95 costOf / :149 p.pricing 归一 / :293 handleProxy / :330 rankSmart / :346 决策头 /
    :350 错误的 expose-headers / :656 Host 校验 / :719 query token / :1008 explain / :1023 clients
    src/smart.mjs:85 needs / :103 免费判断 / :111 rankSmart / :121 图片过滤 / :153 free 字段
    src/router.mjs:112 plan / :138 cooldown-forced
    src/catalog.mjs:47 pricing 0
    ui/index.html:588 快速接入 / :660 ¥ / :989 CLIENTS / :1018 fmtMoney

> 本文是架构决策文档，不是实现承诺；所有“建议”均需 lead 拍板后进入开发。未验证项已显式标注，未运行项已说明。
