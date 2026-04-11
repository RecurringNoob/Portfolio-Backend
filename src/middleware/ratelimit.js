/**
 * src/middleware/ratelimit.js
 * Fastify preHandler — token-based sliding-window rate limiter.
 *
 * Reads request.token set by consentTokenMiddleware.
 * Delegates to rateLimitService.checkAndRecord().
 * Returns 429 with Retry-After header when limit is exceeded.
 *
 * Applied as a per-route preHandler on rate-limited endpoints:
 *   POST /chat      (100/day per token)
 *   POST /job-match (10/day per token)
 */

import { checkAndRecord } from '../services/rateLimitService.js';

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply}   reply
 */
export async function tokenRateLimitMiddleware(request, reply) {
  const tokenId = request.token;
  if (!tokenId) return; // no token → not rate-limited here (IP limiting is at infra level)

  // Normalize to the base path (strip query string and trailing slash)
  const rawUrl  = request.routeOptions?.url ?? request.url;
  const endpoint = rawUrl.split('?')[0].replace(/\/$/, '') || '/';

  const result = await checkAndRecord(tokenId, endpoint);

  if (!result.allowed) {
    const retryAfterSeconds = Math.ceil(result.retryAfter / 1000);
    reply.header('Retry-After', String(retryAfterSeconds));
    return reply.code(429).send({
      error:      'Rate limit exceeded',
      retryAfter: result.retryAfter,   // ms
    });
  }
}
