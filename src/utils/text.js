/**
 * src/utils/text.js
 * Pure text transformation helpers.
 * Used for: slugification, token counting, string truncation, character budget enforcement.
 * No side effects — all functions are pure.
 */

/**
 * Converts a string to a URL-safe slug.
 * "Backend Engineer Intern" → "backend-engineer-intern"
 * @param {string} text
 * @returns {string}
 */
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

/**
 * Rough token count estimate (4 characters ≈ 1 token for English text).
 * Used for context window management — NOT for billing calculations.
 * @param {string} text
 * @returns {number} Estimated token count
 */
export function countTokens(text) {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Truncates text to a maximum number of characters, appending an ellipsis.
 * @param {string} text
 * @param {number} maxChars
 * @returns {string}
 */
export function truncate(text, maxChars) {
  if (!text || text.length <= maxChars) return text ?? '';
  return text.slice(0, maxChars - 3) + '...';
}

/**
 * Hard-truncates text to maxChars with no ellipsis.
 * Used to enforce Typst layout constraints before PDF render.
 * @param {string} text
 * @param {number} maxChars
 * @returns {string}
 */
export function enforceCharBudget(text, maxChars) {
  if (!text) return '';
  return text.slice(0, maxChars);
}

/**
 * Character budgets for resume sections (Typst A4/Letter, 11pt).
 * See Section 7.3 Stage 4 of the design document.
 */
export const CHARACTER_BUDGETS = Object.freeze({
  summary: 400,
  skills: 300,
  perBullet: 120,
  maxBulletsPerProject: 3,
  maxBulletsPerRole: 3,
});

/**
 * Enforces CHARACTER_BUDGETS on all sections of an LLM-generated resume JSON.
 * Called in resumeBuilder.js before passing data to Typst.
 * @param {object} resumeData - LLM-generated resume JSON
 * @returns {object} Budget-enforced resume JSON (new object, input unchanged)
 */
export function enforceResumeBudgets(resumeData) {
  return {
    ...resumeData,
    summary: enforceCharBudget(resumeData.summary ?? '', CHARACTER_BUDGETS.summary),
    projects: (resumeData.projects ?? []).map(p => ({
      ...p,
      bullets: (p.bullets ?? [])
        .slice(0, CHARACTER_BUDGETS.maxBulletsPerProject)
        .map(b => enforceCharBudget(b, CHARACTER_BUDGETS.perBullet)),
    })),
    experience: (resumeData.experience ?? []).map(e => ({
      ...e,
      bullets: (e.bullets ?? [])
        .slice(0, CHARACTER_BUDGETS.maxBulletsPerRole)
        .map(b => enforceCharBudget(b, CHARACTER_BUDGETS.perBullet)),
    })),
  };
}

/**
 * Strips XML tags from a string (for plaintext extraction from compiled context).
 * @param {string} xml
 * @returns {string}
 */
export function stripXmlTags(xml) {
  return xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
