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

/**
 * Scores the relevance of a section's text to a query using keyword overlap.
 * Returns a value between 0 (no overlap) and 1 (all query terms present).
 *
 * Algorithm (from design doc Section 4.1):
 *   overlap = queryTerms.filter(t => sectionTerms.has(t)).length
 *   score   = overlap / queryTerms.length
 *
 * @param {string} sectionText - Full text of one XML section
 * @param {string} query       - Raw user query string
 * @returns {number} Score in [0, 1]
 */
export function scoreSection(sectionText, query) {
  const queryTerms = tokenize(query);
  if (queryTerms.length === 0) return 0;

  const sectionTerms = new Set(tokenize(sectionText));
  const overlap = queryTerms.filter(t => sectionTerms.has(t)).length;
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

  return { mostRelevant, fullProfile, scores };
}
