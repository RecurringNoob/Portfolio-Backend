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
 * Builds a human-readable recommendation string from ATS score.
 * @private
 */
function _buildRecommendation(atsScore, missingKeywords, roleType) {
  const role = roleType || 'this role';
  if (atsScore >= 0.8) {
    return `Strong match for ${role} — the candidate's skills are well-aligned with the requirements.`;
  }
  if (atsScore >= 0.5) {
    const gaps = missingKeywords.slice(0, 3).join(', ') || 'minor differences';
    return `Moderate match for ${role}. Key gaps: ${gaps}. Consider highlighting transferable experience.`;
  }
  const gaps = missingKeywords.slice(0, 3).join(', ') || 'several areas';
  return `Partial match for ${role}. Significant gaps: ${gaps}. Upskilling in these areas would strengthen the application.`;
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * Parses a job description and computes ATS keyword overlap against the profile.
 *
 * @param {string} jdText  - Raw job description text
 * @param {object} profile - Parsed profile.json object
 * @returns {Promise<{
 *   atsScore:        number,
 *   matchedKeywords: string[],
 *   missingKeywords: string[],
 *   recommendation:  string,
 *   cached:          boolean,
 *   jdHash:          string
 * }>}
 */
export async function parseJD(jdText, profile) {
  const jdHash          = sha256(jdText);
  const profileVersion  = profile._profileVersion ?? sha256(JSON.stringify(profile)).slice(0, 12);
  const cacheKey        = `${jdHash}::${profileVersion}`;

  // ── Cache hit ──────────────────────────────────────────────────────────
  const cached = JD_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < CACHE_TTL) {
    return { ...cached.result, cached: true, jdHash };
  }

  // ── LLM extraction ────────────────────────────────────────────────────
  let required     = [];
  let nice_to_have = [];
  let role_type    = '';

  const tokenCount = countTokens(jdText);

  if (tokenCount <= MAX_TOKENS) {
    // Single pass
    const parsed = await _parseSingle(jdText);
    required     = parsed.required     ?? [];
    nice_to_have = parsed.nice_to_have ?? [];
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
    nice_to_have = [...new Set([...(p1.nice_to_have ?? []), ...(p2.nice_to_have ?? [])])];
    role_type    = p1.role_type || p2.role_type || '';
  }

  // ── ATS scoring ───────────────────────────────────────────────────────
  const allProfileSkills = new Set([
    ...(profile.skills      ?? []).map((s) => s.toLowerCase()),
    ...(profile.projects    ?? []).flatMap((p) => (p.tech ?? []).map((t) => t.toLowerCase())),
    ...(profile.experience  ?? []).flatMap((e) => (e.tech ?? []).map((t) => t.toLowerCase())),
  ]);

  const normalizedRequired = required.map((k) => k.toLowerCase());

  const matchedKeywords = normalizedRequired.filter((k) =>
    allProfileSkills.has(k) ||
    [...allProfileSkills].some((s) => s.includes(k) || k.includes(s)),
  );

  const missingKeywords = normalizedRequired.filter((k) => !matchedKeywords.includes(k));

  const atsScore = normalizedRequired.length > 0
    ? matchedKeywords.length / normalizedRequired.length
    : 0;

  const recommendation = _buildRecommendation(atsScore, missingKeywords, role_type);

  const result = {
    atsScore:        Math.round(atsScore * 100) / 100,
    matchedKeywords: [...new Set(matchedKeywords)],
    missingKeywords: [...new Set(missingKeywords)],
    recommendation,
    cached:          false,
    jdHash,
  };

  // ── Cache miss → store ────────────────────────────────────────────────
  JD_CACHE.set(cacheKey, { result, cachedAt: Date.now() });

  return result;
}

/** Clears the JD parse cache — use in tests only. */
export function _clearJdCache() {
  JD_CACHE.clear();
}
