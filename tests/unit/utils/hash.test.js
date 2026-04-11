/**
 * tests/unit/utils/hash.test.js
 * Unit tests for src/utils/hash.js
 */

import { describe, it, expect } from '@jest/globals';
import { sha256, shortHash, hashObject } from '../../../src/utils/hash.js';

describe('sha256()', () => {
  it('returns a 64-character hex string', () => {
    const result = sha256('hello world');
    expect(result).toHaveLength(64);
    expect(result).toMatch(/^[0-9a-f]+$/);
  });

  it('is deterministic — same input always produces same output', () => {
    const a = sha256('profile data');
    const b = sha256('profile data');
    expect(a).toBe(b);
  });

  it('produces different hashes for different inputs', () => {
    const a = sha256('profile-v1');
    const b = sha256('profile-v2');
    expect(a).not.toBe(b);
  });

  it('handles empty string', () => {
    const result = sha256('');
    expect(result).toHaveLength(64);
  });

  it('handles unicode content', () => {
    const result = sha256('名前 — Nächster');
    expect(result).toHaveLength(64);
  });
});

describe('shortHash()', () => {
  it('returns first 8 chars by default', () => {
    const full = sha256('test');
    const short = shortHash(full);
    expect(short).toHaveLength(8);
    expect(full.startsWith(short)).toBe(true);
  });

  it('returns first N chars when length is specified', () => {
    const full = sha256('test');
    const short = shortHash(full, 12);
    expect(short).toHaveLength(12);
  });
});

describe('hashObject()', () => {
  it('is deterministic with same keys in different orders', () => {
    const a = hashObject({ b: 2, a: 1 });
    const b = hashObject({ a: 1, b: 2 });
    expect(a).toBe(b);
  });

  it('produces different hash for different values', () => {
    const a = hashObject({ key: 'value1' });
    const b = hashObject({ key: 'value2' });
    expect(a).not.toBe(b);
  });

  it('returns a 64-character hex string', () => {
    const result = hashObject({ foo: 'bar', num: 42 });
    expect(result).toHaveLength(64);
  });
});
