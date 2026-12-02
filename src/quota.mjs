// 额度重置时间解析与免费池周期排序（纯函数，可单测）
// 借鉴 dsh-model 的免费池口径：额度用尽后"冷却到它重置"，而不是固定 30 秒重试。

export const PERIOD_RANK = { '5h': 0, day: 1, week: 2, month: 3, long: 4, trial: 5 };

export function periodRank(period) {
  return PERIOD_RANK[period] ?? 4;
}

const DATE = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/;
const EN_IN = /(?:reset[s]?\s+in|retry\s+in|in)\s+(\d+)\s*(second|sec|minute|min|hour|hr|day)s?/i;
const CN_IN = /(\d+)\s*(秒|分钟|小时|天)后/;
const UNIT_MS = { second: 1e3, sec: 1e3, minute: 6e4, min: 6e4, hour: 36e5, hr: 36e5, day: 864e5, 秒: 1e3, 分钟: 6e4, 小时: 36e5, 天: 864e5 };

/**
 * 从上游错误里推断"什么时候可以再试"。
 * 支持：retry-after 头/字段、ISO 或 "2026-11-24 20:25" 这类截止时间、
 * "reset in 30s"/"3 小时后"、以及按错误类别给保守默认值。
 * 返回毫秒时间戳；无法判断返回 0（不冷却）。
 */
export function parseResetAt(err, now = Date.now()) {
  if (!err) return 0;
  const ra = Number(err.retryAfter ?? err.headers?.['retry-after']);
  if (Number.isFinite(ra) && ra > 0) return now + ra * 1000;

  const msg = String(err.message ?? err.body ?? '');
  const d = DATE.exec(msg);
  if (d) {
    const t = new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5]).getTime();
    if (Number.isFinite(t) && t > now) return t;
  }
  const m = EN_IN.exec(msg) || CN_IN.exec(msg);
  if (m) {
    const n = Number(m[1]);
    const unit = UNIT_MS[m[2].toLowerCase()] ?? UNIT_MS[m[2]];
    if (Number.isFinite(n) && unit) return now + n * unit;
  }
  const status = Number(err.httpStatus ?? 0);
  if (status === 429 && /rpm|rate|limit|too many|频繁/i.test(msg)) return now + 60e3;
  if (status === 429) return now + 30 * 60e3;
  if (status === 402) return now + 6 * 36e5;
  if (status === 403 && /quota|credit|balance|额度|余额|forbidden|entitlement|token plan/i.test(msg)) return now + 6 * 36e5;
  return 0;
}

/** 是否为额度/限流类错误（用于给冷却加原因标签） */
export function quotaReason(status, message) {
  const msg = String(message ?? '');
  if (/魔粒|额度|quota|balance|余额|entitlement|token plan|credit/i.test(msg)) return 'quota';
  if (status === 429 || /rpm|rate limit|too many/i.test(msg)) return 'rate-limit';
  if (status === 402) return 'payment';
  return 'error';
}
