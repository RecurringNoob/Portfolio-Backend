/**
 * src/utils/jdParser.js
 * Two-pass JD parsing with in-memory cache keyed on sha256(jdText)+profileVersion.
 *
 * Pass 1 (always):  Send full JD to Gemini 1.5 Flash → extract required/nice_to_have/role_type
 * Pass 2 (if JD > MAX_TOKENS_PER_PASS tokens): split JD, run Pass 1 on each half → merge
 *
 * ATS scoring: intersection of required keywords vs all profile skills+tech / total required.
 *
 * Cache: in-memory Map, 24h TTL, keyed by jdHash+profileVersion.
 *        Lost on restart (acceptable for free-tier Render).
 *
 * Design doc Section 6.8 (POST /job-match).
 */

import { llm }      from '../llm-client.js';
import { MODELS }   from '../config.js';
import { sha256 }   from './hash.js';
import { countTokens } from './text.js';

// ── Cache ─────────────────────────────────────────────────────────────────

/** @type {Map<string, { result: object, cachedAt: number }>} */
const JD_CACHE    = new Map();
const CACHE_TTL   = 86_400_000;   // 24 hours
const MAX_TOKENS  = 8_000;         // single-pass limit

// ── LLM Prompt ────────────────────────────────────────────────────────────

function _buildParsePrompt(jdText) {
  return `Extract the key requirements from this job description.
Output JSON only — no markdown, no explanation:
{
  "required": ["Node.js", "PostgreSQL"],
  "nice_to_have": ["Redis", "Docker"],
  "role_type": "Backend Engineer"
}

Job Description:
${jdText}`.trim();
}

// ── Internal ──────────────────────────────────────────────────────────────

/**
 * Calls the LLM with a single JD segment.
 * Returns { required, nice_to_have, role_type } with empty-array defaults on error.
 * @private
 */
