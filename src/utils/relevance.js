/**
 * src/utils/relevance.js
 * Keyword-overlap relevance scorer for XML section reordering.
 * Runs entirely in-process — no LLM call, no API cost.
 * Adds under 5ms of latency per query.
 * See Section 4.1 of the design document.
 */

/**
 * Tokenizes text into lowercase terms.
 * Preserves technology-name characters (dots, dashes, plus, hash) to correctly
 * tokenize terms like "node.js", "c++", "c#", ".net", "socket.io".
 * @param {string} text
 * @returns {string[]} Array of lowercase terms (length ≥ 2)
 */
export function tokenize(text) {
  if (!text) return [];
  return text
    .toLowerCase()
    // Collapse whitespace / punctuation but preserve tech-name chars
    .replace(/[^a-z0-9.\-+#]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2);
}

// Question words and filler that say nothing about WHICH section is relevant. Left in, they
// dilute the score ("what is the ..." matched or missed everything equally).
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'has', 'have', 'had', 'his', 'her', 'its', 'their',
  'him', 'she', 'they', 'you', 'your', 'who', 'whom', 'what', 'which', 'when', 'where', 'why',
  'how', 'does', 'did', 'doe', 'can', 'could', 'would', 'should', 'will', 'any', 'all', 'about',
  'with', 'from', 'that', 'this', 'these', 'those', 'there', 'tell', 'me', 'give', 'show', 'is',
  'in', 'on', 'of', 'to', 'an', 'it', 'at', 'as', 'or', 'be', 'by', 'do', 'if', 'so', 'no', 'my',
  'he', 'we', 'them', 'us',
  'candidate', 'candidates', 'work', 'worked', 'experience', 'know', 'known',
]);

/**
 * Light normalisation so related word forms meet: "projects"/"project", "validate"/"validated"/
 * "validating"/"validation" all become "validat". It only has to be consistent on both sides.
 */
function stem(term) {
  let t = term;
  if (t.length > 6 && t.endsWith('ion')) t = t.slice(0, -3);
  else if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith('e')) t = t.slice(0, -1);
  return t;
}

const stripTags = (text) => String(text ?? '').replace(/<[^>]+>/g, ' ');

/**
 * Scores the relevance of a section's text to a query using keyword overlap.
 * Returns a value between 0 (no overlap) and 1 (all query terms present).
 *
 * Algorithm (from design doc Section 4.1), with three accuracy fixes:
 *   - XML tag names are stripped first (every project section contained "tech", "title",
 *     "description"... so queries using those words matched every section);
 *   - stop words are ignored;
 *   - terms are lightly stemmed on both sides.
 *
 *   overlap = queryTerms.filter(t => sectionTerms.has(t)).length
 *   score   = overlap / queryTerms.length
 *
 * @param {string} sectionText - Full text of one XML section
 * @param {string} query       - Raw user query string
 * @returns {number} Score in [0, 1]
 */
export function scoreSection(sectionText, query) {
  const queryTerms = tokenize(query).filter((t) => !STOP_WORDS.has(t)).map(stem);
  if (queryTerms.length === 0) return 0;

  const sectionTerms = new Set(tokenize(stripTags(sectionText)).map(stem));
  const overlap = queryTerms.filter((t) => sectionTerms.has(t)).length;
  return overlap / queryTerms.length;
}

/**
 * Reorders profile sections for the per-query prompt.
 * Sections scoring >= threshold are placed in a <most_relevant> block first.
 * All sections still appear verbatim in the <full_profile> block.
 *
 * @param {Record<string, string>} sections - Map of sectionName → xmlString
 * @param {string} query - Raw user query
 * @param {number} [threshold=0.2] - Minimum score to be included in mostRelevant
 * @returns {{
 *   mostRelevant: string,
 *   otherSections: string,
 *   fullProfile: string,
 *   scores: Record<string, number>
 * }}
 */
export function reorderSections(sections, query, threshold = 0.2) {
  const scores = {};

  for (const [name, xml] of Object.entries(sections)) {
    scores[name] = scoreSection(xml, query);
  }

  // Sort high-scoring sections descending; only include those >= threshold
  const relevantEntries = Object.entries(scores)
    .filter(([, score]) => score >= threshold)
    .sort(([, a], [, b]) => b - a);

  const mostRelevant = relevantEntries
    .map(([name]) => sections[name])
    .join('\n');

  const fullProfile = Object.values(sections).join('\n');

  // Sections NOT already in mostRelevant, so the prompt can send every section exactly once.
  const chosen = new Set(relevantEntries.map(([name]) => name));
  const otherSections = Object.entries(sections)
    .filter(([name]) => !chosen.has(name))
    .map(([, xml]) => xml)
    .join('\n');

  return { mostRelevant, otherSections, fullProfile, scores };
}
