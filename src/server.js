/**
 * src/server.js
 * Fastify application entry point.
 * Registers middleware, routes, and handles graceful shutdown.
 * Phase 1: skeleton only — routes registered in Phases 2–5.
 */

import Fastify from 'fastify';
import config from './config.js';

// ── Cold Start Tracker ────────────────────────────────────────────────────
// Render free tier has ~30s cold starts. Portfolio endpoints return 503
// during this window to prevent incomplete responses reaching recruiters.
const startedAt = Date.now();

/**
 * Returns true if the server is still within the cold-start protection window.
 * @returns {boolean}
 */
export function isColdStartPeriod() {
  const elapsed = (Date.now() - startedAt) / 1000;
  return elapsed < config.COLD_START_WINDOW_SECONDS;
}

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
  // Generate a unique request ID for every request (used in structured logs)
  genReqId: () => `req-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
  requestIdLogLabel: 'reqId',
  requestIdHeader: 'x-request-id',
  // Trust Render's reverse-proxy headers for real client IP
  trustProxy: config.NODE_ENV === 'production',
});

// ── CORS ──────────────────────────────────────────────────────────────────
// Allow portfolio site to call the API from the browser.
// Configured minimally here — tighten origin in production.
server.addHook('onRequest', async (request, reply) => {
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Consent-Token');

  if (request.method === 'OPTIONS') {
    return reply.code(204).send();
  }
});

// ── Health / Config Route (always available, never protected) ─────────────
server.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));

// ── Routes registered per phase ────────────────────────────────────────────
// Phase 2: /chat (public), auth middleware, guardrails
// Phase 3: /job-match, /manifest, /feedback, /config, /student/tokens
// Phase 4: /resume
// Phase 5: /student/query, /student/skill-gap, /student/mock-interview, etc.
// Phase 6: RAG toggle

// ── Global Error Handler ──────────────────────────────────────────────────
server.setErrorHandler((error, request, reply) => {
  request.log.error({ err: error }, 'Unhandled request error');

  // Zod / validation errors from @fastify/type-provider-zod surface as 400
  if (error.statusCode === 400) {
    return reply.code(400).send({
      error: 'Validation Error',
      message: error.message,
    });
  }

  // Default: 500
  return reply.code(error.statusCode ?? 500).send({
    error: 'Internal Server Error',
    message: config.NODE_ENV === 'production' ? 'An unexpected error occurred.' : error.message,
  });
});

// ── Not Found Handler ─────────────────────────────────────────────────────
server.setNotFoundHandler((request, reply) => {
  reply.code(404).send({ error: 'Not Found', path: request.url });
});

// ── Start ─────────────────────────────────────────────────────────────────
async function start() {
  try {
    // Initialise context (XML compile + .profile.version write)
    // Dynamic import to allow server.js to be imported in tests without triggering file I/O
    const { initContext } = await import('./context.js');
    await initContext();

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

// Only call start() when this file is the entry point (not when imported by tests)
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  start();
}

export default server;
