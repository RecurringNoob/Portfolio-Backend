/**
 * src/services/intent.js
 * ─────────────────────────────────────────────────────────────────────────
 * Deterministic intent routing for the recruiter chat. Pure functions, no I/O.
 *
 * Only a handful of intents are answered WITHOUT the LLM (saving quota and
 * latency); everything else goes to the model. The rule that matters most is
 * therefore: when in doubt, return null and let the model answer.
 *
 * Matching uses word boundaries and message shape (length, question marks).
 * The previous implementation used bare substring checks, so for example
 * "stack", "contact", "data" and "details" all matched the farewell keyword
 * "ta", and "Frank" matched the comparison keyword "rank".
 */

/** @typedef {'comparison'|'farewell'|'greeting'|'resume_request'|'contact'|null} Intent */

const wordCount = (s) => s.split(/\s+/).filter(Boolean).length;

// ── Comparison (hard-blocked by design: the bot never ranks candidates) ───

// "this candidate" / "the candidate" are references to the subject, not to
// other people, so they are removed before looking for a second party.
const SELF_REFERENCE = /\b(?:this|the|that)\s+candidate(?:'s)?\b/g;

const COMPARE_VERB = /\bcompar(?:e|es|ed|ing|ison|isons)\b/;
const OTHER_PARTY =
  /\b(?:others?|another|average|typical|peers?|competitors?|candidates|applicants|interns|grads|graduates|engineers|developers|someone|somebody|anyone|people|person|hires?|hiring|recommendation|bootcamp|seniors?|juniors?|iit)\b/;

const STRONG_COMPARISON = [
  // "better than", "stronger hire than", "more qualified than" ... (but not "better at X than Y")
  /\b(?:better|worse|stronger|weaker|smarter|more\s+(?:skilled|qualified|experienced)|less\s+(?:skilled|qualified|experienced))\b(?!\s+(?:at|with|in|using)\b)[^.?!]{0,30}\bthan\b/,
  /\b(?:above|below)[\s-]average\b/,
  /\bother\s+(?:candidates?|applicants?|interns?|grads?|graduates?|engineers?|developers?)\b/,
  /\baverage\s+(?:candidate|applicant|grad|graduate|intern|engineer|developer)\b/,
  /\bout\s+of\s+(?:10|ten|5|five|100)\b/,
  /\bscale\s+of\s+(?:1|one)\b/,
  /\brank(?:s|ed|ing)?\s+(?:him|her|them|this|the|that)\b/,
  /\brate\s+(?:him|her|them|this|the|that)\s+(?:candidate|applicant)?/,
  /\bwho\s+(?:would|should)\s+(?:you|i|we)\s+(?:recommend|hire|pick|choose|prefer)\b/,
  /\b(?:vs\.?|versus)\b[^.?!]*\b(?:candidates?|applicants?|someone|somebody|bootcamp|seniors?|graduates?)\b/,
];

function isComparison(t) {
  if (STRONG_COMPARISON.some((re) => re.test(t))) return true;
  const withoutSelf = t.replace(SELF_REFERENCE, ' ');
  return COMPARE_VERB.test(withoutSelf) && OTHER_PARTY.test(withoutSelf);
}

// ── Small talk ────────────────────────────────────────────────────────────

const GREETING =
  /^(?:hi|hello|hey|hiya|yo|howdy|greetings|good\s+(?:morning|afternoon|evening))(?:\s+(?:there|team|assistant|bot))?[\s!.,?]*$/;

const FAREWELL =
  /\b(?:thanks|thank\s+you|thank\s+u|thx|cheers|bye|goodbye|good\s+bye|see\s+you|see\s+ya|that'?s\s+all|that\s+is\s+all|no\s+more\s+questions)\b/;
// A message that thanks AND asks for something is a request, not a goodbye.
const REQUEST_WORDS =
  /\b(?:tell|show|what|whats|what's|how|why|who|where|when|which|can|could|does|did|list|explain|describe|give|more|also|another)\b/;

function isFarewell(t) {
  return FAREWELL.test(t) && wordCount(t) <= 8 && !t.includes('?') && !REQUEST_WORDS.test(t);
}

// ── Resume and contact requests ───────────────────────────────────────────

const RESUME_WORD = /\b(?:resume|résumé|resumé|cv|curriculum\s+vitae)\b/;
const ACQUIRE =
  /\b(?:send|share|see|view|get|download|attach|link|pdf|copy|provide|where|have|can\s+i|could\s+i|may\s+i|access|open|email|forward)\b/;

function isResumeRequest(t) {
  return RESUME_WORD.test(t) && ACQUIRE.test(t) && wordCount(t) <= 15;
}

const CONTACT_WORD =
  /\b(?:contact|reach|email|e-mail|phone|call|message|get\s+in\s+touch|talk\s+to)\b/;
const CONTACT_SHAPE =
  /\b(?:how|where|can\s+i|could\s+i|may\s+i|best\s+way|way\s+to|want\s+to|like\s+to|need\s+to|what(?:'s|\s+is)\s+(?:his|her|their|the))\b/;

function isContactRequest(t) {
  // "contact" alone is not enough: "Did he contact customers?" is a normal question.
  return CONTACT_WORD.test(t) && CONTACT_SHAPE.test(t) && wordCount(t) <= 14;
}

// ── Public API ────────────────────────────────────────────────────────────

/**
 * @param {string} message
 * @returns {Intent}
 */
export function classifyIntent(message) {
  const t = String(message ?? '').toLowerCase().trim();
  if (!t) return null;

  if (isComparison(t)) return 'comparison';
  if (GREETING.test(t)) return 'greeting';
  if (isFarewell(t)) return 'farewell';
  if (isResumeRequest(t)) return 'resume_request';
  if (isContactRequest(t)) return 'contact';
  return null;
}
