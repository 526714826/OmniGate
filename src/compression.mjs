// 上下文压缩：面向长会话的抽取式摘要 + 预算裁剪
import { estimateTokens } from './compat.mjs';

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p?.type === 'text' ? p.text : (p?.text ?? ''))).join('\n');
  return '';
}

function pickSentences(text, maxChars) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const parts = clean.split(/(?<=[。！？.!?])\s*/).filter(Boolean);
  const out = [];
  let used = 0;
  for (const s of parts) {
    if (used + s.length > maxChars) break;
    out.push(s); used += s.length;
  }
  if (!out.length) return clean.slice(0, maxChars) + '…';
  return out.join(' ') + (out.join(' ').length < clean.length ? ' …' : '');
}

export function defaultCompressionConfig() {
  return { enabled: false, triggerTokens: 24000, keepLastMessages: 8, keepSystem: true, summaryTokens: 400, strategy: 'extractive' };
}

export function getCompressionConfig(store) {
  return { ...defaultCompressionConfig(), ...(store.getSetting('compression', {}) ?? {}) };
}

export function setCompressionConfig(store, patch = {}) {
  const next = { ...getCompressionConfig(store), ...patch };
  next.triggerTokens = Math.max(1000, Number(next.triggerTokens) || 24000);
  next.keepLastMessages = Math.max(1, Number(next.keepLastMessages) || 8);
  next.summaryTokens = Math.max(80, Number(next.summaryTokens) || 400);
  if (!['extractive', 'truncate'].includes(next.strategy)) next.strategy = 'extractive';
  store.setSetting('compression', next);
  return next;
}

export function messagesTokens(messages) {
  return (messages ?? []).reduce((a, m) => a + estimateTokens(textOf(m.content)) + 4, 0);
}

/** 压缩消息数组：保留系统与最近 N 条，较早的历史折叠为一条摘要 */
export function compressMessages(messages, cfg = defaultCompressionConfig()) {
  const list = Array.isArray(messages) ? messages : [];
  const before = messagesTokens(list);
  if (!cfg.enabled || before <= cfg.triggerTokens || list.length <= cfg.keepLastMessages) {
    return { messages: list, stats: { before, after: before, saved: 0, compressed: false } };
  }
  let head = [];
  let rest = list;
  if (cfg.keepSystem !== false && list[0]?.role === 'system') { head = [list[0]]; rest = list.slice(1); }
  const keep = Math.max(1, cfg.keepLastMessages);
  const old = rest.slice(0, Math.max(0, rest.length - keep));
  const tail = rest.slice(-keep);
  const budgetChars = cfg.summaryTokens * 4 * 2;
  const lines = old.map((m) => {
    const who = m.role === 'assistant' ? '助手' : m.role === 'tool' ? '工具' : '用户';
    return who + ': ' + pickSentences(textOf(m.content), Math.max(120, Math.floor(budgetChars / Math.max(1, old.length))));
  });
  let summary = '【对话历史摘要】此前 ' + old.length + ' 条消息已压缩：\n' + lines.join('\n');
  if (cfg.strategy === 'truncate') summary = '【对话历史摘要】此前 ' + old.length + ' 条消息已省略。';
  const marker = { role: 'system', content: summary };
  const next = [...head, marker, ...tail];
  const after = messagesTokens(next);
  return { messages: next, stats: { before, after, saved: Math.max(0, before - after), compressed: true, dropped: old.length } };
}

export function compressionStats(ledger, sinceMs = 0) {
  const row = ledger.db.prepare("SELECT COUNT(*) n, COALESCE(SUM(input_tokens),0) inp FROM requests WHERE ts >= ?").get(sinceMs);
  return { requests: row.n, inputTokens: row.inp, configurable: true };
}
