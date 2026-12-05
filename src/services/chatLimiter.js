/**
 * src/services/chatLimiter.js
 * ─────────────────────────────────────────────────────────────────────────
 * In-memory abuse protection for the PUBLIC /chat endpoint.
 *
 * Why it exists: /chat is open to the internet (CORS *) and every message can
 * cost several LLM calls. Without limits, one script can exhaust the Gemini
 * quota and take the chatbot down for every real visitor.
 *
 * Layers (checked in this order):
 *   1. global per minute   hard ceiling on total traffic
 *   2. per IP per minute   best-effort fairness (X-Forwarded-For can be spoofed,
 *                          so this is NOT the backstop)
 *   3. per session / hour  stops one conversation from running away
 *   4. daily LLM budget    the real backstop. Only messages that actually spend
 *                          an LLM call count (greetings, resume/contact replies
 *                          and blocked comparisons are free).
 *
 * State is per process. That is correct for a single instance (Render free tier);
 * run multiple instances and each gets its own budget.
 */

const MINUTE = 60_000;
const HOUR   = 3_600_000;
const MAX_TRACKED = 10_000; // bound memory under a flood of distinct IPs/sessions

/** Drop timestamps older than the window (arrays are chronological). */
function prune(arr, windowMs, t) {
  let i = 0;
  while (i < arr.length && t - arr[i] >= windowMs) i++;
  if (i > 0) arr.splice(0, i);
  return arr;
}

const secondsUntilExpiry = (arr, windowMs, t) =>
  Math.max(1, Math.ceil((arr[0] + windowMs - t) / 1000));

const secondsUntilUtcMidnight = (t) => {
  const d = new Date(t);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - t) / 1000));
};

/**
 * @param {object} [opts]
 * @param {number} [opts.ipPerMinute=20]
 * @param {number} [opts.sessionPerHour=30]
 * @param {number} [opts.globalPerMinute=60]
 * @param {number} [opts.dailyLlmMax=800]
 * @param {() => number} [opts.now]  injectable clock (tests)
 */
export function createChatLimiter({
  ipPerMinute     = 20,
  sessionPerHour  = 30,
  globalPerMinute = 60,
  dailyLlmMax     = 800,
  now             = Date.now,
} = {}) {
  const ips      = new Map();
  const sessions = new Map();
  const global   = [];
  let day = { key: '', llmCalls: 0 };

  const rollDay = (t) => {
    const key = new Date(t).toISOString().slice(0, 10);
    if (day.key !== key) day = { key, llmCalls: 0 };
  };

  const deny = (reason, retryAfter) => ({ allowed: false, reason, retryAfter });

  function touch(map, key, windowMs, t) {
    const arr = prune(map.get(key) ?? [], windowMs, t);
    if (!map.has(key) && map.size >= MAX_TRACKED) {
      map.delete(map.keys().next().value); // evict the oldest entry
    }
    return arr;
  }

  /**
   * Checks and records one incoming request.
   * @param {{ ip?: string, sessionId?: string|null }} req
   * @returns {{ allowed: true } | { allowed: false, reason: 'global'|'ip'|'session', retryAfter: number }}
   */
  function check({ ip, sessionId } = {}) {
    const t = now();

    prune(global, MINUTE, t);
    if (global.length >= globalPerMinute) return deny('global', secondsUntilExpiry(global, MINUTE, t));

    let ipHits = null;
    if (ip) {
      ipHits = touch(ips, ip, MINUTE, t);
      if (ipHits.length >= ipPerMinute) return deny('ip', secondsUntilExpiry(ipHits, MINUTE, t));
    }

    let sessionHits = null;
    if (sessionId) {
      sessionHits = touch(sessions, sessionId, HOUR, t);
      if (sessionHits.length >= sessionPerHour) {
        return deny('session', secondsUntilExpiry(sessionHits, HOUR, t));
      }
    }

    // Allowed: record it.
    global.push(t);
    if (ipHits)      { ipHits.push(t);      ips.set(ip, ipHits); }
    if (sessionHits) { sessionHits.push(t); sessions.set(sessionId, sessionHits); }
    return { allowed: true };
  }

  /** @returns {{ exhausted: boolean, retryAfter: number }} */
  function dailyStatus() {
    const t = now();
    rollDay(t);
    const exhausted = day.llmCalls >= dailyLlmMax;
    return { exhausted, retryAfter: exhausted ? secondsUntilUtcMidnight(t) : 0 };
  }

  /** Call once per chat message that actually used the LLM. */
  function recordLlmUse() {
    rollDay(now());
    day.llmCalls += 1;
  }

  /** Removes expired entries. Call periodically (unref'd timer). */
  function sweep() {
    const t = now();
    for (const [k, arr] of ips)      { prune(arr, MINUTE, t); if (arr.length === 0) ips.delete(k); }
    for (const [k, arr] of sessions) { prune(arr, HOUR,   t); if (arr.length === 0) sessions.delete(k); }
    prune(global, MINUTE, t);
  }

  const stats = () => ({
    trackedIps: ips.size, trackedSessions: sessions.size,
    globalLastMinute: global.length, llmCallsToday: day.llmCalls,
  });

  return { check, dailyStatus, recordLlmUse, sweep, stats };
}
