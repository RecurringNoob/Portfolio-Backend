/**
 * src/db.js
 * SQLite database singleton using better-sqlite3.
 *
 * All tables are created idempotently on first call to getDb().
 * WAL mode enables concurrent reads alongside writes on Render.
 *
 * Tables:
 *   tokens      — consent tokens issued by admin
 *   rate_limits — sliding-window rate limit state (survives restarts)
 *   feedback    — thumbs-up/down signals from recruiters
 *
 * Design doc Section 14.1 (Storage) and Section 13.3 (Rate Limiting).
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import config from './config.js';

/** @type {import('better-sqlite3').Database|null} */
let _db = null;

/**
 * Returns the singleton database connection.
 * Creates the SQLite file, parent directory, and all tables on first call.
 * Safe to call multiple times — returns the same connection.
 *
 * @returns {import('better-sqlite3').Database}
 */
export function getDb() {
  if (_db) return _db;

  // Ensure parent directory exists (e.g. ./data/ on Render disk mount)
  const dir = dirname(config.DATABASE_PATH);
  if (dir && dir !== '.') {
    mkdirSync(dir, { recursive: true });
  }

  _db = new Database(config.DATABASE_PATH);

  // Performance & safety pragmas
  _db.pragma('journal_mode = WAL');       // concurrent reads during writes
  _db.pragma('foreign_keys = ON');
  _db.pragma('synchronous = NORMAL');     // safe with WAL, much faster than FULL

  _migrate(_db);
  return _db;
}

/**
 * Runs all CREATE TABLE / INDEX statements.
 * IF NOT EXISTS → safe to run on every startup.
 * @private
 * @param {import('better-sqlite3').Database} db
 */
function _migrate(db) {
  db.exec(`
    -- ── Consent tokens ──────────────────────────────────────────────────────
    CREATE TABLE IF NOT EXISTS tokens (
      id              TEXT    PRIMARY KEY,
      label           TEXT    NOT NULL,
      jd_hash         TEXT,
      company         TEXT    DEFAULT '',
      company_context TEXT    DEFAULT '',
      field_overrides TEXT    DEFAULT '{}',
      uses_count      INTEGER DEFAULT 0,
      max_uses        INTEGER DEFAULT 100,
      expires_at      INTEGER NOT NULL,
      created_at      INTEGER NOT NULL,
      revoked_at      INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_tokens_expires
      ON tokens(expires_at);

    -- ── Rate limiting (fixed window per token+endpoint) ──────────────────────
    CREATE TABLE IF NOT EXISTS rate_limits (
      token_id      TEXT    NOT NULL,
      endpoint      TEXT    NOT NULL,
      window_start  INTEGER NOT NULL,
      request_count INTEGER DEFAULT 0,
      PRIMARY KEY (token_id, endpoint)
    );

    CREATE INDEX IF NOT EXISTS idx_rate_limits_window
      ON rate_limits(token_id, endpoint, window_start);

    -- ── Thumbs-up / thumbs-down feedback signals ─────────────────────────────
    CREATE TABLE IF NOT EXISTS feedback (
      id          TEXT    PRIMARY KEY,
      feedback_id TEXT    NOT NULL,
      session_id  TEXT,
      signal      INTEGER NOT NULL,
      created_at  INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_signal
      ON feedback(signal);
  `);
}

/**
 * Closes the database and frees the singleton.
 * Use only in tests (afterEach) and graceful-shutdown handlers.
 */
export function _closeDb() {
  if (_db) {
    _db.close();
    _db = null;
  }
}
