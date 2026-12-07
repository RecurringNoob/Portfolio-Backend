/**
 * Anonymous /job-match limits: per-IP window and daily budget (cached repeats are free).
 * Route plugin only, with injected limiters and a mocked parser.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../src/utils/jdParser.js', () => ({ parseJD: jest.fn() }));
jest.unstable_mockModule('../../src/context.js', () => ({ getProfile: jest.fn().mockReturnValue({ name: 'A' }) }));

const { parseJD } = await import('../../src/utils/jdParser.js');
const { default: jobMatchRoute } = await import('../../src/routes/public/jobMatch.js');
const { createWindowLimiter, createDailyBudget } = await import('../../src/services/windowLimiter.js');
const { default: Fastify } = await import('fastify');
const { validatorCompiler, serializerCompiler } = await import('fastify-type-provider-zod');

const RESULT = (cached = false) => ({
  atsScore: 1, matchedKeywords: ['a'], missingKeywords: [], recommendation: 'ok', cached, jdHash: 'h',
});
const JD = 'x'.repeat(60);

function build({ ipMax = 100, dailyMax = 100 } = {}) {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const budget = createDailyBudget(dailyMax);
  app.register(jobMatchRoute, {
    limiter: createWindowLimiter({ max: ipMax, windowMs: 3_600_000 }),
    budget,
  });
  return { app, budget };
}
const post = (app, remoteAddress = '9.9.9.9') =>
  app.inject({ method: 'POST', url: '/job-match', payload: { jobDescription: JD }, remoteAddress });

beforeEach(() => { parseJD.mockReset().mockResolvedValue(RESULT()); });

describe('anonymous /job-match limits', () => {
  it('limits per IP, with a readable message, Retry-After and a machine-readable code', async () => {
    const { app } = build({ ipMax: 2 });
    expect((await post(app)).statusCode).toBe(200);
    expect((await post(app)).statusCode).toBe(200);

    const res = await post(app);
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.json()).toMatchObject({ code: 'rate_limited', reason: 'ip' });
    expect(res.json().error).toMatch(/try again in \d+ minutes/);
    expect(parseJD).toHaveBeenCalledTimes(2);

    expect((await post(app, '8.8.8.8')).statusCode).toBe(200); // per IP
    await app.close();
  });

  it('stops at the daily budget, which only uncached runs spend', async () => {
    const { app, budget } = build({ dailyMax: 2 });
    parseJD.mockResolvedValueOnce(RESULT(false)).mockResolvedValueOnce(RESULT(true)).mockResolvedValueOnce(RESULT(false));

    expect((await post(app)).statusCode).toBe(200); // uncached: 1 used
    expect((await post(app)).statusCode).toBe(200); // cached: free
    expect(budget.used()).toBe(1);
    expect((await post(app)).statusCode).toBe(200); // uncached: 2 used

    const res = await post(app);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'daily_limit', reason: 'daily' });
    expect(parseJD).toHaveBeenCalledTimes(3);
    await app.close();
  });

  it('answers 500 with a readable message when parsing fails, and does not spend the budget', async () => {
    const { app, budget } = build();
    parseJD.mockRejectedValueOnce(new Error('boom'));
    const res = await post(app);
    expect(res.statusCode).toBe(500);
    expect(budget.used()).toBe(0);
    await app.close();
  });
});
