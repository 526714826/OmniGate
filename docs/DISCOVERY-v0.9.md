# OmniGate v0.9 全网免费节点发现 + 进程守护

> 适用版本：v0.9.0（2026-11-24）。配套：[FREE-NODES-v0.8.md](FREE-NODES-v0.8.md)、[API-v0.9.md](API-v0.9.md)。

## 1. 这版解决什么

两件事：

1. **8787 进程没了就 503**。之前只能人工重启；现在由 watchdog 守护，异常退出或不健康会自动拉起。
2. **免费节点只能靠内置清单**。现在可以扫描公开清单、搜索引擎结果与内置目录，自动探活并加入；匿名可直接用的节点启用，需要 Key 的端点先禁用收录，补 Key 后一键启用。

## 2. 进程守护

### 2.1 组件

| 文件 | 作用 |
| --- | --- |
| `scripts/watchdog.mjs` | 守护进程：拉起 `src/server.mjs`、定时 `GET /healthz`、退出/不健康时重启、单实例 pid |
| `scripts/start-watchdog.cjs` | detached 启动 watchdog，写 `logs/watchdog.pid` |
| `GET /healthz` / `GET /livez` | 返回 `{ok:true,version,uptime}`，供守护与外部探针使用 |

### 2.2 行为

- 健康检查间隔默认 10s（`WATCHDOG_CHECK_MS` 可调），单次超时 2.5s。
- 子进程退出后 1.5s 重启；连续失败按指数退避，上限 30s。
- 连续 3 次健康检查失败且已过 20s 启动宽限：SIGTERM，8s 未退再 SIGKILL，然后拉起。
- 单实例：`logs/watchdog.pid` 已存在且进程存活时拒绝再开一个。
- 子进程标准输出/错误写 `logs/server.log`，watchdog 自身写 `logs/watchdog.log`。
- SIGINT/SIGTERM 优雅关闭子进程并清理 pid。

### 2.3 启动

```powershell
cd <repo>
node scripts/start-watchdog.cjs
```

验证：

```powershell
curl.exe -s http://127.0.0.1:8787/healthz
Get-Content logs/watchdog.log -Tail 20 -Encoding UTF8
```

> PowerShell 读中文日志要加 `-Encoding UTF8`，否则显示乱码；文件本身是 UTF-8。

### 2.4 崩溃面收紧

- `uncaughtException`：写日志后 200ms 退出，让 watchdog 干净重启，避免半死状态继续接流量。
- `unhandledRejection`：写日志，不直接退出。
- `clientError`：回 400，不再让畸形请求拖垮连接。
- `keepAliveTimeout=65000`、`headersTimeout=70000`。

## 3. 全网发现

### 3.1 来源

| 类型 | 来源 |
| --- | --- |
| 内置目录 | `src/discovery.mjs` 的 `DISCOVERY_CATALOG`，43 条（FreeLLMAPI 注册表 + cool-ai-stuff 社区端点 + 常见免费档） |
| 公开清单 | `https://raw.githubusercontent.com/zukixa/cool-ai-stuff/main/README.md` 与 jsDelivr 镜像 |
| 搜索引擎 | Bing 4 条查询（`free LLM API v1/models no key`、`OpenAI compatible free API keyless endpoint`、`v1/chat/completions free no api key`、`baseUrl api key free OpenAI compatible proxy`） |
| 自定义 | 请求体 `sources: ["https://..."]`，可给任意纯文本清单 |

清单与搜索并行抓取；任一来源失败只记录在 `sources[].error`，不影响其他来源。

### 3.2 提取与规范化

- 从文本提取 URL，支持 Bing 的 `u=a1<base64url>` 跳转解码，先还原 `&amp;`。
- 去掉 `/models`、`/chat/completions`、`/completions` 后缀；空路径补 `/v1`。
- 只接受 `/v1`、`/api/v1`、`/openai`、`/freeapi`、`/zen/v1` 等 OpenAI 兼容形态。
- 排除已存在免费节点的 baseUrl，按 host+path 去重，最多保留 90 个候选，探测前再按 `maxProbe` 截断。

### 3.3 SSRF 防护

- 默认拒绝 localhost、内网、链路本地、云元数据、GitHub/Bing 等非上游主机。
- 域名解析后复核所有 A/AAAA，命中私网即拒绝；`allowPrivate=true` 才放行（仅测试/自建场景）。
- 候选探活固定 `redirect: 'manual'`，不跟随跳转；来源抓取与搜索才允许 follow。
- README 文本截断 1.8MB，避免超大响应拖内存。

### 3.4 探活判定

先 `GET {base}/models`，再 `POST {base}/chat/completions`（`ping`，`max_tokens:4`）。

| status | 含义 | 是否自动加入 |
| --- | --- | --- |
| `ok` | models 与匿名 chat 都通过 | 是，直接启用 |
| `needsKey` | models/chat 返回 401/403 | 是，但 `enabled=false`、`status=needsKey` |
| `rateLimited` | 429 | 否 |
| `down` | 网络错误/5xx | 否 |
| `modelOnly` | 有模型但 chat 不通 | 否 |
| `invalid` / `blocked` | 非 OpenAI 兼容 / SSRF 拒绝 | 否 |

