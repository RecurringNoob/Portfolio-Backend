/**
 * src/services/rateLimitService.js
 * SQLite-backed fixed-window rate limiter.
 *
 * Survives server restarts (state in DB, not memory).
 * Uses a single UPSERT inside a transaction for atomic check-and-record.
 *
 * Window configs (per endpoint):
 *   /chat      → 100 requests / 24 hours  (config.RATE_LIMIT_TOKEN_DAILY_MAX)
 *   /job-match → 10  requests / 24 hours
 *   /resume    → 5   requests / 24 hours  (config.RATE_LIMIT_RESUME_DAILY_MAX — Phase 4)
 *   ip         → 20  requests / 60 seconds (config.RATE_LIMIT_IP_PER_MINUTE)
 *
 * Design doc Section 13.3.
 */

import { getDb }  from '../db.js';
import config     from '../config.js';

// ── Window Configuration ──────────────────────────────────────────────────

const WINDOWS = {
  '/chat': {
    maxRequests: config.RATE_LIMIT_TOKEN_DAILY_MAX,   // default 100
    windowMs:    86_400_000,                           // 24 hours
  },
  '/job-match': {
    maxRequests: 10,
    windowMs:    86_400_000,
  },
  '/resume': {
    maxRequests: config.RATE_LIMIT_RESUME_DAILY_MAX,  // default 5
    windowMs:    86_400_000,
  },
  'ip': {
    maxRequests: config.RATE_LIMIT_IP_PER_MINUTE,     // default 20
    windowMs:    60_000,                               // 1 minute
  },
};

// ── Core Function ─────────────────────────────────────────────────────────

/**
 * Atomically checks the rate limit and records the request if allowed.
 *
 * Uses a SQLite transaction so there is no TOCTOU race between
 * the existence check and the increment.
 *
 * @param {string} tokenId  - Token ID or IP string (for IP-based limiting)
 * @param {string} endpoint - Key from WINDOWS map (e.g. '/chat', 'ip')
 * @returns {{ allowed: boolean, retryAfter: number }} retryAfter in ms (0 when allowed)
 */
export function checkAndRecord(tokenId, endpoint) {
  const db     = getDb();
  const window = WINDOWS[endpoint] ?? WINDOWS['/chat'];
  const now    = Date.now();

  return db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM rate_limits WHERE token_id = ? AND endpoint = ?')
      .get(tokenId, endpoint);

    const windowEnd = row ? row.window_start + window.windowMs : 0;

    if (row && windowEnd > now) {
      // ── Window is still open ──────────────────────────────────────────
      if (row.request_count >= window.maxRequests) {
        return { allowed: false, retryAfter: windowEnd - now };
      }

      db.prepare(`
        UPDATE rate_limits
        SET request_count = request_count + 1
        WHERE token_id = ? AND endpoint = ?
      `).run(tokenId, endpoint);

      return { allowed: true, retryAfter: 0 };
    }

    // ── New window (first request or previous window expired) ─────────────
    db.prepare(`
      INSERT INTO rate_limits (token_id, endpoint, window_start, request_count)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(token_id, endpoint)
        DO UPDATE SET window_start = excluded.window_start,
                      request_count = 1
    `).run(tokenId, endpoint, now);

    return { allowed: true, retryAfter: 0 };
  })();
}

// ── Test Helpers ──────────────────────────────────────────────────────────

/**
 * Deletes the rate limit row for a token+endpoint combination.
 * Use only in tests to reset state between test cases.
 *
 * @param {string} tokenId
 * @param {string} endpoint
 */
export function _resetRateLimit(tokenId, endpoint) {
  getDb()
    .prepare('DELETE FROM rate_limits WHERE token_id = ? AND endpoint = ?')
    .run(tokenId, endpoint);
}
