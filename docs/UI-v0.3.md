# OmniGate v0.3 控制台 · 界面与交互实现说明

状态：已实现并通过仓库自带无头浏览器 UI 回归（17/17）。
范围：omnigate/ui/index.html（单文件、零构建、无外部字体/图片/JS 依赖）。
原创性：仅依据行为规格重写，未复制原版软件的任何视觉资源、文案模板或前端代码。

## 1. 信息架构（固定 7 页）

| 导航 | 页面 id | 目标 | 关键内容 |
|---|---|---|---|
| 概览 | page-overview | 30 秒看懂并开始 | 接口地址/密钥/curl 复制、上手进度环、4 个 KPI、智能路由解释、运行洞察、最近请求、免费池、下一步卡片 |
| 快速接入 | page-guide | 3 步内跑通 | ① 选平台取 Key（17 家目录、搜索、免 VPN/免费/已接入筛选、逐步指引、测试并保存/仅保存）② 接客户端（6 个客户端 + 一键复制 JSON 配置 + 自检说明） |
| 提供商 | page-providers | 管理上游 | 平台表、Key 状态、协议、模型数、冷却/熔断、今日请求、测试/删除、手动添加 |
| 额度与用量 | page-quota | 成本可视化 | 7/30 天切换、KPI、7 日零填充柱状图 + 成本折线、平台额度/用量表 |
| 请求日志 | page-logs | 诊断与重放 | 条数/平台筛选、详情、与上一条 diff、重放 |
| 访问密钥 | page-keys | 多客户端隔离 | 签发（预算/速率/模型白名单）、只显示一次、停用、鉴权状态 |
| 调试台 | page-play | 验证路由 | 模型/别名选择、温度/Token/流式、聊天气泡、实际命中平台与延迟、历史上下文 |

设计取舍：不新增第 8 页；客户端接入作为“快速接入”的第二 tab，避免导航膨胀，符合“3 步内跑通”。

## 2. 傻瓜化路径（关键交互）

### 首次向导（3 步，可在任意页打开）
1. 选平台：默认按「免梯子 → 推荐顺序」排列，首位为商汤日日新（推荐徽标）；卡片显示免费额度、预计耗时、是否需梯子。
2. 粘贴 Key：显示所选平台摘要、官方取 Key 外链；保存前做连通性测试。失败时展示诊断原因，并出现「仍然保存」兜底（写入后可在提供商页修正）。
3. 完成：展示 Base URL / API Key / 模型 free/auto 三个复制字段、6 个客户端快捷入口、一次真实 free/auto 测试（显示实际命中平台）。

触发：首次启动且没有任何已配 Key 的平台时自动打开（localStorage og-wizard-done 记录完成）；侧栏/顶栏/首屏均有入口。
深链：?wizard=1 直接打开第一步；?theme=dark|light 覆盖主题（便于演示与截图）。

### 客户端接入（免 Key 路径）
- 顶部固定展示 Base URL 与 API Key 提示；6 个客户端卡片（Cherry Studio、Chatbox、LobeChat、Open WebUI、NextChat、Cline/Continue）。
- 每卡给出 3 条步骤、Base URL 复制、复制 JSON 配置（client/baseUrl/apiKey/model）、官网外链。
- 自检三问：/models 连通性、鉴权时 Key 必须非空且用已签发 Key、模型名先 free/auto。

## 3. 智能化呈现（不改变后端路由，只把决策讲清楚）

- 智能路由卡：free/smart（复杂度自适应）、free/fast（低延迟轻任务）、free/auto（优先级+额度兜底）；每个通道显示当前候选数或「免费池未建」。
- 运行洞察：由 overview/providers 数据实时生成 4 条以内建议（无平台、免费池空、今日失败、冷却中、鉴权未开），每条可跳到处理页。
- 运行体检抽屉：网关地址、可用平台、免费池、失败数、冷却、访问密钥 6 类检查，给出通过/建议/阻塞计数；可复制纯文本报告。
- 日志：行内详情 + 与上一条 diff + 重放；调试台回答气泡显示实际命中平台/上游模型/延迟/Token，验证降级是否发生。

## 4. 状态与反馈

- 加载：首屏 API 返回前 KPI/表格显示骨架或空态；引导页 3 条骨架卡。
- 空态：免费池、最近请求、平台表、日志、密钥均有「下一步该做什么」的空态，不只写“暂无数据”。
- 错误：API 失败保留页面结构，局部显示原因并 toast；网关整体不可达时侧栏状态变红、洞察显示连接失败。
- 成功：保存平台后局部结果行 + toast + 自动刷新核心数据；测试结果显示模型数与是否写入配置文件。
- 所有破坏性操作（删除平台/停用 Key）有 confirm。

