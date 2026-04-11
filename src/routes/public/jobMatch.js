/**
 * src/routes/public/jobMatch.js
 * POST /job-match — JD-driven ATS keyword analysis against the candidate profile.
 *
 * Auth:       X-Consent-Token (dev: optional, prod: required)
 * Rate limit: 10 requests / 24 hours per token
 * Cold-start: returns 503 during the warm-up window
 *
 * Pipeline:
 *   1. Cold-start guard
 *   2. Consent token validation (consentTokenMiddleware)
 *   3. Rate limit check (tokenRateLimitMiddleware)
 *   4. Two-pass JD parsing + ATS scoring (jdParser.parseJD)
 *   5. Return result (with cached=true flag when JD hash matched cache)
 */

import { JobMatchRequestSchema }      from '../../schemas/jobMatch.js';
import { consentTokenMiddleware }     from '../../middleware/auth.js';
import { tokenRateLimitMiddleware }   from '../../middleware/ratelimit.js';
import { isColdStartPeriod }          from '../../utils/coldStart.js';
import { getProfile }                 from '../../context.js';
import { parseJD }                    from '../../utils/jdParser.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function jobMatchRoute(fastify) {
  fastify.post('/job-match', {
    schema: {
      body: JobMatchRequestSchema,
    },
    preHandler: [consentTokenMiddleware, tokenRateLimitMiddleware],
  }, async (request, reply) => {
    if (isColdStartPeriod()) {
      return reply.code(503).send({
        error: 'Server is warming up. Please retry in 30 seconds.',
      });
    }

    try {
      const profile = getProfile();
      const result  = await parseJD(request.body.jobDescription, profile);

      return reply.code(200).send(result);
    } catch (err) {
      throw Object.assign(
        new Error('JD parsing failed. Please try again.'),
        { statusCode: 500, cause: err },
      );
    }
  });
}
