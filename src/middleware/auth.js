/**
 * src/middleware/auth.js
 * Authentication middleware for admin and public routes.
 *
 * Two validators — applied to different route prefixes:
 *   adminAuthMiddleware    → /student/*, /admin/* routes
 *   consentTokenMiddleware → public portfolio routes (Phase 2: stub)
 */

import { timingSafeEqual, createHash } from 'crypto';
import config from '../config.js';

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

// ── Consent Token (Public Chat) ────────────────────────────────────────────

/**
 * Fastify preHandler — validates consent token for public portfolio routes.
 *
 * ⚠️  Phase 2 STUB: checks header exists, attaches to request.token.
 *     Full SQLite validation (expiry, revocation, rate limits, fieldOverrides)
 *     is implemented in Phase 3 when the tokens table exists.
 *
 * @todo Phase 3 — replace stub with tokenService.validate(token)
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} _reply
 */
export async function consentTokenMiddleware(request, _reply) {
  const token = request.headers['x-consent-token'] ?? null;

  // Attach to request context for downstream use
  request.token          = token;
  request.fieldOverrides = {}; // TODO Phase 3: load from token record (e.g. { includeGpa: true })
  request.companyContext = ''; // TODO Phase 3: load from token record
}
