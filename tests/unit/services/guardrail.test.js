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

  it('returns passed:false and fallback for uncited answer', async () => {
    const answer = 'The candidate knows Node.js.';
    const result = await runGuardrails(answer, profile);
    expect(result.passed).toBe(false);
    expect(result.fallback).toBeDefined();
    expect(typeof result.fallback).toBe('string');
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
