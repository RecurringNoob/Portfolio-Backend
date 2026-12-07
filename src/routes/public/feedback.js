/**
 * src/routes/public/feedback.js
 * POST /feedback — stores a thumbs-up/down signal from the chat widget.
 *
 * Public: the portfolio's visitors have no consent token, so requiring one made the thumbs
 * unusable in production. Abuse is bounded instead by a per-IP hourly limit, and a reply
 * can only hold one vote (see feedbackService.recordFeedback).
 */

import { FeedbackRequestSchema } from '../../schemas/feedback.js';
import { recordFeedback }        from '../../services/feedbackService.js';
import { createWindowLimiter }   from '../../services/windowLimiter.js';
import config                    from '../../config.js';

const HOUR = 3_600_000;

/**
 * @param {import('fastify').FastifyInstance} fastify
 * @param {{ limiter?: ReturnType<typeof createWindowLimiter> }} [opts]  injectable for tests
 */
export default async function feedbackRoute(fastify, opts = {}) {
  const limiter = opts.limiter ?? createWindowLimiter({
    max: config.FEEDBACK_IP_PER_HOUR,
    windowMs: HOUR,
  });

  const sweeper = setInterval(limiter.sweep, 60_000);
  sweeper.unref();
  fastify.addHook('onClose', async () => clearInterval(sweeper));

  fastify.post('/feedback', {
    schema: {
      body: FeedbackRequestSchema,
    },
  }, async (request, reply) => {
    const gate = limiter.check(request.ip);
    if (!gate.allowed) {
      reply.header('Retry-After', String(gate.retryAfter));
      return reply.code(429).send({
        error: 'Too many ratings from this connection. Please try again later.',
        code: 'rate_limited',
        reason: 'ip',
        retryAfter: gate.retryAfter,
      });
    }

    const { feedbackId, sessionId, signal } = request.body;
    const result = await recordFeedback({ feedbackId, sessionId, signal });

    return reply.code(200).send(result);
  });
}
