/**
 * POST /chat as Server-Sent Events: progress `stage` events, then one `result` or `error`.
 * Route plugin only, with a mocked chat service.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../src/services/chatService.js', () => ({ chat: jest.fn() }));

const { chat } = await import('../../src/services/chatService.js');
const { default: chatRoute } = await import('../../src/routes/public/chat.js');
const { createChatLimiter } = await import('../../src/services/chatLimiter.js');
const { default: Fastify } = await import('fastify');
const { validatorCompiler, serializerCompiler } = await import('fastify-type-provider-zod');

const RESULT = {
  reply: 'Hello', sessionId: '11111111-1111-4111-8111-111111111111', sourcesUsed: [], sources: [],
  links: [], feedbackPrompt: 'Was this helpful?', feedbackId: '22222222-2222-4222-8222-222222222222',
  guardrailViolation: false, sessionRestarted: false, answeredBy: 'model', suggestion: null,
};

function build(limiterOpts = {}) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // What server.js does for every response; the stream must keep these headers.
  app.addHook('onRequest', async (_req, reply) => { reply.header('Access-Control-Allow-Origin', 'https://site.example'); });
  app.register(chatRoute, { limiter: createChatLimiter({ ipPerMinute: 100, ...limiterOpts }) });
  return app;
}

const SSE = { accept: 'text/event-stream' };
const ask = (app, extra = {}) => app.inject({
  method: 'POST', url: '/chat', headers: { ...SSE, ...extra.headers }, payload: { message: 'hi', ...extra.body }, remoteAddress: '5.5.5.5',
});

/** Parses an SSE body into [{ event, data }] */
const events = (body) => body.trim().split('\n\n').filter((b) => !b.startsWith(':')).map((block) => {
  const event = /^event: (.*)$/m.exec(block)[1];
  const data  = JSON.parse(/^data: (.*)$/m.exec(block)[1]);
  return { event, data };
});

beforeEach(() => { chat.mockReset(); });

describe('POST /chat with Accept: text/event-stream', () => {
  it('streams stage events in order, then the result', async () => {
    chat.mockImplementation(async ({ onStage }) => {
      onStage('reading'); onStage('writing'); onStage('checking');
      return { ...RESULT, usedLlm: true };
    });
    const app = build();
    const res = await ask(app);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(res.headers['cache-control']).toMatch(/no-cache/);
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['access-control-allow-origin']).toBe('https://site.example'); // CORS survives hijack

    const evs = events(res.body);
    expect(evs.map((e) => e.event)).toEqual(['open', 'stage', 'stage', 'stage', 'result']);
    expect(evs.filter((e) => e.event === 'stage').map((e) => e.data.stage)).toEqual(['reading', 'writing', 'checking']);
    expect(evs.at(-1).data).toEqual(RESULT); // same body as the JSON mode, minus the internal usedLlm
    await app.close();
  });

  it('records LLM use against the daily budget just like JSON mode', async () => {
    chat.mockResolvedValue({ ...RESULT, usedLlm: true });
    const limiter = createChatLimiter({ ipPerMinute: 100, dailyLlmMax: 1 });
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
    app.register(chatRoute, { limiter });
    await ask(app);
    expect(limiter.stats().llmCallsToday).toBe(1);
    await app.close();
  });

  it('reports a pipeline 429 (session busy, daily budget) as an error event', async () => {
    chat.mockRejectedValue(Object.assign(new Error('Busy, wait a moment.'), { statusCode: 429, code: 'busy' }));
    const app = build();
    const res = await ask(app);
    expect(events(res.body).at(-1)).toEqual({ event: 'error', data: { status: 429, error: 'Busy, wait a moment.', code: 'busy' } });
    await app.close();
  });

  it('includes retryAfter for the daily limit', async () => {
    chat.mockRejectedValue(Object.assign(new Error('Daily limit.'), { statusCode: 429, code: 'daily_limit', retryAfter: 600 }));
    const app = build();
    const last = events((await ask(app)).body).at(-1);
    expect(last.data).toMatchObject({ status: 429, code: 'daily_limit', retryAfter: 600 });
    await app.close();
  });

  it('reports an unexpected failure as a generic error event, without leaking the message', async () => {
    chat.mockRejectedValue(new Error('secret internal detail'));
    const app = build();
    const res = await ask(app);
    const last = events(res.body).at(-1);
    expect(last).toEqual({ event: 'error', data: { status: 500, error: 'Something went wrong. Please try again.', code: 'server_error' } });
    expect(res.body).not.toContain('secret internal detail');
    await app.close();
  });

  it('refuses before streaming when rate limited: a normal 429 JSON response', async () => {
    chat.mockResolvedValue({ ...RESULT, usedLlm: false });
    const app = build({ ipPerMinute: 1 });
    await ask(app);
    const res = await ask(app);
    expect(res.statusCode).toBe(429);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.json()).toMatchObject({ code: 'rate_limited', reason: 'ip' });
    expect(chat).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it('refuses invalid bodies with a normal 400', async () => {
    const app = build();
    const res = await ask(app, { body: { message: '' } });
    expect(res.statusCode).toBe(400);
    expect(chat).not.toHaveBeenCalled();
    await app.close();
  });

  it('without the Accept header it is still one JSON body (and onStage is not used)', async () => {
    chat.mockResolvedValue({ ...RESULT, usedLlm: false });
    const app = build();
    const res = await app.inject({ method: 'POST', url: '/chat', payload: { message: 'hi' }, remoteAddress: '5.5.5.5' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.json()).toEqual(RESULT);
    expect(chat.mock.calls[0][0].onStage).toBeUndefined();
    await app.close();
  });
});
