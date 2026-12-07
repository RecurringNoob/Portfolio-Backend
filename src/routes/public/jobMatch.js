/**
 * src/routes/public/jobMatch.js
 * POST /job-match — JD-driven ATS keyword analysis against the candidate profile.
 *
 * Two ways in:
 *   • With X-Consent-Token  → token validation + the token's own limit (10 / 24h). Unchanged.
 *   • Without a token       → the portfolio's chat widget. Limited per IP per hour, plus a
 *                             daily budget on LLM runs (cached repeats are free), because
 *                             every uncached analysis costs two LLM calls.
 *
 * Pipeline:
 *   1. Cold-start guard
 *   2. Token validation + rate limit, or anonymous limits
 *   3. Two-pass JD parsing + ATS scoring (jdParser.parseJD)
 *   4. Return result (cached=true when the JD hash matched the cache)
 */

import { JobMatchRequestSchema }      from '../../schemas/jobMatch.js';
import { consentTokenMiddleware }     from '../../middleware/auth.js';
import { tokenRateLimitMiddleware }   from '../../middleware/ratelimit.js';
import { isColdStartPeriod }          from '../../utils/coldStart.js';
import { getProfile }                 from '../../context.js';
import { parseJD }                    from '../../utils/jdParser.js';
import { createWindowLimiter, createDailyBudget } from '../../services/windowLimiter.js';
import config                         from '../../config.js';

const HOUR = 3_600_000;

const limited = (reply, { error, reason, retryAfter }) => {
  reply.header('Retry-After', String(retryAfter));
  return reply.code(429).send({
    error,
    code: reason === 'daily' ? 'daily_limit' : 'rate_limited',
    reason,
    retryAfter,
  });
};

/**
 * @param {import('fastify').FastifyInstance} fastify
 * @param {{ limiter?: object, budget?: object }} [opts]  injectable for tests
 */
export default async function jobMatchRoute(fastify, opts = {}) {
  const limiter = opts.limiter ?? createWindowLimiter({
    max: config.JOB_MATCH_IP_PER_HOUR,
    windowMs: HOUR,
  });
  const budget = opts.budget ?? createDailyBudget(config.JOB_MATCH_DAILY_LIMIT);

  const sweeper = setInterval(limiter.sweep, 60_000);
  sweeper.unref();
  fastify.addHook('onClose', async () => clearInterval(sweeper));

  /** A token, when sent, is always fully validated. No token means anonymous access. */
  async function tokenOrAnonymous(request, reply) {
    if (!request.headers['x-consent-token']) {
      request.token          = null;
      request.fieldOverrides = {};
      request.companyContext = '';
      request.tokenRecord    = null;
      request.anonymous      = true;
      return;
    }
    const denied = await consentTokenMiddleware(request, reply);
    if (denied) return denied;
    return tokenRateLimitMiddleware(request, reply);
  }

  fastify.post('/job-match', {
    schema: {
      body: JobMatchRequestSchema,
    },
    preHandler: [tokenOrAnonymous],
  }, async (request, reply) => {
    if (isColdStartPeriod()) {
      return reply.code(503).send({
        error: 'Server is warming up. Please retry in 30 seconds.',
      });
    }

    if (request.anonymous) {
      const gate = limiter.check(request.ip);
      if (!gate.allowed) {
        return limited(reply, {
          error: `You've analysed a few job descriptions already. Please try again in ${Math.ceil(gate.retryAfter / 60)} minutes, or ask the assistant a question instead.`,
          reason: 'ip',
          retryAfter: gate.retryAfter,
        });
      }

      const daily = budget.status();
      if (daily.exhausted) {
        return limited(reply, {
          error: 'Job matching has reached its daily limit. Please try again tomorrow, or use the contact section of the portfolio.',
          reason: 'daily',
          retryAfter: daily.retryAfter,
        });
      }
    }

    try {
      const profile = getProfile();
      const result  = await parseJD(request.body.jobDescription, profile, { role: request.body.role });

      if (request.anonymous && !result.cached) budget.record();
      return reply.code(200).send(result);
    } catch (err) {
      throw Object.assign(
        new Error('JD parsing failed. Please try again.'),
        { statusCode: 500, cause: err },
      );
    }
  });
}
