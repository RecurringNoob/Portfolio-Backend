/**
 * src/services/guardrailService.js
 * ─────────────────────────────────────────────────────────────────────────
 * 3-layer guardrail system (Design Document Section 8).
 *
 * Layer 1 — Deterministic entity check (no LLM, <5ms)
 *   • Company names, job titles, skills — verified against profile
 *   • Employment claims ("worked at X") must name a company/organisation the profile has
 *   • Seniority words in a title (lead, senior, staff...) must appear in the profile as that title
 *   • "N years / N months" claims must match a duration the profile states or implies
 *   • Blocked word "expert" unless it appears verbatim in profile
 *   • Supplemented with direct substring scan for entities compromise may miss
 *   • A clause that DECLINES ("the profile doesn't mention Kubernetes") is not a claim and is
 *     not checked: naming a technology in order to say it is missing must be allowed, or
 *     every correct "no" would be rejected (see checkableText)
 *
 * Layer 2 — Numeric claim verifier
 *   • Runs on the checkable text (declining clauses removed), so "the profile says 60%, not 70%"
 *     is not rejected for repeating the number it corrects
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
import { checkableText } from '../utils/claims.js';

export { checkableText };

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

// ── Employment, seniority and duration claims ─────────────────────────────

// Words that start an organisation-like phrase without being one.
const NOT_AN_ORG = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'his', 'her', 'their', 'our', 'my', 'your', 'its',
  'one', 'some', 'many', 'several', 'most', 'various', 'multiple', 'every', 'all', 'both', 'each', 'other',
  'scale', 'home', 'work', 'present', 'times', 'once', 'least', 'first', 'last', 'same', 'different',
  'web', 'backend', 'frontend', 'full', 'stack', 'ai', 'ml', 'api', 'apis', 'university', 'college', 'school',
]);

// Words in company names / roles that identify nobody.
const GENERIC_ORG_WORDS = new Set([
  'pvt', 'ltd', 'inc', 'llc', 'corp', 'co', 'company', 'technologies', 'technology', 'solutions', 'systems',
  'student', 'students', 'chapter', 'club', 'web', 'development', 'lead', 'the', 'of', 'and', 'team',
]);

// "worked / interned ... at|for X": every at/for in the same sentence is a candidate, because
// "worked for six months at Google" has two of them and only the second names the employer.
const WORK_VERB_RE = /\b(?:work|works|worked|working|interned|interning|employed|served|volunteered)\b/gi;
const PLACE_AFTER_ROLE_RE = /\b(?:intern|interns|engineer|developer|analyst|manager|lead|architect|consultant|researcher|trainee)\s+at\s+([^\s,.;:!?()]+(?:\s+[^\s,.;:!?()]+){0,3})/gi;
const PLACE_AFTER_JOIN_RE = /\b(?:joined|hired\s+by|employed\s+by|internship\s+(?:at|with)|job\s+at|position\s+at|role\s+at|placed\s+at)\s+([^\s,.;:!?()]+(?:\s+[^\s,.;:!?()]+){0,3})/gi;

/** True if `term` occurs in `text` as a whole word: "aws" is not found inside "draws". Both lower-case. */
function containsWord(text, term) {
  if (!term) return false;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(text);
}

const orgTokens = (text) => String(text).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !GENERIC_ORG_WORDS.has(t));

/** Employers and organisations the profile actually names: companies plus those in achievements. */
function allowedOrgTokens(profile) {
  const tokens = new Set();
  for (const e of profile.experience ?? []) orgTokens(e.company ?? '').forEach((t) => tokens.add(t));
  for (const a of profile.achievements ?? []) {
    for (const word of String(a).match(/\b[A-Z][A-Za-z0-9&.-]*\b/g) ?? []) orgTokens(word).forEach((t) => tokens.add(t));
  }
  return tokens;
}

/** Whole technology names in the profile ("react", "google gemini"): "for React developers" names no employer. */
function techEntries(profile) {
  return new Set([
    ...(profile.skills ?? []),
    ...(profile.projects ?? []).flatMap((p) => p.tech ?? []),
    ...(profile.experience ?? []).flatMap((e) => e.tech ?? []),
  ].map((t) => String(t).toLowerCase().trim()));
}

