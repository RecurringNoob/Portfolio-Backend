/**
 * src/db.js
 * LibSQL (Turso) database client — replaces better-sqlite3.
 *
 * Three URL modes from one package (@libsql/client):
 *   :memory:                      — in-memory (Jest tests)
 *   file:./data/chatbot.db        — local file (npm run dev, no Turso account)
 *   libsql://db.turso.io          — Turso cloud (production)
 *
 * URL is controlled by TURSO_DATABASE_URL env var (see config.js).
 * Auth token (TURSO_AUTH_TOKEN) is only required for the libsql:// mode.
 *
 * Tables:
 *   tokens      — consent tokens issued by admin
 *   rate_limits — fixed-window rate limit state (survives restarts)
 *   feedback    — thumbs-up/down signals from recruiters
 *
 * Design doc Section 14.1 (Storage) and Section 13.3 (Rate Limiting).
 */

import { createClient } from '@libsql/client';

/** @type {import('@libsql/client').Client|null} */
let _client = null;

/**
 * Returns the singleton LibSQL client.
 * Throws if initDb() has not been called yet.
 *
 * @returns {import('@libsql/client').Client}
 */
export function getDb() {
  if (!_client) {
    throw new Error('Database not initialised. Ensure initDb() is awaited in server start().');
  }
  return _client;
}

/**
 * Initialises the database client and runs all migrations.
 * Safe to call multiple times — returns the existing client on subsequent calls.
 *
 * @returns {Promise<import('@libsql/client').Client>}
 */
export async function initDb() {
  if (_client) return _client;

  const url       = process.env.TURSO_DATABASE_URL ?? 'file:./data/chatbot.db';
  const authToken = process.env.TURSO_AUTH_TOKEN   ?? undefined;

  _client = createClient({ url, authToken });

  await _migrate(_client);
  return _client;
}

/**
 * Runs all CREATE TABLE / INDEX statements idempotently.
 * Uses batch() so all DDL executes in a single round-trip.
 *
 * @private
 * @param {import('@libsql/client').Client} client
 */
async function _migrate(client) {
  await client.batch([
    // ── Consent tokens ────────────────────────────────────────────────────
    {
      sql: `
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
        )
      `,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS idx_tokens_expires ON tokens(expires_at)`,
    },

    // ── Rate limiting (fixed window per token+endpoint) ───────────────────
    {
      sql: `
        CREATE TABLE IF NOT EXISTS rate_limits (
          token_id      TEXT    NOT NULL,
          endpoint      TEXT    NOT NULL,
          window_start  INTEGER NOT NULL,
          request_count INTEGER DEFAULT 0,
          PRIMARY KEY (token_id, endpoint)
        )
      `,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(token_id, endpoint, window_start)`,
    },

    // ── Thumbs-up / thumbs-down feedback signals ──────────────────────────
    {
      sql: `
        CREATE TABLE IF NOT EXISTS feedback (
          id          TEXT    PRIMARY KEY,
          feedback_id TEXT    NOT NULL,
          session_id  TEXT,
          signal      INTEGER NOT NULL,
          created_at  INTEGER NOT NULL
        )
      `,
    },
    {
      sql: `CREATE INDEX IF NOT EXISTS idx_feedback_signal ON feedback(signal)`,
    },
  ], 'write');
}

/**
 * Closes the client and resets the singleton.
 * Use only in tests (afterAll) and graceful-shutdown handlers.
 */
export function _closeDb() {
  if (_client) {
    _client.close();
    _client = null;
  }
}
