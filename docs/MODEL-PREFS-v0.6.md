# 模型偏好与评测排行（v0.6）

> 目标：让网关按「我想要的模型」和「公开评测最强的模型」选路，而不是只按平台优先级。

## 1. 能力

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 模型偏好 | 控制台「路由与降级 → 模型偏好」 / `GET|PUT /api/model-preferences` | 有序关键字列表，越靠前越优先；可匹配平台 ID 或上游模型名 |
| 评测排行 | 控制台「模型排行榜」 / `GET /api/leaderboard` | 来自 OpenRouter 的 Artificial Analysis 指标，缓存进本地库 |
| 抓取排行 | `POST /api/leaderboard/refresh` | 在线抓取，或传 `items` 手动导入（离线/内网可用） |
| 偏好档位 | `model=auto` / `auto/prefer` | 先按偏好顺序，未命中再按评测分 |
| 评测档位 | `model=auto/bench` | 按评测综合分从高到低 |
| 体量档位 | `model=auto/large` | 按上下文窗口从大到小，同窗口再比评测分 |

## 2. 偏好语义

1. 存储键：`model_preferences`，形如 `[{pattern:'deepseek',note:'优先 DeepSeek'}]`，最多 50 条。
2. 匹配：平台 ID 与上游模型名先归一化（小写、去掉非字母数字），再做包含匹配。
3. 排序：命中第 1 条记 1，第 2 条记 2，未命中记最大值；并列时按评测分降序，再按平台分数。
4. 偏好只影响 `preferred`（auto、auto/prefer）与作为 `benchmark` 的次级排序键，不改写其他策略。

示例：想优先 DeepSeek Flash4.1，把 `deepseek` 或 `DeepSeek-V4.1-Flash` 放到第一行即可；网关会在所有可用平台中找匹配模型。

## 3. 评测分来源

- 上游：`https://openrouter.ai/api/v1/models`。
- 只取带 `benchmarks.artificial_analysis` 的模型；无分数的条目不进入排行。
- 综合分 = 智能 0.6 + 编程 0.25 + 智能体 0.15（缺失项按可用项归一）。
- 字段：`id/name/hf/score/intelligence/coding/agentic/context/created/source/updated_at`，落在 `model_scores` 表。
- 本地模型匹配：去掉供应商前缀、日期后缀与 `-latest` 后先精确匹配，再做最长包含匹配；因此 `DeepSeek-V4.1-Flash-1017` 能对上 `deepseek/deepseek-v4.1-flash-1017`。

## 4. 自动档位（10 个）

| 模型 | 策略 | 选路逻辑 |
| --- | --- | --- |
| `auto` | preferred | 我的偏好 → 评测分 → 平台分 |
| `auto/prefer` | preferred | 同 auto |
| `auto/bench` | benchmark | 评测分 → 偏好 → 平台分 |
| `auto/large` | largest | 上下文窗口 → 评测分 → 偏好 |
| `auto/fast` | latency | 最近实测延迟最低 |
| `auto/cheap` | cost | 单价最低 |
| `auto/coding` | quality | 可靠度优先 |
| `auto/offline` | headroom | 剩余额度最多 |
| `auto/smart` | smart | 90% 最优 + 10% 探索 |
| `auto/lkgp` | lkgp | 回到上次成功的平台 |
| `auto/free` | free | 只在免费/零计费平台 |

> 具体模型也可用请求头 `x-omnigate-strategy: benchmark` 按次覆盖策略。

## 5. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/model-preferences` | 返回 preferences 与每个关键字命中的本地模型 |
| PUT | `/api/model-preferences` | `{preferences:[{pattern,note}]}` 或字符串数组 |
| GET | `/api/leaderboard?limit=50` | 返回 meta、rows（含 rank）与 matched（本地模型匹配） |
| POST | `/api/leaderboard/refresh` | 在线抓取；`{items:[{id,score,...}]}` 走手动导入 |
| DELETE | `/api/leaderboard` | 清空缓存 |
| GET | `/api/routing` | 额外返回 preferences 与 leaderboard 摘要 |

## 6. 控制台

- 路由页「模型偏好」卡片：添加关键字、上移/下移、删除、保存；表格显示命中的本地模型。
- 路由页「模型排行榜」卡片：显示前 50 名（排名/综合/智能/编程），「抓取」按钮在线更新；下方「本地模型匹配」显示本地模型对应的评测分。
- 旧深链保持不变：`#routing`。

## 7. 验证

~~~
node test/suite.mjs        # 89/89（含偏好排序、手动导入排行、auto/prefer 与 auto/bench）
node scripts/ui-render.mjs # 26/26（路由页含偏好与排行数据）
npm run verify             # 全套串联
~~~

## 8. 限制

- 评测分依赖 OpenRouter 可访问；离线时保留上次缓存，可手动导入 JSON。
- 榜单只覆盖有 Artificial Analysis 指标的模型；本地小众模型显示「暂无匹配」。
- 偏好是包含匹配，关键字过短（如 `gpt`）会命中多族模型；建议至少 4 个字符。