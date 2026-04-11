/**
 * src/session.js
 * ─────────────────────────────────────────────────────────────────────────
 * Low-level in-memory session store.
 * sessionService.js sits on top of this with business logic.
 *
 * Session object shape:
 * {
 *   sessionId:    string (UUID)
 *   turns:        Array<{ role: 'user'|'assistant'|'summary', content: string, timestamp: number }>
 *   tokenCount:   number
 *   isProcessing: boolean  — concurrency lock (Section 13.7)
 *   createdAt:    number   — epoch ms
 *   lastActiveAt: number   — epoch ms
 * }
 */

import { randomUUID } from 'crypto';

/** @type {Map<string, object>} */
const sessions = new Map();

// ── CRUD ──────────────────────────────────────────────────────────────────

/**
 * @param {string} sessionId
 * @returns {object|null}
 */
export function getSession(sessionId) {
  return sessions.get(sessionId) ?? null;
}

/**
 * Creates a new session and stores it.
 * @returns {object} The newly created session
 */
export function createSession() {
  const session = {
    sessionId:    randomUUID(),
    turns:        [],
    tokenCount:   0,
    isProcessing: false,
    createdAt:    Date.now(),
    lastActiveAt: Date.now(),
  };
  sessions.set(session.sessionId, session);
  return session;
}

/**
 * Mutates an existing session in-place.
 * Uses Object.assign to preserve the original reference (critical for lock correctness).
 *
 * @param {string}   sessionId
 * @param {function} updater    - Receives session, returns plain object of fields to merge
 * @returns {object|null}       - Updated session or null if not found
 */
export function updateSession(sessionId, updater) {
  const session = sessions.get(sessionId);
  if (!session) return null;

  const updates = updater(session);
  // Mutate in-place so the reference held by withSessionLock stays valid
  Object.assign(session, updates, { lastActiveAt: Date.now() });
  return session;
}

/**
 * @param {string} sessionId
 */
export function deleteSession(sessionId) {
  sessions.delete(sessionId);
}

// ── Concurrency Lock ──────────────────────────────────────────────────────

/**
 * Acquires the isProcessing lock.
 * Returns false if session is already locked.
 * @param {object} session
 * @returns {boolean}
 */
export function acquireLock(session) {
  if (session.isProcessing) return false;
  session.isProcessing = true;
  return true;
}

/**
 * Releases the isProcessing lock.
 * Always operates on the current Map reference — never a stale copy.
 * @param {string} sessionId
 */
export function releaseLock(sessionId) {
  const session = sessions.get(sessionId);
  if (session) session.isProcessing = false;
}

// ── TTL Cleanup ───────────────────────────────────────────────────────────

const TTL_MS      = 3_600_000; // 1 hour of inactivity
const CLEANUP_MS  = 300_000;   // check every 5 minutes

/**
 * Starts the background TTL eviction loop (Section 9.4).
 * Skipped in test mode to prevent hanging Jest worker.
 * @returns {NodeJS.Timeout|undefined}
 */
export function startTTLCleanup() {
  if (process.env.NODE_ENV === 'test') return;

  return setInterval(() => {
    const cutoff = Date.now() - TTL_MS;
    for (const [id, session] of sessions) {
      if (session.lastActiveAt < cutoff && !session.isProcessing) {
        sessions.delete(id);
      }
    }
  }, CLEANUP_MS);
}

// ── Test Helpers (exposed only for test isolation) ────────────────────────

/** Clears all sessions — use in beforeEach/afterEach in tests only. */
export function _clearAllSessions() {
  sessions.clear();
}

/** Returns current session count — for assertion in tests. */
export function _getSessionCount() {
  return sessions.size;
}
