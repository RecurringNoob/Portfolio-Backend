/**
 * src/utils/claims.js
 * ─────────────────────────────────────────────────────────────────────────
 * Separates what an answer CLAIMS about the candidate from what it merely says the profile
 * does NOT contain. Pure and dependency-free, so both the guardrails and the regression runner
 * (scripts/hallucination-regression.js) use exactly the same rule.
 */

// Phrases by which an answer says the profile does NOT cover something.
export const DECLINE_RE = new RegExp(
  "\\b(?:not\\s+(?:listed|mentioned|stated|specified|described|covered)|isn'?t\\s+(?:listed|mentioned|stated|specified|covered)" +
  "|(?:doesn'?t|does\\s+not|do(?:es)?\\s+not|don'?t)\\s+(?:list|mention|say|state|include|show|cover|have|describe|specify|contain|document)" +
  "|(?:no|nothing)\\s+(?:information|record|records|mention|evidence|indication|details?)" +
  "|\\bno\\b[^.,;]{0,40}\\b(?:listed|mentioned|stated|recorded|documented)\\b" +
  "|(?:doesn'?t|does\\s+not)\\s+appear|not\\s+(?:present|included|available)\\s+in" +
  "|(?:can'?t|cannot|can\\s+not|unable\\s+to)\\s+(?:confirm|verify)|not\\s+in\\s+(?:the|their|his|her)\\s+(?:verified\\s+)?profile" +
  "|(?:profile|it)\\s+(?:doesn'?t|does\\s+not|never)\\b|not\\s+(?:something|one\\s+of|part\\s+of))",
  'i',
);

// Where one clause ends and a different statement begins ("... doesn't list X, but used Y").
export const CLAUSE_BREAK_RE = /\b(?:but|however|although|though|while|whereas|yet|except|instead)\b|[;\u2014]|\s-\s/i;

/**
 * The answer with its declining clauses removed. A clause that says the profile does not
 * cover something names the thing only to deny it, so it is not a claim about the candidate.
 * Clauses are split at contrast words, so "doesn't list Kubernetes, but used AWS" still checks
 * the AWS part.
 * @param {string} answer
 * @returns {string}
 */
export function checkableText(answer) {
  const kept = [];
  for (const sentence of String(answer ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    for (const clause of sentence.split(CLAUSE_BREAK_RE)) {
      if (clause && !DECLINE_RE.test(clause)) kept.push(clause);
    }
  }
  return kept.join(' ');
}
