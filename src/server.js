/**
 * src/server.js
 * Fastify application entry point.
 * Registers middleware, routes, and handles graceful shutdown.
 *
 * Phase 2: Zod type provider, sanitize hook, POST /chat
 * Phase 3: SQLite init, token auth, rate limiting, GET /config, GET /manifest,
 *          POST /job-match, POST /feedback, POST|DELETE /student/tokens, GET /admin/reload
 */

import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import config from './config.js';
import { sanitizeMiddleware } from './middleware/sanitize.js';
import { parseTrustProxy } from './utils/proxy.js';
import chatRoute      from './routes/public/chat.js';
import configRoute    from './routes/public/config.js';
import manifestRoute  from './routes/public/manifest.js';
import feedbackRoute  from './routes/public/feedback.js';
import jobMatchRoute  from './routes/public/jobMatch.js';
import tokenRoutes    from './routes/student/tokens.js';
import adminRoute     from './routes/student/admin.js';
import { startTTLCleanup } from './session.js';

// ── Fastify Instance ──────────────────────────────────────────────────────
const server = Fastify({
  logger: {
    level: config.NODE_ENV === 'test' ? 'silent' : 'info',
    ...(config.NODE_ENV === 'development'
      ? {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard' },
        },
      }
      : {}),
  },
  genReqId: () => `req-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
  requestIdLogLabel: 'reqId',
  requestIdHeader: 'x-request-id',
  trustProxy: parseTrustProxy(config.TRUST_PROXY, config.NODE_ENV === 'production'),
});

// ── Zod Schema Validation Provider ────────────────────────────────────────
// Required for route-level schema: { body: ZodSchema } to work with Fastify v5
server.setValidatorCompiler(validatorCompiler);
server.setSerializerCompiler(serializerCompiler);

// ── CORS ──────────────────────────────────────────────────────────────────
const allowedOrigins = (config.CORS_ORIGINS ?? '')
  .split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);

server.addHook('onRequest', async (request, reply) => {
  if (allowedOrigins.length === 0) {
    reply.header('Access-Control-Allow-Origin', '*');
  } else {
    // Restrict browser access to the portfolio's own origin(s). (This does not stop
    // non-browser clients; the chat limiter does that.)
    reply.header('Vary', 'Origin');
    const origin = request.headers.origin;
    if (origin && allowedOrigins.includes(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
    }
  }
  reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Consent-Token');

  if (request.method === 'OPTIONS') {
    return reply.code(204).send();
  }
});

// ── Global Injection Guard (Phase 2) ──────────────────────────────────────
// Runs BEFORE every route handler — blocks prompt injection attempts with 429
server.addHook('preHandler', sanitizeMiddleware);

// ── Routes ────────────────────────────────────────────────────────────────
// Always available — no auth, no cold-start protection
server.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));

// Phase 2: public recruiter chat
server.register(chatRoute);

// Phase 3: public portfolio API
server.register(configRoute);
server.register(manifestRoute);
server.register(feedbackRoute);
server.register(jobMatchRoute);

// Phase 3: admin token management  (prefix: /student)
server.register(tokenRoutes, { prefix: '/student' });

// Phase 3: admin utilities          (prefix: /admin)
server.register(adminRoute,  { prefix: '/admin' });

// Phase 4: /resume
// Phase 5: /student/query, /student/skill-gap, /student/mock-interview
// Phase 6: RAG toggle

// ── Global Error Handler ──────────────────────────────────────────────────
server.setErrorHandler((error, request, reply) => {
  request.log.error({ err: error }, 'Unhandled request error');

  if (error.statusCode === 400) {
    return reply.code(400).send({
      error: 'Validation Error',
      message: error.message,
      code: 'validation',
    });
  }

  const status = error.statusCode ?? 500;
  return reply.code(status).send({
    error: 'Internal Server Error',
    message: config.NODE_ENV === 'production' ? 'An unexpected error occurred.' : error.message,
    // Machine-readable, so the widget can show its own wording instead of printing `error`
    ...(status >= 500 ? { code: 'server_error' } : {}),
  });
});

// ── Not Found Handler ─────────────────────────────────────────────────────
server.setNotFoundHandler((request, reply) => {
  reply.code(404).send({ error: 'Not Found', path: request.url });
});

// ── Start ─────────────────────────────────────────────────────────────────
async function start() {
  try {
    // Dynamic import keeps file I/O (disk reads) out of module load — safe to import server in tests
    const { initContext, startProfileWatcher } = await import('./context.js');

    // Initialise Turso/LibSQL (creates tables if first boot) before accepting requests
    const { initDb } = await import('./db.js');
    await initDb();

    await initContext();
    startProfileWatcher();

    // Start session TTL eviction loop (skipped in test mode — see session.js)
    startTTLCleanup();

    await server.listen({ port: config.PORT, host: '0.0.0.0' });
    server.log.info(`🚀  Portfolio Chatbot backend listening on port ${config.PORT}`);
    server.log.info(`    Retrieval mode : ${config.RETRIEVAL_MODE}`);
    server.log.info(`    Environment    : ${config.NODE_ENV}`);
  } catch (err) {
    server.log.error(err, 'Fatal startup error');
    process.exit(1);
  }
}

// ── Graceful Shutdown ─────────────────────────────────────────────────────
const shutdown = async (signal) => {
  server.log.info(`${signal} received — shutting down gracefully`);
  await server.close();
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Only call start() when this file is the entry point
if (process.argv[1]?.endsWith('server.js')) {
  start();
}

export default server;
