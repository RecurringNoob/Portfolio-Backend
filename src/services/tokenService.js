/**
 * src/services/tokenService.js
 * Consent token lifecycle: issue, validate, revoke, incrementUses, list.
 *
 * All functions are async — underlying @libsql/client uses async execute().
 *
 * Token IDs are plain UUIDs prefixed with 'tkn_'.
 * TODO Phase 7: encrypt token IDs at rest using AES-256-GCM via @noble/ciphers.
 *
 * Design doc Section 7 (Token Auth) and Section 14.1 (Storage).
 */

import { randomUUID } from 'crypto';
import { getDb } from '../db.js';

const TOKEN_PREFIX = 'tkn_';

// ── Helpers ───────────────────────────────────────────────────────────────

function _now() { return Date.now(); }

function _parseJson(str, fallback) {
  try { return JSON.parse(str); } catch { return fallback; }
}

// ── Token CRUD ────────────────────────────────────────────────────────────

/**
 * Issues a new consent token and writes it to the database.
 *
 * @param {object} opts
 * @param {string}  opts.label          - Human-readable label (e.g. "Google recruiter")
 * @param {string}  [opts.company]      - Company name for LLM system prompt
 * @param {string}  [opts.companyContext] - Recruiter context injected into prompt
 * @param {object}  [opts.fieldOverrides] - PII visibility: { includeGpa, includeEmail, includePhone }
 * @param {number}  [opts.maxUses=100]  - Max chat turns before token expires by usage
 * @param {number}  [opts.ttlHours=72] - Token lifetime in hours
 * @returns {Promise<{ tokenId: string, label: string, expiresAt: string, maxUses: number, usesCount: number }>}
 */
export async function issueToken({
  label,
  company        = '',
  companyContext = '',
  fieldOverrides = {},
  maxUses        = 100,
  ttlHours       = 72,
}) {
  const db        = getDb();
  const id        = TOKEN_PREFIX + randomUUID();
  const now       = _now();
  const expiresAt = now + ttlHours * 3_600_000;

  await db.execute({
    sql: `
      INSERT INTO tokens
        (id, label, company, company_context, field_overrides, max_uses, expires_at, created_at)
      VALUES
        (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    args: [id, label, company, companyContext, JSON.stringify(fieldOverrides), maxUses, expiresAt, now],
  });

  return {
    tokenId:   id,
    label,
    expiresAt: new Date(expiresAt).toISOString(),
    maxUses,
    usesCount: 0,
  };
}

/**
 * Validates a token and returns its record.
 * Throws a tagged Error (statusCode: 401) on any failure.
 *
 * Failure conditions: unknown ID, revoked, expired, usage limit reached.
 *
 * @param {string} tokenId
 * @returns {Promise<object>} Full token record with field_overrides parsed as object
 */
export async function validateToken(tokenId) {
  const db     = getDb();
  const result = await db.execute({
    sql:  'SELECT * FROM tokens WHERE id = ?',
    args: [tokenId],
  });
  const row = result.rows[0] ?? null;

  if (!row) {
    throw Object.assign(new Error('Invalid or unknown token'), { statusCode: 401 });
  }
  if (row.revoked_at !== null) {
    throw Object.assign(new Error('Token has been revoked'), { statusCode: 401 });
  }
  if (Number(row.expires_at) < _now()) {
    throw Object.assign(new Error('Token has expired'), { statusCode: 401 });
  }
  if (Number(row.uses_count) >= Number(row.max_uses)) {
    throw Object.assign(new Error('Token usage limit reached'), { statusCode: 401 });
  }

  return {
    ...row,
    field_overrides: _parseJson(row.field_overrides, {}),
  };
}

/**
 * Increments the token's uses_count by 1.
 * Call AFTER a successful chat response — not on errors or 429s.
 *
 * @param {string} tokenId
 * @returns {Promise<void>}
 */
export async function incrementUses(tokenId) {
  await getDb().execute({
    sql:  'UPDATE tokens SET uses_count = uses_count + 1 WHERE id = ?',
    args: [tokenId],
  });
}

/**
 * Soft-revokes a token by setting revoked_at.
 * Throws 404 if the token is not found or already revoked.
 *
 * @param {string} tokenId
 * @returns {Promise<void>}
 */
export async function revokeToken(tokenId) {
  const result = await getDb().execute({
    sql:  'UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
    args: [_now(), tokenId],
  });

  if (result.rowsAffected === 0) {
    throw Object.assign(
      new Error('Token not found or already revoked'),
      { statusCode: 404 },
    );
  }
}

/**
 * Returns all active (non-revoked, non-expired) tokens.
 * Used by the admin dashboard to inspect issued tokens.
 *
 * @returns {Promise<Array<object>>}
 */
export async function listTokens() {
  const result = await getDb().execute({
    sql:  `
      SELECT id, label, company, uses_count, max_uses, expires_at, created_at
      FROM tokens
      WHERE revoked_at IS NULL AND expires_at > ?
      ORDER BY created_at DESC
    `,
    args: [_now()],
  });
  return result.rows;
}