> 匿名 keyless LLM 的现实仍然只有 Pollinations、LLM7、OVH AI Endpoints、Kilo Gateway 四家。发现引擎新增 0 个 keyless 节点是外部供给现实，不是抓取失败；它的价值在于**持续扫、持续验证、并把需 Key 端点整理成可补 Key 的候选**。

### 3.5 自动加入策略

- keyless 可用节点：`id=web-<host-path>-<hash>`，`weight` 按延迟 2–5，`meta.category=discovered`，直接 `markOk` 并并入路由。
- 需 Key 端点：同样生成独立 id，`keyless=false`、`enabled=false`、`status=needsKey`、`weight=2`，`meta.category=discovered-needs-key`，记录 `statusCode`、来源与发现时间。
- 两者都不会覆盖已有节点；同 baseUrl 只保留一个。
- 发现结果写入 setting `free_nodes_discovery_last`，控制台显示上次统计与逐条候选。
- 周期探活会跳过「`status=needsKey` 且没有 Key」的节点，避免每轮对 17 个端点白打 401；手动单点探测仍可用。

### 3.6 补 Key 流程

控制台节点表对 `keyless=false` 的节点显示「补 Key / 换 Key」：

1. `PUT /api/free-nodes/:id` `{apiKey, keyless:false}`（Key 只写不读）
2. `POST /api/free-nodes/:id/probe`
3. 探活 `status=ok` 后 `PUT /api/free-nodes/:id` `{enabled:true}`
4. 节点并入 `/v1/models` 与路由

## 4. API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/free-nodes` | 节点列表（已脱敏）、统计、周期状态、`discovery.lastRun`、预设目录 |
| GET | `/api/free-nodes/discovery` | 发现默认值、内置目录数量、上次结果 |
| POST | `/api/free-nodes/discover` | 执行发现；body 支持 `sources/query/maxProbe/concurrency/autoAdd/includeNeedsKey/allowPrivate/includeCatalog/search` |
| POST | `/api/free-nodes/refresh` | 全量探活并同步路由 |
| POST | `/api/free-nodes/:id/probe` | 单节点探活 |
| PUT | `/api/free-nodes/:id` | 改权重/地址/模型/`apiKey`/`enabled` |
| DELETE | `/api/free-nodes/:id` | 删除并移出路由 |

`POST /discover` 返回：

```json
{
  "at": 1795511337624,
  "durationMs": 9840,
  "counts": {
    "candidates": 75, "probed": 24, "ok": 0, "added": 17,
    "needsKey": 17, "needsKeyAdded": 17, "down": 7,
    "rateLimited": 0, "blocked": 0, "invalid": 0, "modelOnly": 0
  },
  "added": [{ "id": "web-api-voidai-app-v1-e788", "needsKey": true, "enabled": false }],
  "candidates": [{ "baseUrl": "https://api.voidai.app/v1", "status": "needsKey", "statusCode": 401 }],
  "sources": [{ "kind": "search", "ok": true, "candidates": 18 }]
}
```

### 4.1 Key 脱敏

所有免费节点读接口统一走 `publicFreeNode()`：删除 `apiKey`，只回 `hasKey`。此前部分路由直接回 `fn.list()` 会泄露 Key，v0.9 已修。

## 5. 控制台

设置页「免费节点」卡片新增：

- 全网发现区：搜索词、最多探测、**收录需 Key 端点**开关、运行状态、逐条候选（状态/HTTP 码/模型/延迟）。
- 节点表：需 Key 节点显示「补 Key / 换 Key」；权重下拉、启停、探测、删除保持原样。
- 发现统计显示「新增 N（需 Key 禁用收录 M）」。

## 6. 验证

| 项 | 结果 |
| --- | --- |
| `node test/suite.mjs` | **92/92** |
| `node scripts/smoke.mjs` | **16/16** |
| `node scripts/ui-render.mjs` | **26/26**（含 `stFreeDiscoverNeedsKey`） |
| `node scripts/ui-edit.mjs` | **8/8** |
| 真机发现 | 200 / **9884ms**；候选 75、探测 24、新增 17、来源 6/6 成功 |
| 真机守护 | kill 服务 PID 27616 后 7s 自动拉起 26724，watchdog PID 19724 不变 |
| 真机脱敏 | 26 个节点全部无 `apiKey` 字段；17 个需 Key 节点 `enabled=false`，未并入 `/v1/models` |
| 周期刷新 | 4365ms；`nodes=26`、`skipped=17`、`reason=needs-key`；只探测 5 个可用与 4 个 down |

## 7. 已知限制

- 需 Key 端点仅做「401/403 + 模型清单」识别，不校验 Key 是否有效；补 Key 后必须探活通过才启用。
- 部分站点对数据中心 IP、地区或 TLS 有额外限制，会显示 `down`；这是上游可达性问题。
- Bing 结果质量随查询词波动；建议保留多个查询，或用 `sources` 指定已知清单。
- 发现会真实访问外部站点；默认禁止私网，若需要扫自建端点显式传 `allowPrivate:true`。
