// 由管理面路由表生成 v0.5 API 契约文档（零依赖，CI 友好）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdminApi } from '../src/adminapi.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const stub = {
  store: {}, vault: {}, policy: {}, ledger: {}, cache: {}, router: {}, settings: {},
  providers: {}, aliases: {}, catalog: [], dataDir: ROOT,
  sendJson: () => {}, readBody: async () => '', version: VERSION,
};
const handler = createAdminApi(stub);
const routes = (handler.routes || []).slice().sort((a, b) => (a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : a.method < b.method ? -1 : 1));

const groups = new Map();
for (const r of routes) {
  const seg = r.pattern.split('/')[1] || 'root';
  if (!groups.has(seg)) groups.set(seg, []);
  groups.get(seg).push(r);
}

const out = [];
out.push('# OmniGate v' + VERSION + ' 管理 API 契约');
out.push('');
out.push('本文件由 scripts/gen-api-docs.mjs 从 src/adminapi.mjs 的路由表自动生成，请勿手改。');
out.push('');
out.push('- 挂载点：/api/*、/admin/api/v2/*；旧 /admin/api/* 未命中 v0.3 处理器时回落到同一契约。');
out.push('- 认证：loopback 直连可用；配置 admin.token 后需 x-admin-token。');
out.push('- 路由总数：' + routes.length);
out.push('');
out.push('| 分组 | 端点 | 方法 | 参数 |');
out.push('|---|---|---|---|');
for (const key of [...groups.keys()].sort()) {
  for (const r of groups.get(key)) {
    out.push('| ' + key + ' | ' + r.pattern + ' | ' + r.method + ' | ' + (r.params.length ? r.params.join(', ') : '—') + ' |');
  }
}
out.push('');
out.push('> 路由变更后运行 npm run docs:api 重新生成本文件。');
const target = path.join(ROOT, 'docs', 'API-v' + VERSION.split('.').slice(0, 2).join('.') + '.md');
fs.writeFileSync(target, out.join('\n') + '\n');
console.log(path.relative(ROOT, target).replace(/\\/g, '/') + ' 已生成：' + routes.length + ' 条路由，' + groups.size + ' 个分组');
