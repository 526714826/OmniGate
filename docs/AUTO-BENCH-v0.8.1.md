# OmniGate v0.8.1 · auto/bench 修复记录

> 版本：v0.8.1（2026-11-24）。问题来源：用户已在真实客户端对接 `auto/bench`，请求能通，但没有按评测榜选最强，且上游额度耗尽时直接 502。

## 1. 结论

`auto/bench` 现在按「评测分高、当前没冷却、平台分散、可深回退」四个条件选路：启动时自动抓榜，候选覆盖每个平台的**全部对话模型**，同一家平台最多先占 2 个坑，单次请求至少准备 16 个回退候选。

真机结果：冠军平台 modelscope / sensenova 额度耗尽时，请求仍返回 200，落到当前可用的最高分节点（0.8.1 实测为 `ovh-ai / gpt-oss-120b`，0.8.0 实测为 `ovh-ai / Qwen3.8-27B`）；流式同样正常返回并以 `[DONE]` 结束。具体落到哪一家会随冷却与上游额度动态变化，这是预期行为。

## 2. 根因（三层）

| 层 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 启动后榜单为空，`auto/bench` 退化成普通 priority | `server.mjs` 只实例化 `Leaderboard` 并注入 policy，全文件没有启动抓取调用；只有手动 `POST /api/leaderboard/refresh` 才有数据 | 启动 0.5s 后自动抓一次；每小时检查 TTL（默认 24h）后补抓 |
| 2 | 评测榜里分数最高的模型永远选不到 | `policy.mjs:allCandidates()` 每个平台只取 `models[0]`（或偏好模型） | `benchmark` / `largest` / `preferred` 遍历平台全部模型，过滤 embed/rerank/tts/whisper/image/video 等非对话模型，去重并限制单平台 200 个 |
| 3 | 榜首平台额度耗尽时，连续 6 次都打在同一家，最终 502 | benchmark 排序未考虑冷却；回退次数沿用普通档（约 6 次）；一家 20 个模型会吃光回退链 | 候选带 `cooldownUntil`，冷却中排最后；同一平台先占 2 个坑，其余进 overflow 尾部；benchmark 至少 16 次回退（不超过候选池） |

## 3. 选路规则

```text
候选 = 所有平台的全部对话模型（未配置 auto_models 时）
排序 = 未冷却优先 → 评测分降序 → 偏好序 → 基础分
平台分散 = 每家先占 2 个名额，其余追加到队尾
回退 = 逐个尝试；401/402/403/429/quota 进冷却，其他错误继续
```

- 评测分缺失的候选按 `-Infinity` 处理，永远排在有分候选之后，不再把 null 当 0 参与比较。
- 无任何候选有评测分时，`meta.benchmark.fallback=true`，行为退回普通 priority，不会 502。
- 冷却信息来自 `router.cooldownUntil(providerId, model)`；自动档不经过 `router.plan()` 的过滤，所以必须在候选上显式携带。

## 4. 榜单自动刷新

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `settings.leaderboard.autoRefresh` / store `leaderboard_auto_refresh` | `true` | 关闭后只能手动抓取 |
| `settings.leaderboard.ttlHours` / store `leaderboard_ttl_hours` | `24` | 1–720 小时；过期才补抓，不会每小时都打上游 |
| `settings.leaderboard.timeoutMs` / store `leaderboard_timeout_ms` | `20000` | 5–60 秒 |

调度行为：

- 启动后 500ms 检查一次：榜单为空或超过 TTL 才抓取（不阻塞监听）；之后每小时检查是否过期。
- 同一时刻只允许一个抓取在跑；重复触发直接复用当前 promise。
- 抓取失败只记录 `status.lastError`，不影响网关启动，也不停掉其它定时器；下一小时会重试。
- 手动 `POST /api/leaderboard/refresh` 永远可用，支持 `items` 导入和 `url` 覆盖。

`GET /api/leaderboard` 新增 `status`：

```json
{"status":{"enabled":true,"ttlHours":24,"lastAttempt":1795495152196,"lastError":null,"refreshing":false,"nextCheck":1795498752197}}
```

## 5. 管理 API 与 UI

- `GET /api/leaderboard`：summary + rows + matched + `status`。
- `POST /api/leaderboard/refresh`：走统一 `refreshLeaderboard()`，返回 `status`；`items` 手动导入仍可用。
- 控制台排行榜卡片：显示缓存条数、自动刷新周期、刷新失败原因；空表提示「启动后会自动抓取；也可以点『抓取』立即拉取」。
- 免费节点/评测定时器都用 `unref()`，不阻止进程退出。

## 6. 验证