## 5. 设计系统

- 浅色 token：bg #f5f6fb、panel #fff、ink #101426、accent #6a5af9、accent-2 #8b5cf6、accent-3 #22d3ee、line #e6e8f2、radius 16。
- 深色 token：bg #080a12、panel #0f1320、line #202739、accent #8b84ff；侧栏两种主题均为深色，保证品牌连续性。
- 字体：系统字体栈；等宽用于地址/模型/Key；不加载外部字体。
- 组件：卡片、KPI、lane、insight、badge、segmented、table、chat bubble、modal、drawer、toast、空态、骨架、sparkline、SVG 柱线图。
- 动效：页面淡入 220ms、弹窗 240ms、气泡逐字；全部在 prefers-reduced-motion 下关闭。
- 图标：内联 SVG sprite（34 个 symbol），无图片资源。

## 6. 可访问性与键盘

- 跳转链接「跳到主要内容」；nav/main 语义；对话框 role=dialog + aria-modal + aria-labelledby。
- 所有图标按钮有 aria-label；tabs 有 role=tab + aria-selected；表单均有可见 label 或 aria-label。
- 键盘：Tab 可达；Esc 关闭弹窗/抽屉/移动导航；调试台 Ctrl+Enter 发送；向导 Key 输入 Enter 提交。
- 焦点环使用 :focus-visible；对比度按 WCAG AA 目标选色（未跑自动化 axe，列为待办）。

## 7. 验证证据

命令（在 omnigate 目录）：
    node --check .tmp/v3/script.check.js
    node scripts/ui-render.mjs
结果：语法检查 exit 0；UI 回归 17/17，关键断言：
- kpiReq 渲染为 3（>=3）
- ovBase = http://127.0.0.1:8901/v1
- ovCurl 含 free/auto
- 最近请求含 ui-auto / mock-gpt
- 恰好 7 个 data-page
- #guide 仅 page-guide 为 page on，page-overview 为 page
- 17 家平台卡片，data-save 共 34
- 商汤卡片含 platform.sensenova.cn + psteps
- 供应商页含 data-ptest="mock" / data-pdel="mock" / openai / 有 Key
- sideState = http://127.0.0.1:8901/v1 · 1 个平台就绪

截图（.tmp/v3/）：
- shot-overview.png 1440x2050 浅色总览
- shot-guide2.png 1440x1400 接入指引
- shot-wizard2.png 1440x950 三步向导（首屏平台选择；最终版已把商汤置顶并加推荐徽标）
- shot-quota3.png 1440x1400 7 日零填充趋势图
- shot-play2.png 1440x1250 调试台
- shot-dark.png 1440x1200 深色主题
- shot-w500b.png 500x1500 窄屏（修复横向溢出后）
说明：390px 无头截图受 Chromium 最小窗口宽度限制被裁切，不能作为真实手机布局证据；500px 已验证不横向溢出，640/960 断点仍需真机复核。

## 8. 已知限制与风险

1. [中] 390px 真机未验：Chromium headless 最小窗口约 500px，截图被裁切不等于布局溢出；500px 已通过。验证：真机/DevTools 设备模式打开概览、引导、调试台。
2. [中] 深色主题只覆盖控制台自身 token，未逐页截图；验证：?theme=dark 打开 guide/quota/logs 检查表格与代码块对比度。
3. [低] 向导真实保存依赖后端 /admin/api/providers 的测试结果；若平台探测慢，按钮 loading 可能持续数秒，无超时提示。验证：接一个慢平台观察。
4. [低] 客户端配置中的 API Key 在未开鉴权时写“未开启鉴权 · 任意值”，复制 JSON 会用该中文串；建议改为占位符 sk-local。当前文案对小白可读，但直接粘贴到部分客户端可能被校验拒绝。
5. [低] 自动打开向导仅判断 withKey=0；已有平台但全部失效时不会自动弹，需要点体检。
6. [待办] 未跑 axe/Lighthouse；无真正屏幕阅读器测试。

## 9. 与其他角色的交接

- 后端/路由：新增 /admin/api/explain、/diagnose、/onboarding、/clients 已存在，但本 UI 目前用 overview+providers 自算洞察；若后端愿意提供统一 diagnose JSON，可减少前端重复规则。
- PRD：免费池 lane 的“免费池未建”文案、向导推荐顺序（商汤/魔搭/智谱/硅基）需产品确认。
- 测试：建议把 390/768 视口与深色主题加入 ui-render.mjs（用 CDP 设备模拟），当前脚本只测 1440 概览/引导/供应商。
- 文档：截图可直接用于 README 的 Console 章节；路径在 .tmp/v3，若要长期引用应移动到 docs/assets。
