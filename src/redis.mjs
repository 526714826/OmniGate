// 零依赖 Redis 客户端（RESP2）：只需 GET / SETEX / DEL / INCR / PING，够缓存共享与计数器用
// 关键：RESP 的 bulk 长度是字节数，解析必须在 Buffer 上做，否则中文/emoji 会被截坏
import net from 'node:net';

const CRLF = Buffer.from('\r\n');

export class RedisClient {
  constructor({ host = '127.0.0.1', port = 6379, timeoutMs = 2000, reconnectMs = 1000 } = {}) {
    this.host = host;
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.reconnectMs = reconnectMs;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.connected = false;
    this.lastError = null;
    this.connecting = this._connect();
  }

  _connect() {
    return new Promise((resolve) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      this.sock = sock;
      sock.setNoDelay(true);
      sock.setTimeout(this.timeoutMs, () => { this.lastError = 'timeout'; try { sock.destroy(); } catch {} });
      sock.once('connect', () => { this.connected = true; this.lastError = null; resolve(true); });
      sock.on('data', (d) => this._onData(d));
      sock.on('error', (e) => { this.lastError = String(e.message || e); });
      sock.on('close', () => {
        this.connected = false;
        const q = this.queue; this.queue = []; this.buf = Buffer.alloc(0);
        for (const item of q) item.reject(new Error('redis closed'));
        resolve(false);
      });
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const parsed = this._parse(this.buf, 0);
      if (!parsed) break;
      this.buf = this.buf.subarray(parsed.next);
      const waiter = this.queue.shift();
      if (!waiter) continue;
      if (parsed.error) waiter.reject(new Error(parsed.error));
      else waiter.resolve(parsed.value);
    }
  }

  _parse(s, i) {
    if (i >= s.length) return null;
    const nl = s.indexOf(CRLF, i);
    if (nl < 0) return null;
    const kind = s[i];
    const body = s.slice(i + 1, nl).toString('utf8');
    const after = nl + 2;
    if (kind === 0x2b || kind === 0x2d) return { value: body, error: kind === 0x2d ? body : null, next: after };
    if (kind === 0x3a) return { value: Number(body), next: after };
    if (kind === 0x24) {
      const len = Number(body);
      if (len < 0) return { value: null, next: after };
      if (s.length < after + len + 2) return null;
      return { value: s.slice(after, after + len).toString('utf8'), next: after + len + 2 };
    }
    if (kind === 0x2a) {
      const n = Number(body);
      if (n < 0) return { value: null, next: after };
      const out = [];
      let p = after;
      for (let k = 0; k < n; k++) {
        const sub = this._parse(s, p);
        if (!sub) return null;
        if (sub.error) return sub;
        out.push(sub.value);
        p = sub.next;
      }
      return { value: out, next: p };
    }
    return null;
  }

  static encode(args) {
    let out = '*' + args.length + '\r\n';
    for (const a of args) {
      const s = String(a);
      out += '$' + Buffer.byteLength(s) + '\r\n' + s + '\r\n';
    }
    return out;
  }

  async command(...args) {
    await this.connecting;
    if (!this.connected) throw new Error('redis not connected: ' + (this.lastError || 'unknown'));
    return new Promise((resolve, reject) => {
      const item = { resolve: null, reject };
      const timer = setTimeout(() => {
        const idx = this.queue.indexOf(item);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new Error('redis command timeout'));
      }, this.timeoutMs);
      timer.unref();
      item.resolve = (v) => { clearTimeout(timer); resolve(v); };
      this.queue.push(item);
      this.sock.write(RedisClient.encode(args));
    });
  }

  async ping() { return this.command('PING'); }
  async close() { try { this.sock.destroy(); } catch {} this.connected = false; }
}
