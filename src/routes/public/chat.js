/**
 * src/routes/public/chat.js
 * POST /chat — recruiter-facing chat endpoint.
 *
 * Thin wrapper: validates the body, applies abuse limits, delegates to chatService.
 * All business logic lives in chatService.js.
 *
 * Two response modes on the same URL:
 *   • default                 one JSON body (curl, tests, anything simple)
 *   • Accept: text/event-stream   Server-Sent Events: `stage` events while the answer is written
 *                             and fact-checked, then one `result` (the JSON body above) or one
 *                             `error`. The guardrails need the whole answer before anything can
 *                             be shown, so only progress is streamed, never half an answer.
 * Requests refused before the pipeline starts (validation, rate limits, injection guard) are
 * always ordinary JSON responses with the right status code, in either mode.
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

const wantsStream = (request) => String(request.headers.accept ?? '').includes('text/event-stream');

/** The JSON body for an error thrown by chatService (shared by both response modes). */
function errorBody(err) {
  if (err.statusCode === 429) {
    return {
      status: 429,
      body: {
        error: err.message,
        code:  err.code ?? 'busy',
        ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}),
      },
    };
  }
  return null;
}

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

    const input = {
      message:        request.body.message,
      sessionId:      request.body.sessionId ?? null,
      resetExisting:  request.body.resetExisting ?? false,
      fieldOverrides: {},
      companyContext: '',
      ip:             request.ip,
      llmBudget:      limiter.dailyStatus(),
    };

    if (wantsStream(request)) return streamChat(request, reply, input, limiter);

    try {
      const { usedLlm, ...result } = await chat(input);

      if (usedLlm) limiter.recordLlmUse();
      return reply.code(200).send(result);
    } catch (err) {
      // 429s raised by the service: session busy (concurrency lock) or daily LLM budget spent
      const known = errorBody(err);
      if (known) {
        if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter));
        return reply.code(known.status).send(known.body);
      }
      throw err;
    }
  });
}

/**
 * Server-Sent Events variant. Headers are written by hand, so the headers Fastify already
 * collected (CORS, request id) are copied across.
 */
async function streamChat(request, reply, input, limiter) {
  reply.hijack();
  const res = reply.raw;

  res.writeHead(200, {
    ...reply.getHeaders(),
    'Content-Type':      'text/event-stream; charset=utf-8',
    'Cache-Control':     'no-cache, no-transform',
    'Connection':        'keep-alive',
    'X-Accel-Buffering': 'no', // ask proxies not to buffer the stream
  });

  let clientGone = false;
  res.on('close', () => { clientGone = true; });

  const send = (event, data) => {
    if (clientGone || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  send('open', {}); // flushes the headers right away

  try {
    const { usedLlm, ...result } = await chat({ ...input, onStage: (stage) => send('stage', { stage }) });
    if (usedLlm) limiter.recordLlmUse();
    send('result', result);
  } catch (err) {
    const known = errorBody(err);
    if (known) {
      send('error', { status: known.status, ...known.body });
    } else {
      request.log.error({ err }, 'Unhandled chat error (stream)');
      send('error', { status: 500, error: 'Something went wrong. Please try again.', code: 'server_error' });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
}
