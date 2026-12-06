import { describe, it, expect } from '@jest/globals';
import { createWindowLimiter, createDailyBudget } from '../../../src/services/windowLimiter.js';

const clock = (start = Date.UTC(2026, 0, 1, 12, 0, 0)) => {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
};

describe('createWindowLimiter', () => {
  it('allows up to max per window, then reports how long to wait', () => {
    const c = clock();
    const l = createWindowLimiter({ max: 2, windowMs: 60_000, now: c.now });

    expect(l.check('a').allowed).toBe(true);
    c.advance(10_000);
    expect(l.check('a').allowed).toBe(true);

    const denied = l.check('a');
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBe(50); // the first hit expires 60s after it, 10s ago
  });

  it('frees a slot once the oldest hit leaves the window', () => {
    const c = clock();
    const l = createWindowLimiter({ max: 1, windowMs: 1000, now: c.now });
    l.check('a');
    expect(l.check('a').allowed).toBe(false);
    c.advance(1000);
    expect(l.check('a').allowed).toBe(true);
  });

  it('keeps keys independent and does not count denied requests', () => {
    const c = clock();
    const l = createWindowLimiter({ max: 1, windowMs: 1000, now: c.now });
    expect(l.check('a').allowed).toBe(true);
    expect(l.check('b').allowed).toBe(true);
    l.check('a'); l.check('a'); // denied: must not extend the lockout
    c.advance(1000);
    expect(l.check('a').allowed).toBe(true);
  });

  it('sweep drops expired keys', () => {
    const c = clock();
    const l = createWindowLimiter({ max: 1, windowMs: 1000, now: c.now });
    l.check('a'); l.check('b');
    expect(l.size()).toBe(2);
    c.advance(1000);
    l.sweep();
    expect(l.size()).toBe(0);
  });
});

describe('createDailyBudget', () => {
  it('is exhausted after max uses and reports seconds until UTC midnight', () => {
    const c = clock(Date.UTC(2026, 0, 1, 23, 0, 0));
    const b = createDailyBudget(2, c.now);
    expect(b.status().exhausted).toBe(false);
    b.record(); b.record();
    expect(b.status()).toEqual({ exhausted: true, retryAfter: 3600 });
  });

  it('resets on the next UTC day', () => {
    const c = clock(Date.UTC(2026, 0, 1, 23, 59, 0));
    const b = createDailyBudget(1, c.now);
    b.record();
    expect(b.status().exhausted).toBe(true);
    c.advance(2 * 60_000);
    expect(b.status().exhausted).toBe(false);
    expect(b.used()).toBe(0);
  });
});
