# OmniGate v0.9.0 管理 API 契约

本文件由 scripts/gen-api-docs.mjs 从 src/adminapi.mjs 的路由表自动生成，请勿手改。

- 挂载点：/api/*、/admin/api/v2/*；旧 /admin/api/* 未命中 v0.3 处理器时回落到同一契约。
- 认证：loopback 直连可用；配置 admin.token 后需 x-admin-token。
- 路由总数：104

| 分组 | 端点 | 方法 | 参数 |
|---|---|---|---|
| analytics | /analytics/by-client | GET | — |
| analytics | /analytics/by-key | GET | — |
| analytics | /analytics/by-model | GET | — |
| analytics | /analytics/by-platform | GET | — |
| analytics | /analytics/error-distribution | GET | — |
| analytics | /analytics/errors | GET | — |
| analytics | /analytics/requests | GET | — |
| analytics | /analytics/requests/:id | GET | id |
| analytics | /analytics/summary | GET | — |
| analytics | /analytics/timeline | GET | — |
| backups | /backups | GET | — |
| backups | /backups | POST | — |
| backups | /backups/:id | DELETE | id |
| backups | /backups/:id/download | GET | id |
| backups | /backups/:id/restore | POST | id |
| backups | /backups/schedule | GET | — |
| backups | /backups/schedule | PUT | — |
| backups | /backups/tables | GET | — |
| cache | /cache | DELETE | — |
| cache | /cache/config | PUT | — |
| cache | /cache/stats | GET | — |
| client-profiles | /client-profiles | GET | — |
| client-profiles | /client-profiles | POST | — |
| client-profiles | /client-profiles/:id | DELETE | id |
| client-profiles | /client-profiles/:id | PATCH | id |
| client-profiles | /client-profiles/:id/rotate | POST | id |
| compression | /compression/config | PUT | — |
| compression | /compression/preview | POST | — |
| compression | /compression/stats | GET | — |
| conversations | /conversations | GET | — |
| conversations | /conversations | POST | — |
| conversations | /conversations/:id | DELETE | id |
| conversations | /conversations/:id | GET | id |
| conversations | /conversations/:id | PUT | id |
| decisions | /decisions/models | GET | — |
| decisions | /decisions/try | POST | — |
| fallback | /fallback | GET | — |
| fallback | /fallback | PUT | — |
| free-nodes | /free-nodes | GET | — |
| free-nodes | /free-nodes | POST | — |
| free-nodes | /free-nodes/:id | DELETE | id |
| free-nodes | /free-nodes/:id | PUT | id |
| free-nodes | /free-nodes/:id/probe | POST | id |
| free-nodes | /free-nodes/discover | POST | — |
| free-nodes | /free-nodes/discovery | GET | — |
| free-nodes | /free-nodes/presets | GET | — |
| free-nodes | /free-nodes/refresh | POST | — |
| free-nodes | /free-nodes/settings | GET | — |
| free-nodes | /free-nodes/settings | PUT | — |
| guardrails | /guardrails | GET | — |
| guardrails | /guardrails | PUT | — |
| health | /health | GET | — |
| health | /health/check-all | POST | — |
| health | /health/probe-models | POST | — |
| health | /healthz | GET | — |
| health | /livez | GET | — |
| keys | /keys | GET | — |
| keys | /keys | POST | — |
| keys | /keys/:id | DELETE | id |
| keys | /keys/:id | PATCH | id |
| keys | /keys/:id | PUT | id |
| keys | /keys/:id/checkin | POST | id |
| keys | /keys/:id/cooldowns | GET | id |
| keys | /keys/:id/reveal | GET | id |
| keys | /keys/export | GET | — |
| keys | /keys/import | POST | — |
| keys | /keys/providers | GET | — |
| leaderboard | /leaderboard | DELETE | — |
| leaderboard | /leaderboard | GET | — |
| leaderboard | /leaderboard/refresh | POST | — |
| logs | /logs | GET | — |
| logs | /logs/:id/trace | GET | id |
| logs | /logs/clear | POST | — |
| model-groups | /model-groups | GET | — |
| model-groups | /model-groups | PUT | — |
| model-preferences | /model-preferences | GET | — |
| model-preferences | /model-preferences | PUT | — |
| models | /models | GET | — |
| models | /models | POST | — |
| models | /models/:id | DELETE | id |
| models | /models/:id | PATCH | id |
| overview | /overview | GET | — |
| penalty-inspector | /penalty-inspector | DELETE | — |
| penalty-inspector | /penalty-inspector | GET | — |
| profiles | /profiles | GET | — |
| profiles | /profiles | POST | — |
| profiles | /profiles/:id | DELETE | id |
| profiles | /profiles/:id | PUT | id |
| profiles | /profiles/active | GET | — |
| profiles | /profiles/active | POST | — |
| providers | /providers | GET | — |
| providers | /providers/:id | PUT | id |
| providers | /providers/:id/limits | PUT | id |
| quota-forecast | /quota-forecast | GET | — |
| rate-limit-usage | /rate-limit-usage | GET | — |
| routing | /routing | GET | — |
| routing | /routing | PUT | — |
| settings | /settings | GET | — |
| settings | /settings/:key | GET | key |
| settings | /settings/:key | PUT | key |
| stats | /stats | GET | — |
| token-usage | /token-usage | GET | — |
| url-tokens | /url-tokens | GET | — |
| url-tokens | /url-tokens | POST | — |
| url-tokens | /url-tokens/:id | DELETE | id |
| usage | /usage | GET | — |

> 路由变更后运行 npm run docs:api 重新生成本文件。