/** "worked at Google" must name a place the profile has, not just a word that occurs in it. */
function checkEmploymentClaims(text, profile) {
  const allowed = allowedOrgTokens(profile);
  const tech = techEntries(profile);
  const violations = [];
  const seen = new Set();

  /** @param {string[]} following the words after "at" / "for" */
  const consider = (following) => {
    // keep the leading capitalised words: "Google as a software engineer" -> "Google"
    const words = [];
    for (const raw of following) {
      const w = raw.replace(/[,.;:!?)]+$/, '');
      if (!/^[A-Z]/.test(w)) break;
      words.push(w);
      if (words.length === 4) break;
    }
    if (words.length === 0 || NOT_AN_ORG.has(words[0].toLowerCase())) return;

    // a technology, not an employer ("worked on the editor for React developers")
    for (let n = 1; n <= words.length; n++) if (tech.has(words.slice(0, n).join(' ').toLowerCase())) return;

    const tokens = orgTokens(words.join(' '));
    if (tokens.length === 0 || tokens.some((t) => allowed.has(t))) return;

    const org = words.join(' ');
    if (!seen.has(org.toLowerCase())) {
      seen.add(org.toLowerCase());
      violations.push({ type: 'company', value: org, layer: 1 });
    }
  };

  for (const m of text.matchAll(WORK_VERB_RE)) {
    const sentence = text.slice(m.index + m[0].length).split(/[.?!;\n]/)[0];
    const tokens = sentence.trim().split(/\s+/).slice(0, 8);
    tokens.forEach((tok, i) => { if (/^(?:at|for)$/i.test(tok)) consider(tokens.slice(i + 1, i + 5)); });
  }
  for (const re of [PLACE_AFTER_ROLE_RE, PLACE_AFTER_JOIN_RE]) {
    for (const m of text.matchAll(re)) consider(m[1].split(/\s+/));
  }
  return violations;
}

// Title words that raise seniority. Claiming one the profile doesn't hold is inflation.
const SENIORITY_WORDS = new Set([
  'senior', 'sr', 'staff', 'principal', 'lead', 'head', 'chief', 'director', 'vp', 'manager', 'architect', 'founding',
]);

const ROLE_NOUN = '(?:intern|engineer|developer|programmer|analyst|scientist|architect|consultant|researcher|manager|director|lead|head)';
// "lead developer", "senior software engineer": a seniority word shortly before a role noun
const SENIORITY_BEFORE_ROLE = new RegExp(`\\b(?:senior|sr|staff|principal|lead|head|chief|founding)\\b\\.?\\s+(?:[a-z]+\\s+){0,2}?${ROLE_NOUN}\\b`, 'gi');
// "tech lead", "engineering manager": a seniority noun after one or two words
const SENIORITY_AFTER_WORDS = /\b((?:[a-z]+\s+){1,2})(lead|manager|director|architect|head)\b/gi;
const FILLER_WORDS = new Set(['the', 'a', 'an', 'his', 'her', 'their', 'as', 'was', 'is', 'be', 'been', 'and', 'or', 'of', 'to', 'for', 'in', 'at', 'with', 'by', 'also', 'he', 'she', 'they', 'who', 'that', 'which', 'became', 'served', 'acted', 'worked']);

/** A seniority title the profile doesn't hold ("Lead Developer", "Tech Lead") is inflation. */
function checkSeniorityClaims(text, profileText) {
  const violations = [];
  const seen = new Set();
  const flag = (phrase) => {
    const norm = phrase.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!norm || profileText.includes(norm) || seen.has(norm)) return;
    seen.add(norm);
    violations.push({ type: 'title', value: phrase.trim(), layer: 1 });
  };

  for (const m of text.matchAll(SENIORITY_BEFORE_ROLE)) flag(m[0]);

  for (const m of text.matchAll(SENIORITY_AFTER_WORDS)) {
    const words = m[1].trim().split(/\s+/);
    while (words.length > 0 && FILLER_WORDS.has(words[0].toLowerCase())) words.shift(); // "as the lead" is not a title
    if (words.length > 0) flag(`${words.join(' ')} ${m[2]}`);
  }
  return violations;
}

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, a: 1, an: 1,
};
// "a year" counts only after a preposition of time ("for a year"), so "once a month" is ignored.
const DURATION_RE = new RegExp(
  '\\b(\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|(?<=\\b(?:for|over|about|nearly|almost|around)\\s+)an?)' +
  '\\s*\\+?\\s*(?:-\\s*)?(years?|yrs?|months?)\\b',
  'gi',
);

const durationKey = (n, unit) => `${Number(n)}|${/^(?:y)/i.test(unit) ? 'year' : 'month'}`;

/**
 * Durations the profile states ("6 Months") or implies. A year range implies a duration only for
 * education (2023–2027 is a 4-year degree) and work experience; a project's period ("2023–2026")
 * is when it was worked on, not how long the candidate has been employed.
 */
function knownDurations(profile) {
  const known = new Set();

  for (const m of JSON.stringify(profile).matchAll(DURATION_RE)) {
    const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    known.add(durationKey(n, m[2]));
    if (/^m/i.test(m[2]) && n % 12 === 0) known.add(durationKey(n / 12, 'year'));
  }

  const ranges = [profile.education?.duration, ...(profile.experience ?? []).map((e) => e.duration)];
  for (const range of ranges) {
    for (const m of String(range ?? '').matchAll(/\b((?:19|20)\d{2})\s*[\u2013\u2014-]\s*((?:19|20)\d{2})\b/g)) {
      const span = Number(m[2]) - Number(m[1]);
      if (span > 0 && span < 15) known.add(durationKey(span, 'year'));
    }
  }
  return known;
}

