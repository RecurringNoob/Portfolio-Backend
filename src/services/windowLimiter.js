/**
 * src/services/windowLimiter.js
 * ─────────────────────────────────────────────────────────────────────────
 * Small in-memory abuse limiters for the public endpoints that are not /chat
 * (POST /feedback, anonymous POST /job-match). Same trade-offs as chatLimiter.js:
 * state is per process, which is right for a single Render instance.
 *
 *   createWindowLimiter  sliding window per key (e.g. per IP)
 *   createDailyBudget    a counter that resets at UTC midnight (protects LLM quota)
 */

const MAX_TRACKED = 10_000; // bound memory under a flood of distinct keys

/**
 * @param {object}   opts
 * @param {number}   opts.max       requests allowed per window per key
 * @param {number}   opts.windowMs
 * @param {() => number} [opts.now] injectable clock (tests)
 */
export function createWindowLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map();

  const prune = (arr, t) => {
    let i = 0;
    while (i < arr.length && t - arr[i] >= windowMs) i++;
    if (i > 0) arr.splice(0, i);
    return arr;
  };

  /** Records one request for `key` unless it is over the limit. */
  function check(key) {
    const t   = now();
    const arr = prune(hits.get(key) ?? [], t);

    if (arr.length >= max) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((arr[0] + windowMs - t) / 1000)) };
    }

    if (!hits.has(key) && hits.size >= MAX_TRACKED) hits.delete(hits.keys().next().value);
    arr.push(t);
    hits.set(key, arr);
    return { allowed: true };
  }

  function sweep() {
    const t = now();
    for (const [k, arr] of hits) {
      prune(arr, t);
      if (arr.length === 0) hits.delete(k);
    }
  }

  return { check, sweep, size: () => hits.size };
}

/**
 * @param {number} max  uses allowed per UTC day
 * @param {() => number} [now]
 */
export function createDailyBudget(max, now = Date.now) {
  let day = { key: '', used: 0 };

  const roll = (t) => {
    const key = new Date(t).toISOString().slice(0, 10);
    if (day.key !== key) day = { key, used: 0 };
  };

  return {
    /** @returns {{ exhausted: boolean, retryAfter: number }} */
    status() {
      const t = now();
      roll(t);
      if (day.used < max) return { exhausted: false, retryAfter: 0 };
      const d    = new Date(t);
      const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      return { exhausted: true, retryAfter: Math.max(1, Math.ceil((next - t) / 1000)) };
    },
    record() { roll(now()); day.used += 1; },
    used()   { roll(now()); return day.used; },
  };
}
