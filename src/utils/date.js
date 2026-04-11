/**
 * src/utils/date.js
 * Date and time utilities.
 * Used for: token expiry, rate limit windows, Cloudinary signed URL TTLs, session TTLs.
 * No side effects — all functions are pure (take explicit inputs, no Date.now() calls inside
 * except where the purpose is explicitly "give me current time + offset").
 */

/**
 * Returns an ISO 8601 UTC string for the current time plus the given number of days.
 * @param {number} days - Number of days to add (can be fractional)
 * @returns {string} ISO 8601 string
 */
export function addDays(days) {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString();
}

/**
 * Returns an ISO 8601 UTC string for the current time plus the given number of minutes.
 * @param {number} minutes
 * @returns {string} ISO 8601 string
 */
export function addMinutes(minutes) {
  const d = new Date(Date.now() + minutes * 60_000);
  return d.toISOString();
}

/**
 * Returns true if the given ISO timestamp is in the past.
 * Null / undefined expiresAt → never expires (returns false).
 * @param {string|null|undefined} expiresAt - ISO 8601 string
 * @returns {boolean}
 */
export function isExpired(expiresAt) {
  if (!expiresAt) return false;
  return Date.parse(expiresAt) < Date.now();
}

/**
 * Normalises a date to an ISO 8601 string.
 * @param {string|Date|number} date
 * @returns {string}
 */
export function toIso(date) {
  return new Date(date).toISOString();
}

/**
 * Returns the Unix timestamp (seconds) N hours from now.
 * Used for Cloudinary signed URL expiry (expects seconds, not milliseconds).
 * @param {number} hours
 * @returns {number} Unix timestamp in seconds
 */
export function unixTimestampInHours(hours) {
  return Math.floor(Date.now() / 1000) + hours * 3600;
}

/**
 * Returns the Unix timestamp (seconds) N days from now.
 * @param {number} days
 * @returns {number} Unix timestamp in seconds
 */
export function unixTimestampInDays(days) {
  return Math.floor(Date.now() / 1000) + days * 86400;
}

/**
 * Returns true if a given window_start timestamp (ms) has expired
 * relative to a window size in milliseconds.
 * Used by the SQLite rate limiter to detect stale windows.
 * @param {number} windowStartMs - window_start as milliseconds since epoch
 * @param {number} windowMs - Window size in milliseconds
 * @returns {boolean}
 */
export function isWindowExpired(windowStartMs, windowMs) {
  return Date.now() - windowStartMs > windowMs;
}

/**
 * Returns the current UTC timestamp as an ISO string.
 * Wrapper for explicit readability in service layer.
 * @returns {string}
 */
export function nowIso() {
  return new Date().toISOString();
}
