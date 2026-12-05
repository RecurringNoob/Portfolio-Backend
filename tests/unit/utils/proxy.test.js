import { parseTrustProxy } from '../../../src/utils/proxy.js';

describe('parseTrustProxy', () => {
  test.each([
    [undefined, true, true], ['', false, false], ['true', false, true], ['TRUE', false, true],
    ['false', true, false], ['1', true, 1], ['2', false, 2], ['0', true, 0],
    ['-1', true, true], ['1.5', false, false], ['abc', true, true],
  ])('%j (fallback %s) -> %s', (value, fallback, expected) => {
    expect(parseTrustProxy(value, fallback)).toBe(expected);
  });
});