/** "5 years of experience" is a claim about the candidate; it needs the profile behind it. */
function checkDurationClaims(text, profile) {
  const known = knownDurations(profile);
  const violations = [];
  const seen = new Set();

  for (const m of text.matchAll(DURATION_RE)) {
    const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    const key = durationKey(n, m[2]);
    if (known.has(key) || seen.has(key)) continue;
    seen.add(key);
    violations.push({ type: 'numeric', value: `${m[1]} ${m[2].toLowerCase()}`, layer: 1 });
  }
  return violations;
}

// ── Layer 1 — Deterministic Entity Check ─────────────────────────────────

/**
 * @param {string} answer
 * @param {object} profile
 * @returns {{ violations: Array<{type:string, value:string, layer:1}>, passed:boolean }}
 */
export function checkRigidEntities(answer, profile) {
  const violations = [];
  const profileText = JSON.stringify(profile).toLowerCase();

  // Only what the answer CLAIMS is checked: clauses that decline are left out (see checkableText).
  // Markdown emphasis is dropped first: "**College Management" was otherwise read as an unknown company.
  const claimed = checkableText(answer).replace(/\*+/g, '');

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
  const doc = nlp(claimed);
  const mentionedOrgs = doc.organizations().out('array');

  for (const org of mentionedOrgs) {
    const orgLower = org.toLowerCase().trim();
    if (orgLower.length < 2) continue;

    const inAllowlist = [...allowedCompanies].some(
      (c) => c.includes(orgLower) || orgLower.includes(c),
    );
    if (!inAllowlist && !containsWord(profileText, orgLower)) {
      violations.push({ type: 'company', value: org, layer: 1 });
    }
  }

  // "worked at X" / "intern at X": X must be somewhere the profile says (the check above is
  // lenient by design: any word that occurs anywhere in the profile passes it).
  for (const v of checkEmploymentClaims(claimed, profile)) {
    if (!violations.some((x) => x.type === 'company' && x.value.toLowerCase() === v.value.toLowerCase())) violations.push(v);
  }

  // ── Title-like phrases (NLP + direct scan) ─────────────────────────────
  const titlePattern = /\b\w+\s+(Intern|Engineer|Developer|Manager|Lead|Director|Analyst|Architect)\b/gi;
  const titleMatches = [...(claimed.match(titlePattern) ?? [])];

  for (const title of titleMatches) {
    const titleLower = title.toLowerCase().trim();
    if (titleLower.length < 6) continue;
    if (profileText.includes(titleLower)) continue; // the profile uses this exact title

    const firstWord = titleLower.split(' ')[0];
    if (FILLER_WORDS.has(firstWord)) continue; // "a Lead", "the Developer": an article is not part of a title
    const inAllowlist = [...allowedTitles].some((t) => t.split(' ')[0] === firstWord);

    // A seniority word ("Lead Developer") must come with the exact title; for anything else the
    // first word only has to occur in the profile.
    const unsupported = SENIORITY_WORDS.has(firstWord) || (!inAllowlist && !containsWord(profileText, firstWord));
    if (unsupported) violations.push({ type: 'title', value: title, layer: 1 });
  }

  for (const v of checkSeniorityClaims(claimed, profileText)) {
    if (!violations.some((x) => x.type === 'title' && x.value.toLowerCase().includes(v.value.toLowerCase()))) violations.push(v);
  }

  // ── Tech skills (regex scan — more reliable than NLP for tech names) ───
  const mentionedSkills = [...new Set(
    [...(claimed.matchAll(TECH_SCAN_RE))].map((m) => m[0].toLowerCase().replace(/\s+/g, '')),
  )];

  for (const skill of mentionedSkills) {
    // Normalise for comparison (remove dots, spaces)
    const normalized = skill.replace(/[.\s-]/g, '');
    const inAllowlist = [...allowedSkills].some(
      (s) => s.replace(/[.\s-]/g, '').includes(normalized) ||
               normalized.includes(s.replace(/[.\s-]/g, '')),
    );
    if (!inAllowlist && !containsWord(profileText, skill)) {
      violations.push({ type: 'skill', value: skill, layer: 1 });
    }
  }

  // ── "5 years of experience" ────────────────────────────────────────────
  violations.push(...checkDurationClaims(claimed, profile));

  // ── Blocked word: "expert" ─────────────────────────────────────────────
  if (/\bexpert\b/i.test(claimed) && !/\bexpert\b/i.test(profileText)) {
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

// ── Numbers must count the right thing ───────────────────────────────────
//
// "500 students" is not supported just because 500 appears somewhere in the profile (say, as a
// cost figure). The number has to occur NEAR a word for the thing it counts. Otherwise the claim
// goes to the verifier instead of passing automatically. The more numbers a profile holds, the
// more this matters.

const GENERIC_UNITS = new Set([
  'the', 'and', 'for', 'with', 'from', 'out', 'than', 'more', 'less', 'over', 'under', 'about', 'plus', 'has', 'was',
  'are', 'were', 'who', 'that', 'this', 'which', 'its', 'his', 'her', 'per', 'but', 'not', 'all', 'any', 'one', 'two',
]);

/** The word(s) that follow each occurrence of `num` in the answer: "500 students" -> ["students"]. */
function unitsAfter(answer, num) {
  const stripped = answer.replace(/\[[^\]]+\]/g, '');
  const units = new Set();
  for (const m of stripped.matchAll(/\d+(?:[.,]\d+)*/g)) {
    if (m[0] !== num) continue;
    const after = stripped.slice(m.index + m[0].length, m.index + m[0].length + 30);
    if (/^\s*(?:%|percent\b)/i.test(after)) { units.add('%'); continue; } // "70%": the percent sign is the unit
    const word = /^\s*\+?[-\s]*([A-Za-z]{3,})/.exec(after)?.[1]?.toLowerCase();
    if (word && !GENERIC_UNITS.has(word)) units.add(word);
  }
  return [...units];
}

const sameStem = (a, b) => a.length >= 3 && b.length >= 3 && a.slice(0, 3) === b.slice(0, 3);

/**
 * True if the number literally appears in the profile close to a word like `unit`.
 * `null` means the number does not literally occur in the profile (a derived count or a rounded
 * figure), so there is no context to compare.
 */
function occursNearUnit(norm, unit, profileText) {
  let occurred = false;
  for (const m of profileText.matchAll(/\d+(?:[.,]\d+)*/g)) {
    if (normalizeNumber(m[0]) !== norm) continue;
    occurred = true;
    if (unit === '%') {
      // "70%" needs "70%" / "70 percent" in the profile, not "70B" or "70 min"
      if (/^\s*(?:%|percent\b)/i.test(profileText.slice(m.index + m[0].length, m.index + m[0].length + 12))) return true;
      continue;
    }
    const window = profileText.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).toLowerCase();
    if ((window.match(/[a-z]{3,}/g) ?? []).some((w) => sameStem(w, unit))) return true;
  }
  return occurred ? false : null;
}

