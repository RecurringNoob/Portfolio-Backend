/**
 * src/services/sources.js
 * ─────────────────────────────────────────────────────────────────────────
 * Citations are for the guardrails and for provenance, not for display.
 * The model tags claims with [proj-001] style ids; this module
 *   1. strips those tags from the text shown to the visitor, and
 *   2. turns the ids into structured `sources` the UI can render as links.
 */

// Section names the model sometimes borrows as tags besides the documented ones; they are removed
// from the visible reply but are not sources.
const SECTION_WORDS = 'achievements?|basic_info|skills|profile|preferences|projects|experience|education';
const TAG_ID = `(?:[a-z]+-\\d+|${SECTION_WORDS})`;
const CITATION_TAG = new RegExp(`\\s*\\[${TAG_ID}\\](?:[ \\t]+(?=[.,;:!?]))?`, 'g');

const ID = TAG_ID;
const TAG_GROUP = new RegExp(`\\[\\s*(${ID}(?:\\s*(?:,|;|&|\\band\\b|\\bthrough\\b|\\bto\\b)\\s*${ID})+)\\s*\\]`, 'g');

/**
 * Splits grouped tags into single ones: "[proj-001, skills]" -> "[proj-001][skills]", and
 * "[proj-001 through proj-004]" -> "[proj-001][proj-004]". The model writes these often, and
 * without this they were neither stripped from the reply nor counted as citations.
 * @param {string} text
 * @returns {string}
 */
export function normalizeCitations(text) {
  return String(text ?? '').replace(TAG_GROUP, (_, inner) =>
    inner.match(new RegExp(ID, 'g')).map((id) => `[${id}]`).join(''));
}

/**
 * Removes citation tags and tidies the whitespace/punctuation they leave behind.
 * "Built it with WebRTC [proj-001]." -> "Built it with WebRTC."
 * @param {string} text
 * @returns {string}
 */
export function stripCitations(text) {
  return String(text ?? '')
    .replace(CITATION_TAG, '')
    // Project titles reach the model XML-escaped ("PCB Diff &amp; RAG Chat") and get copied as is.
    .replace(/&amp;/g, '&')
    .replace(/<\/?(?:b|strong)>/gi, '**')
    // "Pvt. Ltd.." from a name that already ends in a full stop.
    .replace(/([A-Za-z])\.\.(?!\.)/g, '$1.')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Where on the portfolio site each kind of source lives (paths are relative to the site root). */
const SECTION_PATHS = {
  experience:  '/#experience',
  achievement: '/#education',
  skills:      '/#skills',
};

/**
 * @param {string[]} ids      citation ids found in the answer, e.g. ['proj-001','skills']
 * @param {object}   profile  parsed profile.json
 * @returns {Array<{ id:string, type:string, title:string, path:string }>}
 */
export function describeSources(ids, profile) {
  const out = [];

  for (const id of ids ?? []) {
    const project = (profile.projects ?? []).find((p) => p.id === id);
    if (project) {
      out.push({
        // The website's own name for the project, so the label matches the page it opens.
        id, type: 'project', title: project.siteTitle ?? project.title,
        path: project.slug ? `/project/${project.slug}` : '/#projects',
      });
      continue;
    }

    const role = (profile.experience ?? []).find((e) => e.id === id);
    if (role) {
      out.push({ id, type: 'experience', title: `${role.title}, ${role.company}`, path: SECTION_PATHS.experience });
      continue;
    }

    if (id === 'achievement') out.push({ id, type: 'achievement', title: 'Achievements',  path: SECTION_PATHS.achievement });
    if (id === 'skills')      out.push({ id, type: 'skills',      title: 'Skills',        path: SECTION_PATHS.skills });
    // basic_info is intentionally not listed: it is not a useful link target.
  }

  return out;
}
