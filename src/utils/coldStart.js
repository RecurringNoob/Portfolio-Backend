/**
 * src/utils/coldStart.js
 * Cold-start protection utility.
 *
 * Extracted from server.js into its own module so routes can import it
 * without creating a circular dependency (server.js → routes → server.js).
 *
 * Disabled by default (COLD_START_WINDOW_SECONDS=0): the server only starts listening after
 * initDb() and initContext() have finished, so it is already fully ready when it can answer.
 * Render's free-tier wake-up delay happens before Node starts and is unrelated to this window.
 * See Section 13.1 of the design document.
 */

const startedAt = Date.now();

/**
 * Returns true while the server is still within the cold-start protection window.
 * Portfolio endpoints return 503 during this period to prevent incomplete
 * responses from reaching recruiters immediately after a cold restart.
 *
 * @returns {boolean}
 */
export function isColdStartPeriod() {
  const windowSeconds = parseInt(process.env.COLD_START_WINDOW_SECONDS ?? '0', 10);
  if (windowSeconds === 0) return false;

  const elapsedSeconds = (Date.now() - startedAt) / 1000;
  return elapsedSeconds < windowSeconds;
}
