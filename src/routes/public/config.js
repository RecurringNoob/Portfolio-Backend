/**
 * src/routes/public/config.js
 * GET /config — returns portfolio chatbot configuration for the frontend widget.
 *
 * No auth, no cold-start protection.
 * Data comes directly from profile.json — no LLM calls.
 */

import { getProfile } from '../../context.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function configRoute(fastify) {
  fastify.get('/config', async (request, reply) => {
    const profile = getProfile();

    return reply.send({
      name:     profile.name     ?? 'Portfolio',
      headline: profile.headline ?? '',
      greeting: `Hi! I'm here to answer your questions about ${profile.name ?? 'this candidate'}.`,
      theme:    { primaryColor: '#6366f1' },
    });
  });
}