| 项目 | 结果 | 命令/证据 |
| --- | --- | --- |
| 单元/契约 | **91/91** | `node test/suite.mjs`；routing 用例含 3 个高分的故障平台 + 1 个可用平台，断言 auto/bench 仍落到 `mock-best` |
| 冒烟 | **16/16** | `node scripts/smoke.mjs` |
| 控制台渲染 | **26/26** | `node scripts/ui-render.mjs` |
| 控制台编辑 | **8/8** | `node scripts/ui-edit.mjs` |
| 启动自动抓榜 | 106 条 / 1739ms | `status.lastResult.reason=startup`、`source=openrouter/artificial-analysis` |
| 真机非流式 | 200 / 5388ms / 57 个候选 | `x-omnigate-provider=ovh-ai`、`x-omnigate-upstream-model=gpt-oss-120b`、`x-omnigate-strategy=benchmark`，内容与请求一致 |
| 真机流式 | 200 / 3882ms / 3 chunks / `[DONE]` | `provider=sensenova`、`x-omnigate-upstream-model=sensenova-6.8-flash-lite`、`strategy=benchmark`，内容 `PONG` |

测试夹具 `mockbad` 的三个模型分别排 99/98/97，故意返回 500；`mock-best` 排 95 且可用。旧实现在第 3 个候选就放弃并返回 502，新实现能越过故障平台落到 `mock-best`。

## 7. 已知限制

- `auto/bench` 保证「最强**当前可用**」，不保证一定用榜首。2026-11-24 实测 modelscope 返回 403「魔粒限制使用至 2026-11-24 20:25」、sensenova 返回 429「token plan entitlement exhausted」；这是上游账号额度，不是网关选路 bug。
- 评测榜来源仍是 OpenRouter 的 Artificial Analysis 指标；上游改名/下架时按名称归一化匹配，匹配不到就当无分，不会阻塞请求。
- 自动刷新默认开启；离线环境可在设置里关闭，或把 TTL 调大，避免每小时一次失败日志。

## 8. 相关文件

- `src/policy.mjs`：候选展开、benchmark 排序、平台分散、深回退。
- `src/server.mjs`：`refreshLeaderboard` / `ensureLeaderboardFresh` / `scheduleLeaderboard` 与状态。
- `src/adminapi.mjs`：榜单路由的 `status` 与控制入口。
- `ui/index.html`：排行榜状态文案。
- `test/suite.mjs`：routing 用例与故障平台夹具。

完整管理路由见 [API-v0.8.md](API-v0.8.md)。

## 9. v0.8.2 补充：长上下文与视觉（2026-11-24）

v0.8.1 上线后，用户在真实客户端仍拿到：

```text
404: {"message":"no candidate available for model: auto/bench","code":"NO_CANDIDATE"}
```

这不是榜单或候选展开的问题，而是**能力过滤把候选池清空**：

| 层 | 现象 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | 长 prompt 直接 404 | `src/translate.mjs` 曾把 `chars > 20000` 变成 `caps.add('long')`；没有任何 provider 的 `capabilities` 含 `long`，`policy.allCandidates()` 逐项硬过滤后为空 | 删除 `long` 能力；改为 `approxTokens` + `longPrompt` 元数据，长上下文交给模型上下文上限与回退处理；`allCandidates` 防御性忽略 `long` |
| 2 | 全部平台熔断时也 404 | `allCandidates` 对 `router.isOpen(pid)` 的 provider 直接 `continue`，与 `router.plan()` 的 forced 软失败不一致 | 候选携带 `circuitOpen`，先返回未熔断的；一个都没有时返回带 `circuitOpen` 的候选，交给请求期重试/冷却 |
| 3 | 图片请求无候选 | 所有 provider 的 `capabilities` 都是 `['text']`，`vision` 永远匹配不到 | 内置 `ovh-vision` 免费节点（同 OVH 端点，只放 3 个视觉模型）；free node 支持 `meta.capabilities=['text','vision']`，`toProviderConfig()` 展开到 provider |
| 4 | 错误不可诊断 | policy 抛 `NO_CANDIDATE`，server 统一回 404 | server 改为 `422 NO_CANDIDATE` 并回传 `detail{caps,approxTokens,longPrompt,strategy,profile}`；真正未知模型仍 404 |

验证（8787，PID 33028，v0.8.2）：

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| 简单 prompt | 200 / 6414ms | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、cand=56 |
| 25k 长 prompt | 200 / 2207ms | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、cand=56（另一次同构建实测 6135ms 落到 `ovh-ai/gpt-oss-120b`，prompt_tokens=25067） |
| 80k 长 prompt | 200 / 8278ms | `provider=sensenova`、`upstream=sensenova-6.8-flash-lite`、prompt_tokens=40127 |
| 图片请求 | 200 / 925ms | `provider=ovh-vision`、`upstream=Qwen2.5-VL-72B-Instruct`、cand=3，内容 `Gray` |

回归：`node test/suite.mjs` **91/91**（routing 用例新增 21k 长上下文与图片视觉路由断言）；smoke 16/16、ui-render 26/26、ui-edit 8/8。

> 注意：OVH 匿名视觉档连续请求会 429；这是上游限速，不是路由 bug。图片请求若没有视觉节点，现在会明确返回 422 + `detail.caps=['text','vision']`，不再伪装成 404。