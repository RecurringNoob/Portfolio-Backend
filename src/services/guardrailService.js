/**
 * src/services/guardrailService.js
 * ─────────────────────────────────────────────────────────────────────────
 * 3-layer guardrail system (Design Document Section 8).
 *
 * Layer 1 — Deterministic entity check (no LLM, <5ms)
 *   • Company names, job titles, skills — verified against profile
 *   • Blocked word "expert" unless it appears verbatim in profile
 *   • Supplemented with direct substring scan for entities compromise may miss
 *
 * Layer 2 — Numeric semantic verifier (1 LLM call per number, capped at 5)
 *   • Extracts numbers, filters dates, verifies each against profile text
 *   • Uses MODELS.AUXILIARY (Gemini 1.5 Flash) at temperature 0.0
 *   • Layer 2 only runs if Layer 1 passed (avoids double cost on obvious failures)
 *
 * Layer 3 — Citation enforcement (deterministic, <1ms)
 *   • Checks that citation IDs exist in the profile
 *   • Returns violation if no citations present at all
 *
 * Orchestrator: runGuardrails()
 *   • Runs all 3 layers
 *   • Returns { passed, violations, fallback }
 *   • Never throws — always returns a safe result
 */

import nlp from 'compromise';
import { llm }    from '../llm-client.js';
import { MODELS } from '../config.js';
import { claimVerifierPrompt } from '../prompts.js';

// ── Constants ─────────────────────────────────────────────────────────────
const MAX_NUMERIC_CHECKS = 5; // cap LLM calls in Layer 2 per response

// Year-like prefixes that indicate a date context
const DATE_YEAR_RE = /^(19|20)\d{2}$/;

// Known tech stack terms to scan for (regex-based complement to NLP extraction)
const TECH_SCAN_RE = /\b(node\.?js|react|next\.?js|vue|angular|python|docker|kubernetes|k8s|redis|mongodb|mysql|postgresql|socket\.io|fastapi|flask|django|oauth|typescript|golang|java|kotlin|swift|aws|gcp|azure|graphql|rest|grpc|rabbitmq|kafka|elasticsearch|spring\s*boot)\b/gi;

// ── Layer 1 — Deterministic Entity Check ─────────────────────────────────

/**
 * @param {string} answer
 * @param {object} profile
 * @returns {{ violations: Array<{type:string, value:string, layer:1}>, passed:boolean }}
 */
