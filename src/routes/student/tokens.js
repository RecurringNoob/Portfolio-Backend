/**
 * src/routes/student/tokens.js
 * Admin-only token CRUD.
 *
 * POST   /student/tokens          — issue a new consent token
 * DELETE /student/tokens/:tokenId — revoke a token
 * GET    /student/tokens          — list active tokens
 *
 * Auth: Authorization: Bearer <ADMIN_API_KEY>
 */

import { CreateTokenSchema } from '../../schemas/token.js';
import { adminAuthMiddleware } from '../../middleware/auth.js';
import {
  issueToken,
  revokeToken,
  listTokens,
} from '../../services/tokenService.js';

/**
 * @param {import('fastify').FastifyInstance} fastify
 */
export default async function tokenRoutes(fastify) {
  // POST /student/tokens — issue a new token
  fastify.post('/tokens', {
    schema: {
      body: CreateTokenSchema,
    },
    preHandler: [adminAuthMiddleware],
  }, async (request, reply) => {
    const token = await issueToken(request.body);
    return reply.code(201).send(token);
  });

  // DELETE /student/tokens/:tokenId — revoke
  fastify.delete('/tokens/:tokenId', {
    preHandler: [adminAuthMiddleware],
  }, async (request, reply) => {
    try {
      await revokeToken(request.params.tokenId);
      return reply.code(204).send();
    } catch (err) {
      return reply.code(err.statusCode ?? 500).send({ error: err.message });
    }
  });

  // GET /student/tokens — list all active tokens
  fastify.get('/tokens', {
    preHandler: [adminAuthMiddleware],
  }, async (request, reply) => {
    return reply.code(200).send(await listTokens());
  });
}
