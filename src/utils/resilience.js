/**
 * src/utils/resilience.js
 * Timeout and retry helpers for outbound LLM calls. Pure and dependency-free so they can be
 * unit-tested without the SDK.
 */

export class TimeoutError extends Error {
  constructor(ms) {
    super(`LLM request timed out after ${ms}ms`);
    this.name = 'TimeoutError';
    this.code = 'ETIMEDOUT';
  }
}

/**
 * Rejects with TimeoutError if the promise returned by `factory` does not settle in `ms`.
 * (The underlying request is not aborted; this frees the caller, and the session lock, sooner.)
 * @template T
 * @param {() => Promise<T>} factory
 * @param {number} ms
 * @returns {Promise<T>}
 */
export function withTimeout(factory, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    factory().then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err)   => { clearTimeout(timer); reject(err); },
    );
  });
}

/**
 * True for errors worth retrying once: rate limits, overload, and network blips.
 * Timeouts are NOT retried (a second full wait would double the user's delay), and neither
 * are 4xx errors such as a bad key or a malformed request.
 */
export function isTransientError(err) {
  if (err instanceof TimeoutError) return false;
  const status = err?.status ?? err?.statusCode;
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  return /\b(429|500|502|503|504)\b|overloaded|unavailable|resource.?exhausted|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i
    .test(String(err?.message ?? ''));
}

/**
 * @template T
 * @param {(attempt:number) => Promise<T>} fn
 * @param {{ attempts?: number, baseDelayMs?: number, shouldRetry?: (e:any)=>boolean, sleep?: (ms:number)=>Promise<void> }} [opts]
 * @returns {Promise<T>}
 */
export async function withRetry(fn, {
  attempts    = 2,
  baseDelayMs = 700,
  shouldRetry = isTransientError,
  sleep       = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt === attempts || !shouldRetry(err)) throw err;
      await sleep(baseDelayMs * attempt + Math.random() * 250);
    }
  }
  throw lastErr;
}
