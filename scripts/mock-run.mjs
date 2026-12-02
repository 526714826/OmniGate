// 独立启动 mock 上游进程（供 smoke 使用）
import { createMockServer, MOCK_PORT } from '../test/mock-upstream.mjs';
const s = createMockServer();
const p = Number(process.env.MOCK_PORT ?? MOCK_PORT);
s.listen(p, '127.0.0.1', () => console.log('[mock] listening on ' + p));
