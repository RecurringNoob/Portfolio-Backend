/**
 * src/middleware/auth.js
 * Authentication middleware for admin and public routes.
 *
 * Two validators:
 *   adminAuthMiddleware    → /student/*, /admin/* routes
 *   consentTokenMiddleware → public portfolio routes (/chat, /job-match, /feedback)
 */

import { timingSafeEqual, createHash } from 'crypto';
import config from '../config.js';
import { validateToken } from '../services/tokenService.js';

// ── Admin Auth ─────────────────────────────────────────────────────────────

/**
 * Fastify preHandler — validates ADMIN_API_KEY for protected routes.
 * Uses timing-safe comparison to prevent timing-oracle attacks.
 *
 * Expected header: Authorization: Bearer <ADMIN_API_KEY>
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export async function adminAuthMiddleware(request, reply) {
  const authHeader = request.headers['authorization'];

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Unauthorized — missing Authorization header' });
  }

  const providedKey = authHeader.slice(7); // strip 'Bearer '

  try {
    // Hash both sides before comparison to make them equal-length byte buffers
    const provided = Buffer.from(
      createHash('sha256').update(providedKey).digest('hex'),
      'utf8',
    );
    const expected = Buffer.from(
      createHash('sha256').update(config.ADMIN_API_KEY).digest('hex'),
      'utf8',
    );

    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return reply.code(401).send({ error: 'Unauthorized — invalid API key' });
    }
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
}

// ── Consent Token (Public Chat / Job Match) ───────────────────────────────

/**
 * Fastify preHandler — validates X-Consent-Token for public portfolio routes.
 *
 * Phase 3 behaviour:
 *   - development + no token → bypassed (allows curl/dev testing without issuing a token)
 *   - development + token    → token is validated fully (to allow integration tests)
 *   - production + no token  → 401
 *   - production + any token → validated fully
 *
 * On success, attaches to request:
 *   request.token          {string|null}  — token ID
 *   request.fieldOverrides {object}       — { includeGpa, includeEmail, includePhone }
 *   request.companyContext  {string}       — injected into recruiter LLM prompt
 *   request.tokenRecord    {object|null}  — full DB row (for incrementUses after response)
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply}   reply
 */
export async function consentTokenMiddleware(request, reply) {
  const tokenId = request.headers['x-consent-token'] ?? null;

  // No token + development mode → allow (developer/testing convenience)
  if (!tokenId && config.NODE_ENV === 'development') {
    request.token          = null;
    request.fieldOverrides = {};
    request.companyContext = '';
    request.tokenRecord    = null;
    return;
  }

  // No token + production → reject
  if (!tokenId) {
    return reply.code(401).send({ error: 'X-Consent-Token header is required' });
  }

  // Token present → validate (all environments)
  try {
    const record = await validateToken(tokenId);

    request.token          = tokenId;
    request.fieldOverrides = record.field_overrides ?? {};
    request.companyContext = record.company_context ?? '';
    request.tokenRecord    = record;
  } catch (err) {
    return reply.code(err.statusCode ?? 401).send({ error: err.message });
  }
}
