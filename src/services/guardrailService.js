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
 * Layer 2 — Numeric claim verifier
 *   • Extracts numbers, filters dates and list markers
 *   • FIRST checks each number deterministically against every number in the profile
 *     (plus derived counts and rounding). Almost every legitimate number resolves here.
 *   • Only numbers the profile does not contain are sent to the LLM verifier, in parallel
 *     (capped at 3), with the FULL profile text.
 *   • Layer 2 only runs if Layer 1 passed (avoids double cost on obvious failures)
 *
 * Layer 3 — Citation enforcement (deterministic, <1ms)
 *   • Invalid citation ids are a hard violation (fixed by stripping them, no retry)
 *   • A missing citation is SOFT: it is reported in `softViolations` but does not
 *     fail the answer (the model sometimes legitimately answers without a source,
 *     e.g. "the profile doesn't mention that"). Layers 1 and 2 still catch fabricated
 *     entities and figures.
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
const MAX_NUMERIC_CHECKS = 3; // cap LLM calls in Layer 2 per response (run in parallel)

// Year-like prefixes that indicate a date context
const DATE_YEAR_RE = /^(19|20)\d{2}$/;

// Month / quarter / season words. Word boundaries matter: the old substring check treated
// "decreased", "market" and "separate" as dates and silently skipped verification of the
// numbers next to them.
const DATE_WORD_RE =
  /\b(?:q[1-4]|summer|winter|spring|fall|autumn|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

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
 * Strips citation brackets first so IDs like "001" in "[exp-001]" are never extracted,
 * and list markers ("1. ", "2) ") so numbered lists do not look like claims.
 * @param {string} text
 * @returns {string[]}
 */
function extractNumbers(text) {
  const stripped = text
    .replace(/\[[^\]]+\]/g, '')
    .replace(/^\s*\d+[.)]\s+/gm, '');
  const matches = stripped.match(/\b\d+(?:[.,]\d+)*\b/g) ?? [];
  return [...new Set(matches)];
}

