// SSE 工具：解析上游流、生成下游流
export function createSSEParser() {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      const out = [];
      for (;;) {
        const idx = buf.search(/\r?\n\r?\n/);
        if (idx === -1) break;
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + (buf[idx] === '\r' ? 4 : 2));
        const data = raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n')
          .trim();
        if (data) out.push(data);
      }
      return out;
    },
    end() {
      const rest = buf.trim();
      buf = '';
      if (!rest) return [];
      const data = rest
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n')
        .trim();
      return data ? [data] : [];
    },
  };
}

export function sseData(payload) {
  const s = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return `data: ${s}\n\n`;
}

export function sseEvent(name, payload) {
  return `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`;
}
