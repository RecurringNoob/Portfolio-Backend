/**
 * src/routes/public/chat.js
 * POST /chat — recruiter-facing chat endpoint.
 *
 * Thin wrapper: validates the body, applies abuse limits, delegates to chatService.
 * All business logic lives in chatService.js.
 */

import { chat }               from '../../services/chatService.js';
import { ChatRequestSchema }  from '../../schemas/chat.js';
import { isColdStartPeriod }  from '../../utils/coldStart.js';
import { createChatLimiter }  from '../../services/chatLimiter.js';
import config                 from '../../config.js';

const LIMIT_MESSAGES = {
  global:  (s) => `The assistant is busy right now. Please try again in ${s} seconds.`,
  ip:      (s) => `You're sending messages a little fast. Please wait ${s} seconds and try again.`,
  session: (s) => `This conversation has reached its message limit for now. Please try again in ${Math.ceil(s / 60)} minutes, or use the contact section of the portfolio.`,
  daily:   ()  => 'The assistant has reached its daily limit. Please try again tomorrow, or use the contact section of the portfolio.',
};

function sendLimited(reply, { reason, retryAfter }) {
  reply.header('Retry-After', String(retryAfter));
  return reply.code(429).send({
    // `error` is human-readable on purpose: the frontend shows it directly.
    error: (LIMIT_MESSAGES[reason] ?? LIMIT_MESSAGES.ip)(retryAfter),
    code: 'rate_limited',
    reason,
    retryAfter,
  });
}

/**
 * @param {import('fastify').FastifyInstance} fastify
 * @param {{ limiter?: ReturnType<typeof createChatLimiter> }} [opts]  injectable for tests
 */
export default async function chatRoute(fastify, opts = {}) {
  const limiter = opts.limiter ?? createChatLimiter({
    ipPerMinute:     config.RATE_LIMIT_IP_PER_MINUTE,
    sessionPerHour:  config.RATE_LIMIT_SESSION_MAX,
    globalPerMinute: config.CHAT_GLOBAL_PER_MINUTE,
    dailyLlmMax:     config.CHAT_DAILY_LLM_LIMIT,
  });

  const sweeper = setInterval(limiter.sweep, 60_000);
  sweeper.unref();
  fastify.addHook('onClose', async () => clearInterval(sweeper));

  fastify.post('/chat', {
    schema: {
      body: ChatRequestSchema,
    },
  }, async (request, reply) => {
    // Legacy cold-start window (off by default, see utils/coldStart.js)
    if (isColdStartPeriod()) {
      return reply.code(503).send({
        error: 'Server is warming up. Please retry in a few seconds.',
      });
    }

    // Abuse limits run before any LLM work.
    const gate = limiter.check({ ip: request.ip, sessionId: request.body.sessionId ?? null });
    if (!gate.allowed) return sendLimited(reply, gate);

    try {
      const { usedLlm, ...result } = await chat({
        message:        request.body.message,
        sessionId:      request.body.sessionId ?? null,
        resetExisting:  request.body.resetExisting ?? false,
        fieldOverrides: {},
        companyContext: '',
        ip:             request.ip,
        llmBudget:      limiter.dailyStatus(),
      });

      if (usedLlm) limiter.recordLlmUse();
      return reply.code(200).send(result);
    } catch (err) {
      // 429s raised by the service: session busy (concurrency lock) or daily LLM budget spent
      if (err.statusCode === 429) {
        if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter));
        return reply.code(429).send({
          error: err.message,
          code:  err.code ?? 'busy',
          ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}),
        });
      }
      throw err;
    }
  });
}
