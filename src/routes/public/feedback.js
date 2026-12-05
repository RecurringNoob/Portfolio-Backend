/**
 * src/routes/public/feedback.js
 * POST /feedback — stores a thumbs-up/down signal from the recruiter widget.
 *
 * Auth: X-Consent-Token (dev: optional, prod: required via consentTokenMiddleware)
 * No rate limit (signals are cheap, abuse is harmless).
 */

import { FeedbackRequestSchema } from '../../schemas/feedback.js';
import { consentTokenMiddleware } from '../../middleware/auth.js';
import { recordFeedback }         from '../../services/feedbackService.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function feedbackRoute(fastify) {
  fastify.post('/feedback', {
    schema: {
      body: FeedbackRequestSchema,
    },
    preHandler: [consentTokenMiddleware],
  }, async (request, reply) => {
    const { feedbackId, sessionId, signal } = request.body;

    const result = await recordFeedback({ feedbackId, sessionId, signal });

    return reply.code(200).send(result);
  });
}
