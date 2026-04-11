/**
 * tests/unit/utils/text.test.js
 * Unit tests for src/utils/text.js
 */

import { describe, it, expect } from '@jest/globals';
import {
  slugify,
  countTokens,
  truncate,
  enforceCharBudget,
  enforceResumeBudgets,
  stripXmlTags,
  CHARACTER_BUDGETS,
} from '../../../src/utils/text.js';

describe('slugify()', () => {
  it('lowercases and replaces spaces with hyphens', () => {
    expect(slugify('Backend Engineer Intern')).toBe('backend-engineer-intern');
  });

  it('removes special characters', () => {
    expect(slugify('Full Stack (Node.js)')).toBe('full-stack-nodejs');
  });

  it('collapses multiple hyphens', () => {
    expect(slugify('a  b  c')).toBe('a-b-c');
  });

  it('trims leading and trailing whitespace', () => {
    expect(slugify('  hello world  ')).toBe('hello-world');
  });

  it('handles already-slugged strings', () => {
    expect(slugify('backend-engineer')).toBe('backend-engineer');
  });

  it('handles numeric characters', () => {
    expect(slugify('Node.js 22')).toBe('nodejs-22');
  });
});

describe('countTokens()', () => {
  it('returns 0 for empty or null input', () => {
    expect(countTokens('')).toBe(0);
    expect(countTokens(null)).toBe(0);
    expect(countTokens(undefined)).toBe(0);
  });

  it('estimates ~1 token per 4 chars', () => {
    // 400 chars → ~100 tokens
    const text = 'a'.repeat(400);
    expect(countTokens(text)).toBe(100);
  });

  it('rounds up fractional tokens', () => {
    expect(countTokens('abc')).toBe(1); // 3 chars → ceil(3/4) = 1
  });
});

describe('truncate()', () => {
  it('returns the original string if shorter than maxChars', () => {
    expect(truncate('hello', 100)).toBe('hello');
  });

  it('truncates to maxChars - 3 and appends ellipsis', () => {
    const result = truncate('abcdefghij', 7);
    expect(result).toBe('abcd...');
    expect(result.length).toBe(7);
  });

  it('handles null/undefined gracefully', () => {
    expect(truncate(null, 10)).toBe('');
    expect(truncate(undefined, 10)).toBe('');
  });

  it('does not truncate string equal to maxChars', () => {
    const text = 'a'.repeat(10);
    expect(truncate(text, 10)).toBe(text);
  });
});

describe('enforceCharBudget()', () => {
  it('returns empty string for null/undefined', () => {
    expect(enforceCharBudget(null, 10)).toBe('');
    expect(enforceCharBudget(undefined, 10)).toBe('');
  });

  it('hard-truncates without ellipsis', () => {
    expect(enforceCharBudget('hello world', 5)).toBe('hello');
  });

  it('does not modify strings within budget', () => {
    expect(enforceCharBudget('hi', 100)).toBe('hi');
  });
});

describe('CHARACTER_BUDGETS', () => {
  it('is frozen (immutable)', () => {
    expect(() => { CHARACTER_BUDGETS.summary = 999; }).toThrow();
  });

  it('has expected values from design document', () => {
    expect(CHARACTER_BUDGETS.summary).toBe(400);
    expect(CHARACTER_BUDGETS.skills).toBe(300);
    expect(CHARACTER_BUDGETS.perBullet).toBe(120);
    expect(CHARACTER_BUDGETS.maxBulletsPerProject).toBe(3);
    expect(CHARACTER_BUDGETS.maxBulletsPerRole).toBe(3);
  });
});

describe('enforceResumeBudgets()', () => {
  const oversized = {
    summary: 'x'.repeat(500),
    projects: [
      {
        id: 'p1',
        bullets: [
          'a'.repeat(200),
          'b'.repeat(200),
          'c'.repeat(200),
          'd-extra-bullet',
        ],
      },
    ],
    experience: [
      {
        id: 'e1',
        bullets: [
          'a'.repeat(200),
          'b'.repeat(200),
          'c'.repeat(200),
          'd-extra-bullet',
        ],
      },
    ],
  };

  it('truncates summary to 400 chars', () => {
    const result = enforceResumeBudgets(oversized);
    expect(result.summary.length).toBe(400);
  });

  it('caps project bullets at 3', () => {
    const result = enforceResumeBudgets(oversized);
    expect(result.projects[0].bullets.length).toBe(3);
  });

  it('caps experience bullets at 3', () => {
    const result = enforceResumeBudgets(oversized);
    expect(result.experience[0].bullets.length).toBe(3);
  });

  it('truncates each bullet to 120 chars', () => {
    const result = enforceResumeBudgets(oversized);
    for (const bullet of result.projects[0].bullets) {
      expect(bullet.length).toBeLessThanOrEqual(120);
    }
  });

  it('does not mutate the original input', () => {
    enforceResumeBudgets(oversized);
    expect(oversized.summary.length).toBe(500);
  });
});

describe('stripXmlTags()', () => {
  it('removes XML tags', () => {
    expect(stripXmlTags('<name>Alex</name>')).toBe('Alex');
  });

  it('handles nested tags', () => {
    const xml = '<profile><name>Alex</name><skills>Node.js</skills></profile>';
    expect(stripXmlTags(xml)).toBe('Alex Node.js');
  });

  it('returns empty string for empty input', () => {
    expect(stripXmlTags('')).toBe('');
  });
});
