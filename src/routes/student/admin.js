/**
 * src/routes/student/admin.js
 * Admin-only utility routes.
 *
 * GET /admin/reload — force-recompile profile.json context (without restarting server)
 *
 * Auth: Authorization: Bearer <ADMIN_API_KEY>
 * Use case: after editing profile.json on Render disk, trigger re-ingest without redeploy.
 */

import { adminAuthMiddleware } from '../../middleware/auth.js';
import { initContext, getProfileVersion } from '../../context.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function adminRoute(fastify) {
  fastify.get('/reload', {
    preHandler: [adminAuthMiddleware],
  }, async (request, reply) => {
    try {
      await initContext();
      return reply.code(200).send({
        profileVersion: getProfileVersion(),
        recompiledAt:   new Date().toISOString(),
      });
    } catch (err) {
      throw Object.assign(
        new Error('Profile recompile failed: ' + err.message),
        { statusCode: 500 },
      );
    }
  });
}