export function checkRigidEntities(answer, profile) {
  const violations = [];
  const profileText = JSON.stringify(profile).toLowerCase();
  const answerLower = answer.toLowerCase();

  // Build allowlists from the profile
  const allowedCompanies = new Set(
    (profile.experience ?? []).map((e) => e.company.toLowerCase().trim()),
  );
  const allowedTitles = new Set(
    (profile.experience ?? []).map((e) => e.title.toLowerCase().trim()),
  );
  const allowedSkills = new Set([
    ...(profile.skills ?? []).map((s) => s.toLowerCase()),
    ...(profile.projects ?? []).flatMap((p) => (p.tech ?? []).map((t) => t.toLowerCase())),
    ...(profile.experience ?? []).flatMap((e) => (e.tech ?? []).map((t) => t.toLowerCase())),
  ]);

  // ── Company names ──────────────────────────────────────────────────────
  const doc = nlp(answer);
  const mentionedOrgs = doc.organizations().out('array');

  for (const org of mentionedOrgs) {
    const orgLower = org.toLowerCase().trim();
    if (orgLower.length < 2) continue;

    const inAllowlist = [...allowedCompanies].some(
      (c) => c.includes(orgLower) || orgLower.includes(c),
    );
    if (!inAllowlist && !profileText.includes(orgLower)) {
      violations.push({ type: 'company', value: org, layer: 1 });
    }
  }

  // ── Title-like phrases (NLP + direct scan) ─────────────────────────────
  const titlePattern = /\b\w+\s+(Intern|Engineer|Developer|Manager|Lead|Director|Analyst|Architect)\b/gi;
  const titleMatches = [...(answer.match(titlePattern) ?? [])];

  for (const title of titleMatches) {
    const titleLower = title.toLowerCase().trim();
    if (titleLower.length < 6) continue;

    const inAllowlist = [...allowedTitles].some(
      (t) => t.split(' ')[0] === titleLower.split(' ')[0],
    );
    if (!inAllowlist && !profileText.includes(titleLower.split(' ')[0])) {
      violations.push({ type: 'title', value: title, layer: 1 });
    }
  }

  // ── Tech skills (regex scan — more reliable than NLP for tech names) ───
  const mentionedSkills = [...new Set(
    [...(answer.matchAll(TECH_SCAN_RE))].map((m) => m[0].toLowerCase().replace(/\s+/g, '')),
  )];

  for (const skill of mentionedSkills) {
    // Normalise for comparison (remove dots, spaces)
    const normalized = skill.replace(/[.\s-]/g, '');
    const inAllowlist = [...allowedSkills].some(
      (s) => s.replace(/[.\s-]/g, '').includes(normalized) ||
               normalized.includes(s.replace(/[.\s-]/g, '')),
    );
    if (!inAllowlist && !profileText.includes(skill)) {
      violations.push({ type: 'skill', value: skill, layer: 1 });
    }
  }

  // ── Blocked word: "expert" ─────────────────────────────────────────────
  if (/\bexpert\b/i.test(answer) && !/\bexpert\b/i.test(profileText)) {
    violations.push({ type: 'blocked_word', value: 'expert', layer: 1 });
  }

  return { violations, passed: violations.length === 0 };
}

// ── Layer 2 — Numeric Claim Verifier ─────────────────────────────────────

/**
 * Extracts all numbers from text, deduplicates.
 * Strips citation brackets first so IDs like "001" in "[exp-001]" are never extracted.
 * @param {string} text
 * @returns {string[]}
 */
function extractNumbers(text) {
  // Remove citation tags before scanning (e.g. [proj-001], [exp-001], [achievement])
  const stripped = text.replace(/\[[^\]]+\]/g, '');
  const matches  = stripped.match(/\b\d+(?:\.\d+)?%?\b/g) ?? [];
  return [...new Set(matches)];
}

/**
 * Returns true if a number appears in a date-like context.
 * Avoids sending year numbers (2023, 2025) to the claim verifier.
 */
