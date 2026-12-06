/**
 * parseJD: keyword matching, recruiter-facing wording and caching, with the LLM mocked.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

jest.unstable_mockModule('../../../src/llm-client.js', () => ({
  llm: { generate: jest.fn(), generateStream: jest.fn() },
}));

const { llm } = await import('../../../src/llm-client.js');
const { parseJD, _clearJdCache } = await import('../../../src/utils/jdParser.js');

const profile = {
  skills: ['Node.js', 'React', 'Java', 'Git', 'REST API', 'Tailwind CSS', 'Python'],
  projects: [{ tech: ['Docker'] }],
  experience: [{ tech: ['PostgreSQL'] }],
};

const extract = (required, role_type = 'Backend Engineer') =>
  llm.generate.mockResolvedValueOnce(JSON.stringify({ required, nice_to_have: [], role_type }));

// Each test gets a unique JD so cache entries never leak between them.
let n = 0;
const jd = () => `Job description number ${++n}: we need a engineer who can ship things reliably.`;

beforeEach(() => {
  _clearJdCache();
  llm.generate.mockReset();
});

describe('keyword matching', () => {
  it('treats Node.js / nodejs / "node js" as the same skill, and plurals as the same', async () => {
    extract(['nodejs', 'REST APIs', 'tailwindcss', 'postgresql', 'docker']);
    const r = await parseJD(jd(), profile);
    expect(r.matchedKeywords).toEqual(['nodejs', 'rest apis', 'tailwindcss', 'postgresql', 'docker']);
    expect(r.missingKeywords).toEqual([]);
    expect(r.atsScore).toBe(1);
  });

  it('does not match "java" with "javascript", "git" with "github", or "c" with anything containing c', async () => {
    extract(['javascript', 'github actions', 'c', 'kubernetes']);
    const r = await parseJD(jd(), profile);
    expect(r.matchedKeywords).toEqual([]);
    expect(r.missingKeywords).toEqual(['javascript', 'github actions', 'c', 'kubernetes']);
    expect(r.atsScore).toBe(0);
  });

  it('matches a skill inside a longer requirement phrase', async () => {
    extract(['experience with react and node.js']);
    const r = await parseJD(jd(), profile);
    expect(r.matchedKeywords).toHaveLength(1);
  });

  it('ignores blanks and non-strings from the model, and de-duplicates', async () => {
    extract(['React', 'react', '', '  ', 42, null]);
    const r = await parseJD(jd(), profile);
    expect(r.matchedKeywords).toEqual(['react']);
    expect(r.atsScore).toBe(1);
  });
});

describe('recommendation wording', () => {
  it('speaks about the candidate to a recruiter, never advises the candidate', async () => {
    extract(['react', 'kubernetes', 'terraform', 'go', 'rust']);
    const r = await parseJD(jd(), profile);
    expect(r.recommendation).toMatch(/^Partial match for Backend Engineer: 1 of 5 required skills appear in the profile\./);
    expect(r.recommendation).toContain('kubernetes, terraform, go');
    expect(r.recommendation).not.toMatch(/upskill|consider highlighting|strengthen the application/i);
  });

  it('uses the visitor-supplied role when given', async () => {
    extract(['react']);
    const r = await parseJD(jd(), profile, { role: 'Frontend Intern' });
    expect(r.recommendation).toContain('Strong match for Frontend Intern');
  });

  it('says so plainly when no requirements could be extracted', async () => {
    llm.generate.mockResolvedValueOnce('not json at all');
    const r = await parseJD(jd(), profile);
    expect(r.atsScore).toBe(0);
    expect(r.recommendation).toMatch(/No specific required skills were found/);
    expect(r.recommendation).not.toMatch(/Partial match/);
  });
});

describe('caching', () => {
  it('serves a repeat from the cache without calling the model, and flags it', async () => {
    extract(['react', 'kubernetes']);
    const text = jd();
    const first = await parseJD(text, profile);
    const again = await parseJD(text, profile);
    expect(first.cached).toBe(false);
    expect(again.cached).toBe(true);
    expect(llm.generate).toHaveBeenCalledTimes(1);
    expect(again.matchedKeywords).toEqual(first.matchedKeywords);
  });

  it('applies a different role to a cached analysis without a second model call', async () => {
    extract(['react']);
    const text = jd();
    await parseJD(text, profile, { role: 'A' });
    const again = await parseJD(text, profile, { role: 'B' });
    expect(again.cached).toBe(true);
    expect(again.recommendation).toContain('for B');
  });

  it('does NOT cache a failed extraction, so a retry can succeed', async () => {
    const text = jd();
    llm.generate.mockRejectedValueOnce(new Error('LLM down'));
    const failed = await parseJD(text, profile);
    expect(failed.atsScore).toBe(0);

    extract(['react']);
    const retry = await parseJD(text, profile);
    expect(retry.cached).toBe(false);
    expect(retry.atsScore).toBe(1);
    expect(llm.generate).toHaveBeenCalledTimes(2);
  });
});
