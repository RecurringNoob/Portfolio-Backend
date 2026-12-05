/**
 * tests/integration/chat-limits.test.js
 * Abuse protection on POST /chat, exercised through the real route plugin with an injected
 * limiter and a mocked chat service.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../src/services/chatService.js', () => ({ chat: jest.fn() }));

const { chat } = await import('../../src/services/chatService.js');
const { default: chatRoute } = await import('../../src/routes/public/chat.js');
const { createChatLimiter } = await import('../../src/services/chatLimiter.js');
const { default: Fastify } = await import('fastify');
const { validatorCompiler, serializerCompiler } = await import('fastify-type-provider-zod');

const OK = (extra = {}) => ({
  reply: 'hi', sessionId: '11111111-1111-4111-8111-111111111111', sourcesUsed: [],
  sources: [], links: [], feedbackPrompt: 'Was this helpful?',
  feedbackId: '22222222-2222-4222-8222-222222222222', guardrailViolation: false, usedLlm: false, ...extra,
});

function build(limiterOpts = {}) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(chatRoute, { limiter: createChatLimiter({ ipPerMinute: 100, ...limiterOpts }) });
  return app;
}

const post = (app, body, remoteAddress = '5.5.5.5') =>
  app.inject({ method: 'POST', url: '/chat', payload: body, remoteAddress });

beforeEach(() => { chat.mockReset().mockResolvedValue(OK()); });

describe('POST /chat — per-IP limit', () => {
  it('answers 429 with a readable message and Retry-After once the limit is hit', async () => {
    const app = build({ ipPerMinute: 2 });
    expect((await post(app, { message: 'a' })).statusCode).toBe(200);
    expect((await post(app, { message: 'b' })).statusCode).toBe(200);

    const res = await post(app, { message: 'c' });
    const body = res.json();
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(body).toMatchObject({ code: 'rate_limited', reason: 'ip' });
    expect(body.error).toMatch(/wait \d+ seconds/); // the widget prints `error` verbatim
    expect(chat).toHaveBeenCalledTimes(2);          // blocked requests never reach the LLM pipeline
    await app.close();
  });

  it('is per IP', async () => {
    const app = build({ ipPerMinute: 1 });
    expect((await post(app, { message: 'a' }, '1.1.1.1')).statusCode).toBe(200);
    expect((await post(app, { message: 'a' }, '1.1.1.1')).statusCode).toBe(429);
    expect((await post(app, { message: 'a' }, '2.2.2.2')).statusCode).toBe(200);
    await app.close();
  });
});

describe('POST /chat — session and global limits', () => {
  it('caps messages per conversation', async () => {
    const app = build({ sessionPerHour: 1 });
    const sessionId = '33333333-3333-4333-8333-333333333333';
    expect((await post(app, { message: 'a', sessionId })).statusCode).toBe(200);
    const res = await post(app, { message: 'b', sessionId });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ reason: 'session' });
    await app.close();
  });

  it('caps total traffic regardless of IP', async () => {
    const app = build({ globalPerMinute: 2 });
    await post(app, { message: 'a' }, '1.1.1.1');
    await post(app, { message: 'a' }, '2.2.2.2');
    const res = await post(app, { message: 'a' }, '3.3.3.3');
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ reason: 'global' });
    await app.close();
  });
});

describe('POST /chat — daily LLM budget', () => {
  it('only messages that used the LLM consume it, and the service is told when it is spent', async () => {
    const app = build({ dailyLlmMax: 2 });

    chat.mockResolvedValue(OK({ usedLlm: false }));            // canned replies are free
    for (let i = 0; i < 5; i++) await post(app, { message: 'hi' });
    expect(chat.mock.calls.at(-1)[0].llmBudget.exhausted).toBe(false);

    chat.mockResolvedValue(OK({ usedLlm: true }));
    await post(app, { message: 'q1' });
    await post(app, { message: 'q2' });
    await post(app, { message: 'q3' });
    expect(chat.mock.calls.at(-1)[0].llmBudget).toMatchObject({ exhausted: true });
    expect(chat.mock.calls.at(-1)[0].llmBudget.retryAfter).toBeGreaterThan(0);
    await app.close();
  });

  it('turns the service\'s daily_limit error into a 429 with Retry-After', async () => {
    const app = build();
    chat.mockRejectedValue(Object.assign(new Error('The assistant has reached its daily limit.'),
      { statusCode: 429, code: 'daily_limit', retryAfter: 7200 }));
    const res = await post(app, { message: 'q' });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('7200');
    expect(res.json()).toMatchObject({ code: 'daily_limit', retryAfter: 7200 });
    expect(res.json().error).toMatch(/daily limit/);
    await app.close();
  });

  it('keeps the "session busy" 429 and gives it a code', async () => {
    const app = build();
    chat.mockRejectedValue(Object.assign(new Error('Previous request still processing.'), { statusCode: 429 }));
    const res = await post(app, { message: 'q' });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: 'Previous request still processing.', code: 'busy' });
    await app.close();
  });
});

describe('POST /chat — response shape', () => {
  it('does not leak the internal usedLlm flag', async () => {
    const app = build();
    chat.mockResolvedValue(OK({ usedLlm: true }));
    const body = (await post(app, { message: 'q' })).json();
    expect(body).not.toHaveProperty('usedLlm');
    expect(body).toMatchObject({ reply: 'hi', sources: [], links: [] });
    await app.close();
  });

  it('other errors are not turned into 429s', async () => {
    const app = build();
    chat.mockRejectedValue(Object.assign(new Error('LLM generation failed. Please try again.'), { statusCode: 500 }));
    expect((await post(app, { message: 'q' })).statusCode).toBe(500);
    await app.close();
  });
});
