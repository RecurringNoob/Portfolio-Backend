/**
 * src/routes/public/manifest.js
 * GET /manifest — returns a cacheable profile manifest for CDN pre-warming.
 *
 * No auth. Sets Cache-Control: public, max-age=86400 (24h CDN cache).
 * Used by the frontend widget to detect profile version changes.
 */

import { getProfile, getProfileVersion } from '../../context.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function manifestRoute(fastify) {
  fastify.get('/manifest', async (request, reply) => {
    const profile = getProfile();
    const version = getProfileVersion();

    reply.header('Cache-Control', 'public, max-age=86400');

    return reply.send({
      profileVersion: version,
      name:           profile.name    ?? '',
      skills:         profile.skills  ?? [],
      projectCount:   (profile.projects ?? []).length,
      lastUpdated:    new Date().toISOString(),
    });
  });
}
