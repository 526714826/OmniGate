// 最小 RESP2 Redis 假服务器：只实现测试用到的 GET/SET/SETEX/DEL/INCR/PING
// 注意：RESP 的 bulk 长度是【字节】数，必须按 Buffer 切片，否则中文值会被截坏
import net from 'node:net';

const CRLF = Buffer.from('\r\n');

function encodeBulk(s) { if (s == null) return '$-1\r\n'; return '$' + Buffer.byteLength(s) + '\r\n' + s + '\r\n'; }
function encodeInt(n) { return ':' + n + '\r\n'; }

function parse(buf, i) {
  if (i >= buf.length) return null;
  if (buf[i] !== 0x2a) return null; // '*'
  const nl = buf.indexOf(CRLF, i);
  if (nl < 0) return null;
  const n = Number(buf.slice(i + 1, nl).toString('utf8'));
  let p = nl + 2;
  const out = [];
  for (let k = 0; k < n; k++) {
    if (p >= buf.length) return null;
    if (buf[p] !== 0x24) return null; // '$'
    const nl2 = buf.indexOf(CRLF, p);
    if (nl2 < 0) return null;
    const len = Number(buf.slice(p + 1, nl2).toString('utf8'));
    const start = nl2 + 2;
    if (buf.length < start + len + 2) return null;
    out.push(buf.slice(start, start + len).toString('utf8'));
    p = start + len + 2;
  }
  return { value: out, next: p };
}

export function createMockRedis() {
  const store = new Map();
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const p = parse(buf, 0);
        if (!p) break;
        buf = buf.subarray(p.next);
        const [cmd, ...args] = p.value;
        const c = String(cmd).toUpperCase();
        if (c === 'PING') { sock.write('+PONG\r\n'); continue; }
        if (c === 'SET') { store.set(args[0], { v: args[1], exp: 0 }); sock.write('+OK\r\n'); continue; }
        if (c === 'SETEX') { store.set(args[0], { v: args[2], exp: Date.now() + Number(args[1]) * 1000 }); sock.write('+OK\r\n'); continue; }
        if (c === 'GET') {
          const e = store.get(args[0]);
          if (!e || (e.exp && e.exp < Date.now())) sock.write('$-1\r\n');
          else sock.write(encodeBulk(e.v));
          continue;
        }
        if (c === 'DEL') { sock.write(encodeInt(store.delete(args[0]) ? 1 : 0)); continue; }
        if (c === 'INCR') {
          const e = store.get(args[0]);
          const n = (e ? Number(e.v) : 0) + 1;
          store.set(args[0], { v: String(n), exp: 0 });
          sock.write(encodeInt(n));
          continue;
        }
        sock.write('-ERR unknown command\r\n');
      }
    });
    sock.on('error', () => {});
  });
  server.get = (k) => store.get(k)?.v ?? null;
  return server;
}