async function _parseSingle(jdText) {
  try {
    const raw     = await llm.generate({
      model:       MODELS.AUXILIARY,
      prompt:      _buildParsePrompt(jdText),
      temperature: 0.1,
      maxTokens:   800,
    });
    // Strip markdown fences if the model wrapped the JSON
    const cleaned = raw.replace(/```(?:json)?\n?/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    return { required: [], nice_to_have: [], role_type: '' };
  }
}

/**
 * Builds the one-line summary shown to the recruiter. It describes the candidate's fit; it is
 * not advice to the candidate.
 * @private
 */
function _buildRecommendation({ atsScore, matched, required, missing, role }) {
  const forRole = role || 'this role';

  if (required === 0) {
    return "No specific required skills were found in that text, so no match score could be worked out. " +
      'Paste the full job description, including its requirements section.';
  }

  const covered = `${matched} of ${required} required skills appear in the profile`;
  const gaps    = missing.slice(0, 3).join(', ');

  if (atsScore >= 0.8) return `Strong match for ${forRole}: ${covered}.`;
  if (atsScore >= 0.5) return `Moderate match for ${forRole}: ${covered}. Not listed in the profile: ${gaps || 'minor differences'}.`;
  return `Partial match for ${forRole}: ${covered}. Not listed in the profile: ${gaps || 'several areas'}.`;
}

// ── Keyword matching ──────────────────────────────────────────────────────

/** "Node.js", "nodejs" and "node js" are the same skill. */
const canon = (s) => String(s).toLowerCase().replace(/[.\-\s]+/g, '');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when `needle` appears in `haystack` as a whole word (optionally pluralised). */
const wholeWord = (needle, haystack) =>
  new RegExp(`(?:^|[^a-z0-9+#])${escapeRe(needle)}s?(?![a-z0-9+#])`).test(haystack);

/**
 * A requirement matches a skill when they are the same skill after canonicalising, or one
 * contains the other as a whole word ("rest apis" ~ "rest api", "node.js developer" ~ "node.js").
 * Whole-word matching keeps "java" from matching "javascript" and "git" from matching "github";
 * one- and two-letter names ("C", "R", "Go") only ever match exactly.
 * Both arguments must already be lowercase.
 */
function skillsMatch(requirement, skill) {
  if (!requirement || !skill) return false;
  if (canon(requirement) === canon(skill)) return true;
  if (requirement.length <= 2 || skill.length <= 2) return false;
  return wholeWord(skill, requirement) || wholeWord(requirement, skill);
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Parses a job description and computes ATS keyword overlap against the profile.
 *
 * @param {string} jdText  - Raw job description text
 * @param {object} profile - Parsed profile.json object
 * @param {{ role?: string }} [options] - `role` is the visitor's own name for the job; it is
 *   used in the summary when the model could not infer one
 * @returns {Promise<{
 *   atsScore:        number,
 *   matchedKeywords: string[],
 *   missingKeywords: string[],
 *   recommendation:  string,
 *   cached:          boolean,
 *   jdHash:          string
 * }>}
 */
export async function parseJD(jdText, profile, { role = '' } = {}) {
  const jdHash          = sha256(jdText);
  const profileVersion  = profile._profileVersion ?? sha256(JSON.stringify(profile)).slice(0, 12);
  const cacheKey        = `${jdHash}::${profileVersion}`;

  const respond = (analysis, cached) => ({
    atsScore:        analysis.atsScore,
    matchedKeywords: analysis.matchedKeywords,
    missingKeywords: analysis.missingKeywords,
    recommendation:  _buildRecommendation({
      atsScore: analysis.atsScore,
      matched:  analysis.matchedKeywords.length,
      required: analysis.requiredCount,
      missing:  analysis.missingKeywords,
      role:     String(role).trim() || analysis.roleType,
    }),
    cached,
    jdHash,
  });

  // ── Cache hit ──────────────────────────────────────────────────────────
  const hit = JD_CACHE.get(cacheKey);
  if (hit && Date.now() - hit.cachedAt < CACHE_TTL) return respond(hit.analysis, true);

  // ── LLM extraction ────────────────────────────────────────────────────
  let required     = [];
  let role_type    = '';

  const tokenCount = countTokens(jdText);

  if (tokenCount <= MAX_TOKENS) {
    // Single pass
    const parsed = await _parseSingle(jdText);
    required     = parsed.required     ?? [];
    role_type    = parsed.role_type    ?? '';
  } else {
    // Two-pass: split at midpoint, run in parallel
    const words   = jdText.split(/\s+/);
    const mid     = Math.floor(words.length / 2);
    const [p1, p2] = await Promise.all([
      _parseSingle(words.slice(0, mid).join(' ')),
      _parseSingle(words.slice(mid).join(' ')),
    ]);
    required     = [...new Set([...(p1.required ?? []),     ...(p2.required ?? [])])];
    role_type    = p1.role_type || p2.role_type || '';
  }

  // ── ATS scoring ───────────────────────────────────────────────────────
  const profileSkills = [...new Set([
    ...(profile.skills      ?? []),
    ...(profile.projects    ?? []).flatMap((p) => p.tech ?? []),
    ...(profile.experience  ?? []).flatMap((e) => e.tech ?? []),
  ].map((v) => String(v).toLowerCase().trim()).filter(Boolean))];

  const requirements = [...new Set(
    required.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.toLowerCase().trim()),
  )];

  const matchedKeywords = requirements.filter((k) => profileSkills.some((s) => skillsMatch(k, s)));
  const missingKeywords = requirements.filter((k) => !matchedKeywords.includes(k));

  const analysis = {
    atsScore:        requirements.length > 0
      ? Math.round((matchedKeywords.length / requirements.length) * 100) / 100
      : 0,
    matchedKeywords,
    missingKeywords,
    requiredCount:   requirements.length,
    roleType:        typeof role_type === 'string' ? role_type : '',
  };

  // An extraction that found nothing is a failure (model error, bad JSON, or text that is not a
  // job description). Caching it would replay the failure for 24 hours.
  if (requirements.length > 0) JD_CACHE.set(cacheKey, { analysis, cachedAt: Date.now() });

  return respond(analysis, false);
}

/** Clears the JD parse cache — use in tests only. */
export function _clearJdCache() {
  JD_CACHE.clear();
}