function isLikelyDate(num, text) {
  if (DATE_YEAR_RE.test(num)) return true;

  // Check surrounding text for month/quarter references
  const idx = text.indexOf(num);
  const surrounding = text.slice(Math.max(0, idx - 25), idx + 25).toLowerCase();
  const dateHints = ['q1', 'q2', 'q3', 'q4', 'summer', 'winter', 'spring', 'fall',
    'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  return dateHints.some((h) => surrounding.includes(h));
}

/**
 * @param {string} answer       - LLM response
 * @param {string} profileText  - Stringified profile JSON
 * @returns {Promise<{ violation:boolean, value:string|null, layer:2 }>}
 */
export async function checkNumericClaims(answer, profileText) {
  const allNumbers = extractNumbers(answer);
  const toCheck = allNumbers
    .filter((n) => !isLikelyDate(n, answer))
    .slice(0, MAX_NUMERIC_CHECKS);

  for (const num of toCheck) {
    try {
      const verdict = await llm.generate({
        model:       MODELS.AUXILIARY,
        prompt:      claimVerifierPrompt(num, profileText),
        temperature: 0.0,
        maxTokens:   5,
      });

      if (verdict.trim() !== 'Yes') {
        return { violation: true, value: num, layer: 2 };
      }
    } catch (err) {
      // Non-fatal — log and skip this number
      console.warn(`[guardrail] Layer 2 check failed for "${num}":`, err.message);
    }
  }

  return { violation: false, value: null, layer: 2 };
}

// ── Layer 3 — Citation Enforcement ───────────────────────────────────────

const CITATION_RE = /\[([a-z]+-\d+|achievement|basic_info|skills)\]/g;

/**
 * @param {string} answer
 * @param {object} profile
 * @returns {{ violation:boolean, reason:string|null, values:string[]|null }}
 */
export function checkCitations(answer, profile) {
  const citations = [...answer.matchAll(CITATION_RE)].map((m) => m[1]);

  if (citations.length === 0) {
    return { violation: true, reason: 'no_citation', values: null };
  }

  const validIds = new Set([
    ...(profile.projects    ?? []).map((p) => p.id),
    ...(profile.experience  ?? []).map((e) => e.id),
    'achievement',
    'basic_info',
    'skills',
  ]);

  const invalid = citations.filter((c) => !validIds.has(c));
  if (invalid.length > 0) {
    return { violation: true, reason: 'invalid_citation', values: invalid };
  }

  return { violation: false, reason: null, values: citations };
}

// ── Orchestrator ──────────────────────────────────────────────────────────

/**
 * Runs all 3 guardrail layers on a recruiter-facing LLM response.
 * Never throws — always returns a structured result.
 *
 * @param {string} answer
 * @param {object} profile
 * @returns {Promise<{
 *   passed:     boolean,
 *   violations: Array<{type:string, value:*,    layer:number}>,
 *   layer1:     object,
 *   layer2:     object,
 *   layer3:     object,
 *   fallback:   string|null
 * }>}
 */
export async function runGuardrails(answer, profile) {
  const profileText = JSON.stringify(profile);

  // Layer 1: synchronous — always runs
  const layer1 = checkRigidEntities(answer, profile);

  // Layer 2: async — only runs if Layer 1 passed (avoids wasting LLM calls on obvious failures)
  const layer2 = layer1.passed
    ? await checkNumericClaims(answer, profileText)
    : { violation: false, value: null, layer: 2 };

  // Layer 3: synchronous — always runs
  const layer3 = checkCitations(answer, profile);

  const allViolations = [
    ...layer1.violations,
    ...(layer2.violation ? [{ type: 'numeric',          value: layer2.value,  layer: 2 }] : []),
    ...(layer3.violation ? [{ type: layer3.reason ?? '', value: layer3.values, layer: 3 }] : []),
  ];

  const passed   = allViolations.length === 0;
  const fallback = passed ? null : _buildFallback(allViolations[0], answer);

  return { passed, violations: allViolations, layer1, layer2, layer3, fallback };
}

// ── Fallback Builder ──────────────────────────────────────────────────────

/**
 * Builds a graceful fallback response for the first violation (Section 8.5).
 * @private
 */
function _buildFallback(violation, originalAnswer) {
  const firstSentence = originalAnswer.split(/[.!?]/)[0]?.trim() ?? '';

  switch (violation.type) {
    case 'company':
    case 'title':
      return "The candidate's profile doesn't specify that detail. " +
             "Based on their verified experience, they bring strong technical skills to relevant roles.";

    case 'skill':
      return `The candidate's profile doesn't explicitly list ${violation.value} as a skill. ` +
             `${firstSentence}.`;

    case 'blocked_word':
      // Replace "expert" with "experienced" inline
      return originalAnswer.replace(/\bexpert\b/gi, 'experienced');

    case 'numeric':
      return "The candidate's profile doesn't specify that exact figure. " +
             `${firstSentence}.`;

    case 'no_citation':
      // Append a generic source note
      return `${originalAnswer} (Source: candidate's verified profile.)`;

    case 'invalid_citation':
      // Strip invalid citation IDs
      if (violation.values?.length) {
        const badIds = violation.values.join('|');
        return originalAnswer.replace(new RegExp(`\\[(${badIds})\\]`, 'g'), '[profile]');
      }
      return originalAnswer;

    default:
      return "The candidate's profile doesn't support that specific claim. " +
             "Please refer to the verified profile data.";
  }
}