/** A count the model can legitimately derive: "17 projects" for a profile with 17 projects. */
function isDerivedCount(norm, unit, profileText) {
  const obj = safeParse(profileText);
  if (!obj) return false;
  return ['projects', 'experience', 'achievements', 'skills'].some(
    (key) => Array.isArray(obj[key]) && String(obj[key].length) === norm && sameStem(key, unit),
  );
}

/** True if the claim's number is backed by the profile for the thing it counts. */
function numberSupportedInContext(num, answer, profileText) {
  const norm = normalizeNumber(num);
  const units = unitsAfter(answer, num);
  if (units.length === 0) return true; // a bare number: nothing to compare with

  return units.some((unit) => {
    if (isDerivedCount(norm, unit, profileText)) return true;
    const near = occursNearUnit(norm, unit, profileText);
    return near === null ? true : near;
  });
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
    .filter((n) => !numberSupported(n, known) || !numberSupportedInContext(n, answer, profileText))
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
    ? await checkNumericClaims(checkableText(answer), profileText)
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

// The scan matches lower-case; people read "Kubernetes", "AWS", "Node.js".
const TECH_DISPLAY = {
  'node.js': 'Node.js', nodejs: 'Node.js', 'next.js': 'Next.js', nextjs: 'Next.js', 'socket.io': 'Socket.IO',
  mongodb: 'MongoDB', mysql: 'MySQL', postgresql: 'PostgreSQL', graphql: 'GraphQL', grpc: 'gRPC', rabbitmq: 'RabbitMQ',
  fastapi: 'FastAPI', oauth: 'OAuth', typescript: 'TypeScript', golang: 'Go', aws: 'AWS', gcp: 'GCP', k8s: 'Kubernetes',
  springboot: 'Spring Boot', 'spring boot': 'Spring Boot',
};
const displayTech = (value) => {
  const v = String(value ?? '').toLowerCase();
  return TECH_DISPLAY[v] ?? (v ? v[0].toUpperCase() + v.slice(1) : v);
};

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
      return `${name}'s profile doesn't list ${displayTech(violation.value)} as a skill, so I can't confirm it. ` +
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
