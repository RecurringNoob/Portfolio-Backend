/**
 * tests/unit/services/guardrail.test.js
 * Unit tests for src/services/guardrailService.js
 *
 * Layer 2 LLM calls are mocked — no real Gemini API calls.
 * Uses jest.unstable_mockModule (required for ESM mocking).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

// ── Mock llm-client.js BEFORE importing guardrailService ─────────────────
jest.unstable_mockModule('../../../src/llm-client.js', () => ({
  llm: {
    generate:       jest.fn().mockResolvedValue('Yes'),
    generateStream: jest.fn().mockResolvedValue(''),
  },
}));

// ── Dynamic imports after mocking ─────────────────────────────────────────
const {
  checkRigidEntities,
  checkNumericClaims,
  checkCitations,
  runGuardrails,
  buildFallback,
  RETRYABLE_TYPES,
} = await import('../../../src/services/guardrailService.js');

const { llm } = await import('../../../src/llm-client.js');

// ── Fixture ───────────────────────────────────────────────────────────────
const profile = {
  skills:      ['Node.js', 'Redis', 'MongoDB', 'Python', 'Docker'],
  projects:    [{ id: 'proj-001', title: 'CampusChat', tech: ['Node.js', 'Socket.io', 'Redis', 'MongoDB'] }],
  experience:  [{ id: 'exp-001',  title: 'Software Engineering Intern', company: 'TechCorp', tech: ['Python', 'FastAPI', 'PostgreSQL'] }],
  achievements: ['Top 5% globally on Codeforces'],
};

// ── Layer 1 ───────────────────────────────────────────────────────────────

describe('checkRigidEntities() — Layer 1', () => {
  it('passes when all entities are in the profile', () => {
    const answer = 'Built CampusChat using Node.js and Redis [proj-001].';
    const result = checkRigidEntities(answer, profile);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it('flags the word "expert" when not in profile text', () => {
    const answer = 'The candidate is an expert in Node.js [skills].';
    const result = checkRigidEntities(answer, profile);
    const expertViolation = result.violations.find((v) => v.type === 'blocked_word');
    expect(expertViolation).toBeDefined();
    expect(expertViolation.value).toBe('expert');
  });

  it('passes when "expert" appears verbatim in the profile', () => {
    const enrichedProfile = { ...profile, skills: [...profile.skills, 'expert Python developer'] };
    const answer = 'The candidate is an expert Python developer [skills].';
    const result = checkRigidEntities(answer, enrichedProfile);
    const expertViolation = result.violations.find((v) => v.type === 'blocked_word');
    expect(expertViolation).toBeUndefined();
  });

  it('flags a skill not in the profile', () => {
    const answer = 'The candidate has experience with Kubernetes [skills].';
    const result = checkRigidEntities(answer, profile);
    const skillViolation = result.violations.find((v) => v.type === 'skill');
    expect(skillViolation).toBeDefined();
  });

  it('does not flag Node.js which is in profile skills', () => {
    const answer = 'The candidate built a backend using Node.js [proj-001].';
    const result = checkRigidEntities(answer, profile);
    const skillViolations = result.violations.filter((v) => v.type === 'skill');
    expect(skillViolations).toHaveLength(0);
  });
});

// ── Layer 2 ───────────────────────────────────────────────────────────────

describe('checkNumericClaims() — Layer 2', () => {
  beforeEach(() => {
    // Reset both the mock implementation AND the call count for each test
    llm.generate.mockClear();
    llm.generate.mockResolvedValue('Yes');
  });

  it('returns no violation when LLM confirms claim', async () => {
    const result = await checkNumericClaims('Reduced latency by 60% [proj-001].', 'some profile text');
    expect(result.violation).toBe(false);
  });

  it('returns violation when LLM denies claim', async () => {
    llm.generate.mockResolvedValue('No');
    const result = await checkNumericClaims('Reduced latency by 99% [proj-001].', 'some profile text');
    expect(result.violation).toBe(true);
    expect(result.value).toBe('99');
  });

  it('filters out 4-digit years — does not call LLM for years', async () => {
    const result = await checkNumericClaims('Intern at TechCorp in Summer 2025 [exp-001].', 'profile');
    // Year 2025 should be filtered — LLM should not be called
    expect(llm.generate).not.toHaveBeenCalled();
    expect(result.violation).toBe(false);
  });

  it('is non-fatal when LLM call fails — skips that number', async () => {
    llm.generate.mockRejectedValue(new Error('API error'));
    const result = await checkNumericClaims('Served 200+ users [proj-001].', 'profile');
    // Error should be caught, no violation returned
    expect(result.violation).toBe(false);
  });

  it('caps at MAX_NUMERIC_CHECKS LLM calls', async () => {
    const answer = 'Had 1, 2, 3, 4, 5, 6, 7 interactions [proj-001].';
    await checkNumericClaims(answer, 'profile text');
    // Should be called at most 5 times (MAX_NUMERIC_CHECKS)
    expect(llm.generate.mock.calls.length).toBeLessThanOrEqual(5);
  });
});

// ── Layer 3 ───────────────────────────────────────────────────────────────

describe('checkCitations() — Layer 3', () => {
  it('returns violation when no citations present', () => {
    const result = checkCitations('The candidate knows Node.js.', profile);
    expect(result.violation).toBe(true);
    expect(result.reason).toBe('no_citation');
  });

  it('passes when valid citation is present', () => {
    const result = checkCitations('Built CampusChat [proj-001].', profile);
    expect(result.violation).toBe(false);
  });

  it('returns violation for invalid citation ID', () => {
    const result = checkCitations('See [proj-999] for details.', profile);
    expect(result.violation).toBe(true);
    expect(result.reason).toBe('invalid_citation');
    expect(result.values).toContain('proj-999');
  });

  it('accepts achievement, basic_info, and skills as valid citation IDs', () => {
    expect(checkCitations('Top 5% [achievement].', profile).violation).toBe(false);
    expect(checkCitations('See name [basic_info].', profile).violation).toBe(false);
    expect(checkCitations('Python [skills].', profile).violation).toBe(false);
  });

  it('accepts exp-001 as a valid citation ID', () => {
    const result = checkCitations('At TechCorp [exp-001].', profile);
    expect(result.violation).toBe(false);
  });
});

// ── Orchestrator ──────────────────────────────────────────────────────────

describe('runGuardrails()', () => {
  beforeEach(() => {
    llm.generate.mockClear();
    llm.generate.mockResolvedValue('Yes');
  });

  it('returns passed:true for a well-formed, cited answer', async () => {
    const answer = 'Alex built CampusChat using Node.js and Redis, reducing latency by 60% [proj-001].';
    const result = await runGuardrails(answer, profile);
    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.fallback).toBeNull();
  });

  it('treats a missing citation as SOFT: answer passes, violation is reported', async () => {
    const answer = 'The candidate knows Node.js.';
    const result = await runGuardrails(answer, profile);
    expect(result.passed).toBe(true);
    expect(result.fallback).toBeNull();
    expect(result.softViolations).toEqual([expect.objectContaining({ type: 'no_citation' })]);
  });

  it('still hard-fails an invalid citation id', async () => {
    const result = await runGuardrails('Alex built CampusChat [proj-999].', profile);
    expect(result.passed).toBe(false);
    expect(result.violations[0].type).toBe('invalid_citation');
  });

  it('includes layer1, layer2, layer3 in result', async () => {
    const answer = 'Alex built CampusChat [proj-001].';
    const result = await runGuardrails(answer, profile);
    expect(result).toHaveProperty('layer1');
    expect(result).toHaveProperty('layer2');
    expect(result).toHaveProperty('layer3');
  });

  it('skips Layer 2 when Layer 1 has violations (avoids wasting LLM calls)', async () => {
    const callsBefore = llm.generate.mock.calls.length;
    // Answer with "expert" triggers Layer 1 violation
    await runGuardrails('The candidate is an expert in Java [skills].', profile);
    const callsAfter = llm.generate.mock.calls.length;
    // Layer 2 should NOT have been invoked (0 additional generate calls)
    expect(callsAfter - callsBefore).toBe(0);
  });

  it('never throws — returns safe result even on LLM error', async () => {
    llm.generate.mockRejectedValue(new Error('Gemini outage'));
    await expect(runGuardrails('Python experience [skills].', profile)).resolves.toBeDefined();
  });
});


// ─────────────────────────────────────────────────────────────────────────
// Layer 2 rewrite: deterministic first, full profile, parallel, robust verdicts
// ─────────────────────────────────────────────────────────────────────────
describe('checkNumericClaims — deterministic first', () => {
  const bigProfile = {
    name: 'Alex Johnson',
    education: { gpa: 8.27 },
    projects: [{ id: 'proj-001', title: 'A', description: 'x'.repeat(4000) }],
    experience: [{ id: 'exp-001', company: 'Acme', title: 'Intern', duration: '6 Months' }],
    achievements: ['Mentored 50+ juniors', 'Led a 20-person team'],
  };
  const text = JSON.stringify(bigProfile); // > 4000 chars: the old verifier saw only the first 3000

  beforeEach(() => { llm.generate.mockReset(); llm.generate.mockResolvedValue('Yes'); });

  it('makes NO LLM call for numbers that appear in the profile (even past char 3000)', async () => {
    const r = await checkNumericClaims('Mentored 50+ juniors, led a 20-person team and interned for 6 months [exp-001].', text);
    expect(r.violation).toBe(false);
    expect(llm.generate).not.toHaveBeenCalled();
  });

  it('accepts derived counts and rounded figures', async () => {
    const r = await checkNumericClaims('Scored 8.3 CGPA and has 1 project [proj-001].', text);
    expect(r.violation).toBe(false);
    expect(llm.generate).not.toHaveBeenCalled();
  });

  it('ignores numbered-list markers', async () => {
    const r = await checkNumericClaims('Projects:\n1. Alpha [proj-001]\n2. Beta [proj-001]\n', text);
    expect(llm.generate).not.toHaveBeenCalled();
    expect(r.violation).toBe(false);
  });

  it('does not treat "decreased"/"market" as month names (old substring bug)', async () => {
    llm.generate.mockResolvedValue('No');
    const r = await checkNumericClaims('Decreased load time by 73 ms in a crowded market [proj-001].', text);
    expect(llm.generate).toHaveBeenCalled();
    expect(r.violation).toBe(true);
    expect(r.value).toBe('73');
  });

  it('verifies unresolved numbers in PARALLEL with the FULL profile text', async () => {
    const started = [];
    llm.generate.mockImplementation(async ({ prompt }) => {
      started.push(prompt.length);
      await new Promise((r) => setTimeout(r, 40));
      return 'Yes';
    });
    const t0 = Date.now();
    const r = await checkNumericClaims('Saved 11 hours, 22 dollars and 33 clicks [proj-001].', text);
    expect(r.violation).toBe(false);
    expect(started).toHaveLength(3);
    expect(Date.now() - t0).toBeLessThan(100); // sequential would be >= 120ms
    expect(Math.min(...started)).toBeGreaterThan(4000); // not truncated to 3000 chars
  });

  it('accepts "Yes." and "yes" (punctuation/case) from the verifier', async () => {
    llm.generate.mockResolvedValue('Yes.');
    expect((await checkNumericClaims('Cut costs by 77 percent [proj-001].', text)).violation).toBe(false);
    llm.generate.mockResolvedValue('yes');
    expect((await checkNumericClaims('Cut costs by 77 percent [proj-001].', text)).violation).toBe(false);
  });
});

describe('fallbacks never echo the rejected answer', () => {
  const p = { name: 'Alex Johnson' };
  it.each([
    [{ type: 'skill', value: 'kubernetes' }, 'He has deep Kubernetes experience [exp-001]. More text.'],
    [{ type: 'numeric', value: '99' }, 'He improved performance by 99% [proj-001]. More text.'],
    [{ type: 'company', value: 'Globex' }, 'He worked at Globex [exp-001].'],
  ])('%j', (violation, original) => {
    const out = buildFallback(violation, original, p);
    expect(out).not.toMatch(/deep Kubernetes experience|99%|worked at Globex/);
    expect(out).toContain('Alex');
    expect(out).not.toMatch(/strong technical skills/); // the old promotional filler
  });
});

describe('runGuardrails retry policy', () => {
  it('only content violations are retryable; citation/word fixes are deterministic', () => {
    expect([...RETRYABLE_TYPES].sort()).toEqual(['company', 'numeric', 'skill', 'title']);
  });
});


describe('buildFallback — invalid citations are really stripped', () => {
  it('replaces unknown ids reported by runGuardrails (stored under `value`)', async () => {
    const result = await runGuardrails('Alex built CampusChat [proj-999] with Node.js [proj-001].', profile);
    expect(result.violations[0]).toMatchObject({ type: 'invalid_citation', value: ['proj-999'] });
    expect(result.fallback).toBe('Alex built CampusChat [profile] with Node.js [proj-001].');
  });

  it('also accepts the older `values` shape', () => {
    const out = buildFallback({ type: 'invalid_citation', values: ['proj-999'] }, 'x [proj-999] y', profile);
    expect(out).toBe('x [profile] y');
  });
});

describe('Markdown emphasis around project names', () => {
  const profile = { projects: [{ id: 'proj-009', title: 'College Management System', tech: ['React'] }] };

  it('does not read a bolded project name as an unknown company', () => {
    const { passed } = checkRigidEntities('**College Management System** uses React [proj-009].', profile);
    expect(passed).toBe(true);
  });
});
