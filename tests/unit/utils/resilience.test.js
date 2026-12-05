import { withTimeout, withRetry, isTransientError, TimeoutError } from '../../../src/utils/resilience.js';

const noSleep = () => Promise.resolve();

describe('withTimeout', () => {
  test('resolves with the value when fast enough', async () => {
    await expect(withTimeout(async () => 'ok', 100)).resolves.toBe('ok');
  });
  test('rejects with TimeoutError when too slow', async () => {
    await expect(withTimeout(() => new Promise(() => {}), 20)).rejects.toBeInstanceOf(TimeoutError);
  });
  test('propagates the original error', async () => {
    await expect(withTimeout(async () => { throw new Error('boom'); }, 100)).rejects.toThrow('boom');
  });
});

describe('isTransientError', () => {
  test.each([
    [{ status: 429 }, true], [{ status: 503 }, true], [{ message: 'The model is overloaded' }, true],
    [{ message: 'fetch failed' }, true], [{ message: '[503 Service Unavailable]' }, true],
    [{ status: 400 }, false], [{ status: 401 }, false], [{ message: 'API key not valid' }, false],
    [new TimeoutError(10), false],
  ])('%j -> %s', (err, expected) => {
    expect(isTransientError(err)).toBe(expected);
  });
});

describe('withRetry', () => {
  test('retries a transient failure once and succeeds', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('overloaded'), { status: 503 });
      return 'done';
    }, { sleep: noSleep });
    expect(result).toBe('done');
    expect(calls).toBe(2);
  });

  test('does not retry a non-transient failure', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw Object.assign(new Error('bad key'), { status: 401 }); }, { sleep: noSleep }))
      .rejects.toThrow('bad key');
    expect(calls).toBe(1);
  });

  test('gives up after the configured attempts', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw Object.assign(new Error('x'), { status: 503 }); }, { attempts: 3, sleep: noSleep }))
      .rejects.toThrow('x');
    expect(calls).toBe(3);
  });

  test('never retries a timeout', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new TimeoutError(5); }, { sleep: noSleep })).rejects.toBeInstanceOf(TimeoutError);
    expect(calls).toBe(1);
  });
});
