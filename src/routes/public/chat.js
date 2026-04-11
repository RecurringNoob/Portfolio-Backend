/**
 * src/routes/public/chat.js
 * POST /chat — recruiter-facing chat endpoint.
 *
 * Thin wrapper: validates body, checks cold-start, delegates to chatService.
 * All business logic lives in chatService.js.
 */

import { chat }               from '../../services/chatService.js';
import { ChatRequestSchema }  from '../../schemas/chat.js';
import { isColdStartPeriod }  from '../../utils/coldStart.js';
import { consentTokenMiddleware } from '../../middleware/auth.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function chatRoute(fastify) {
  fastify.post('/chat', {
    schema: {
      body: ChatRequestSchema,
    },
    preHandler: [consentTokenMiddleware],
  }, async (request, reply) => {
    // Cold-start protection window (Section 13.1)
    if (isColdStartPeriod()) {
      return reply.code(503).send({
        error: 'Server is warming up. Please retry in 30 seconds.',
      });
    }

    try {
      const result = await chat({
        message:        request.body.message,
        sessionId:      request.body.sessionId ?? null,
        resetExisting:  request.body.resetExisting ?? false,
        fieldOverrides: request.fieldOverrides ?? {},   // set by consentTokenMiddleware
        companyContext: request.companyContext  ?? '',  // set by consentTokenMiddleware
        ip:             request.ip,
      });

      return reply.code(200).send(result);
    } catch (err) {
      // Propagate 429 (concurrency lock) cleanly — Fastify error handler handles rest
      if (err.statusCode === 429) {
        return reply.code(429).send({ error: err.message });
      }
      throw err;
    }
  });
}
