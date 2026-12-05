import { createChatLimiter } from '../../../src/services/chatLimiter.js';

function setup(opts = {}) {
  let t = Date.UTC(2026, 0, 15, 10, 0, 0);
  const limiter = createChatLimiter({ ...opts, now: () => t });
  return { limiter, advance: (ms) => { t += ms; } };
}

describe('chatLimiter — per IP', () => {
  test('allows up to the limit, then blocks with a retryAfter', () => {
    const { limiter } = setup({ ipPerMinute: 3 });
    for (let i = 0; i < 3; i++) expect(limiter.check({ ip: '1.1.1.1' }).allowed).toBe(true);
    const r = limiter.check({ ip: '1.1.1.1' });
    expect(r).toMatchObject({ allowed: false, reason: 'ip' });
    expect(r.retryAfter).toBeGreaterThanOrEqual(1);
    expect(r.retryAfter).toBeLessThanOrEqual(60);
  });

  test('is per IP: another IP is unaffected', () => {
    const { limiter } = setup({ ipPerMinute: 1 });
    expect(limiter.check({ ip: 'a' }).allowed).toBe(true);
    expect(limiter.check({ ip: 'a' }).allowed).toBe(false);
    expect(limiter.check({ ip: 'b' }).allowed).toBe(true);
  });

  test('the window slides: allowed again after a minute', () => {
    const { limiter, advance } = setup({ ipPerMinute: 1 });
    limiter.check({ ip: 'a' });
    expect(limiter.check({ ip: 'a' }).allowed).toBe(false);
    advance(61_000);
    expect(limiter.check({ ip: 'a' }).allowed).toBe(true);
  });

  test('a rejected request is not recorded (rejections do not extend the block)', () => {
    const { limiter, advance } = setup({ ipPerMinute: 1 });
    limiter.check({ ip: 'a' });
    for (let i = 0; i < 20; i++) advance(2_000), limiter.check({ ip: 'a' });
    advance(30_000); // 70s after the only recorded hit
    expect(limiter.check({ ip: 'a' }).allowed).toBe(true);
  });
});

describe('chatLimiter — session and global', () => {
  test('per-session hourly cap', () => {
    const { limiter } = setup({ sessionPerHour: 2, ipPerMinute: 100 });
    expect(limiter.check({ ip: '1', sessionId: 's' }).allowed).toBe(true);
    expect(limiter.check({ ip: '2', sessionId: 's' }).allowed).toBe(true);
    expect(limiter.check({ ip: '3', sessionId: 's' })).toMatchObject({ allowed: false, reason: 'session' });
  });

  test('global per-minute ceiling covers distinct IPs (spoofed X-Forwarded-For)', () => {
    const { limiter } = setup({ globalPerMinute: 5, ipPerMinute: 100 });
    for (let i = 0; i < 5; i++) expect(limiter.check({ ip: `10.0.0.${i}` }).allowed).toBe(true);
    expect(limiter.check({ ip: '10.0.0.99' })).toMatchObject({ allowed: false, reason: 'global' });
  });
});

describe('chatLimiter — daily LLM budget', () => {
  test('only LLM-backed messages consume it', () => {
    const { limiter } = setup({ dailyLlmMax: 2 });
    expect(limiter.dailyStatus().exhausted).toBe(false);
    limiter.recordLlmUse();
    expect(limiter.dailyStatus().exhausted).toBe(false);
    limiter.recordLlmUse();
    const s = limiter.dailyStatus();
    expect(s.exhausted).toBe(true);
    expect(s.retryAfter).toBeGreaterThan(0);
  });

  test('resets at UTC midnight', () => {
    const { limiter, advance } = setup({ dailyLlmMax: 1 });
    limiter.recordLlmUse();
    expect(limiter.dailyStatus().exhausted).toBe(true);
    advance(14 * 3_600_000 + 1_000); // 10:00 UTC + 14h -> next day
    expect(limiter.dailyStatus().exhausted).toBe(false);
  });
});

describe('chatLimiter — memory', () => {
  test('sweep removes expired entries', () => {
    const { limiter, advance } = setup();
    limiter.check({ ip: 'a', sessionId: 's1' });
    expect(limiter.stats().trackedIps).toBe(1);
    advance(2 * 3_600_000);
    limiter.sweep();
    expect(limiter.stats()).toMatchObject({ trackedIps: 0, trackedSessions: 0, globalLastMinute: 0 });
  });

  test('tracked entries are bounded under a flood of distinct IPs', () => {
    const { limiter } = setup({ ipPerMinute: 5, globalPerMinute: 1e9 });
    for (let i = 0; i < 10_500; i++) limiter.check({ ip: `ip-${i}` });
    expect(limiter.stats().trackedIps).toBeLessThanOrEqual(10_000);
  });
});