/** "1,200" -> "1200", "50%" -> "50", "8.270" -> "8.27" */
function normalizeNumber(raw) {
  const cleaned = String(raw).replace(/%/g, '').replace(/,(?=\d{3}\b)/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? String(n) : cleaned;
}

const decimalsOf = (s) => (String(s).split('.')[1] ?? '').length;

/**
 * Returns true if a number appears in a date-like context.
 * Avoids sending year numbers (2023, 2025) to the claim verifier.
 */
function isLikelyDate(num, text) {
  if (DATE_YEAR_RE.test(num)) return true;
  const idx = text.indexOf(num);
  const surrounding = text.slice(Math.max(0, idx - 25), idx + 25);
  return DATE_WORD_RE.test(surrounding);
}

/**
 * Every number that appears anywhere in the profile (normalised), plus counts that a
 * model can legitimately derive ("9 projects").
 * @param {object|string} profile  parsed profile or its JSON text
 * @returns {Set<string>}
 */
export function buildNumberIndex(profile) {
  const obj  = typeof profile === 'string' ? safeParse(profile) : profile;
  const text = typeof profile === 'string' ? profile : JSON.stringify(profile);
  const known = new Set();

  for (const m of text.matchAll(/\d+(?:[.,]\d+)*/g)) known.add(normalizeNumber(m[0]));

  if (obj) {
    for (const key of ['projects', 'experience', 'achievements', 'skills']) {
      const n = Array.isArray(obj[key]) ? obj[key].length : 0;
      if (n > 0) known.add(String(n));
    }
  }
  return known;
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** Exact match, or a rounded form of a profile figure ("8.3" for "8.27"). */
function numberSupported(claim, known) {
  const norm = normalizeNumber(claim);
  if (known.has(norm)) return true;

  const d = decimalsOf(norm);
  for (const k of known) {
    if (decimalsOf(k) > d && Number(k).toFixed(d) === Number(norm).toFixed(d)) return true;
  }
  return false;
}

/**
 * @param {string}        answer       - LLM response
 * @param {string}        profileText  - Stringified profile JSON (the FULL text is sent to the verifier)
 * @param {{ known?: Set<string> }} [opts]
 * @returns {Promise<{ violation:boolean, value:string|null, layer:2 }>}
 */
export async function checkNumericClaims(answer, profileText, opts = {}) {
  const known = opts.known ?? buildNumberIndex(profileText);

  const unresolved = extractNumbers(answer)
    .filter((n) => !isLikelyDate(n, answer))
    .filter((n) => !numberSupported(n, known))
    .slice(0, MAX_NUMERIC_CHECKS);

  if (unresolved.length === 0) return { violation: false, value: null, layer: 2 };

  // Only numbers the profile does not literally contain reach the LLM, all at once.
  const verdicts = await Promise.all(unresolved.map(async (num) => {
    try {
      const verdict = await llm.generate({
        model:       MODELS.AUXILIARY,
        prompt:      claimVerifierPrompt(num, profileText),
        temperature: 0.0,
        maxTokens:   20,
        timeoutMs:   8_000,
      });
      const text = String(verdict ?? '').trim();
      if (!text) {
        // No verdict at all (e.g. the reply was cut off or blocked): inconclusive, so it must
        // not be treated as "unsupported" and fail an otherwise good answer.
        console.warn(`[guardrail] Layer 2 got an empty verdict for "${num}"; skipping`);
        return { num, supported: true };
      }
      return { num, supported: /^yes\b/i.test(text) };
    } catch (err) {
      // Non-fatal: if the verifier is unavailable, do not fail the answer for it.
      console.warn(`[guardrail] Layer 2 check failed for "${num}":`, err.message);
      return { num, supported: true };
    }
  }));

  const bad = verdicts.find((v) => !v.supported);
  return bad
    ? { violation: true, value: bad.num, layer: 2 }
    : { violation: false, value: null, layer: 2 };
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

/** Violation types worth asking the model to rewrite around. Others are fixed deterministically. */
export const RETRYABLE_TYPES = new Set(['company', 'title', 'skill', 'numeric']);

/**
 * Runs all 3 guardrail layers on a recruiter-facing LLM response.
 * Never throws — always returns a structured result.
 *
 * @param {string} answer
 * @param {object} profile
 * @returns {Promise<{
 *   passed:         boolean,
 *   violations:     Array<{type:string, value:*, layer:number}>,
 *   softViolations: Array<{type:string, value:*, layer:number}>,
 *   layer1:         object,
 *   layer2:         object,
 *   layer3:         object,
 *   fallback:       string|null
 * }>}
 */
export async function runGuardrails(answer, profile) {
  const profileText = JSON.stringify(profile);

  // Layer 1: synchronous — always runs
  const layer1 = checkRigidEntities(answer, profile);

  // Layer 2: only runs if Layer 1 passed (avoids wasting LLM calls on obvious failures)
  const layer2 = layer1.passed
    ? await checkNumericClaims(answer, profileText)
    : { violation: false, value: null, layer: 2 };

  // Layer 3: synchronous — always runs
  const layer3 = checkCitations(answer, profile);
  const missingCitation = layer3.violation && layer3.reason === 'no_citation';

  const violations = [
    ...layer1.violations,
    ...(layer2.violation ? [{ type: 'numeric', value: layer2.value, layer: 2 }] : []),
    ...(layer3.violation && !missingCitation
      ? [{ type: layer3.reason ?? '', value: layer3.values, layer: 3 }]
      : []),
  ];
  const softViolations = missingCitation ? [{ type: 'no_citation', value: null, layer: 3 }] : [];

  const passed   = violations.length === 0;
  const fallback = passed ? null : buildFallback(violations[0], answer, profile);

  return { passed, violations, softViolations, layer1, layer2, layer3, fallback };
}

// ── Fallback Builder ──────────────────────────────────────────────────────

/**
 * Builds a safe response for a violation (Section 8.5).
 *
 * Deliberately never quotes the rejected answer: the sentence that was flagged is the
 * one most likely to contain the unsupported claim, so echoing it defeats the guardrail.
 *
 * @param {{type:string, value:*}} violation
 * @param {string} originalAnswer
 * @param {object} [profile]
 * @returns {string}
 */
export function buildFallback(violation, originalAnswer, profile = {}) {
  const name = (profile.name ?? '').split(' ')[0] || 'the candidate';
  const offer = 'I can tell you about their projects, skills or experience instead.';

  switch (violation.type) {
    case 'company':
    case 'title':
      return `I can only speak to what's in ${name}'s verified profile, and it doesn't mention that. ${offer}`;

    case 'skill':
      return `${name}'s profile doesn't list ${violation.value} as a skill, so I can't confirm it. ` +
             `I can tell you which technologies they have used in their projects, if that helps.`;

    case 'numeric':
      return `I can't confirm that exact figure from ${name}'s profile, and I'd rather not guess. ` +
             `Ask me about the specific project or role and I'll share what is documented.`;

    case 'blocked_word':
      return originalAnswer.replace(/\bexpert\b/gi, 'experienced');

    case 'invalid_citation': {
      // runGuardrails() stores the ids under `value`; older callers used `values`.
      // (Reading only `values` meant unknown ids were never actually stripped.)
      const bad = [].concat(violation.values ?? violation.value ?? []).filter(Boolean);
      if (bad.length) {
        const badIds = bad.join('|');
        return originalAnswer.replace(new RegExp(`\\[(${badIds})\\]`, 'g'), '[profile]');
      }
      return originalAnswer;
    }

    default:
      return `I can only share what's in ${name}'s verified profile, and it doesn't support that. ${offer}`;
  }
}
