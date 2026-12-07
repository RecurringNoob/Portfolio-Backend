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

// "Does he know React better than Angular?" compares two technologies, not two people.
const TECH_AFTER_THAN =
  /^(?:react|angular|vue|svelte|next|node|express|django|flask|spring|python|java|javascript|typescript|go|golang|rust|c\+\+|c#|php|ruby|sql|nosql|mongodb|postgres(?:ql)?|mysql|docker|kubernetes|aws|azure|gcp|backend|front-?end|back-?end|ml|ai|data|devops)\b/;

function comparesTechnologies(t) {
  const afterThan = t.split(/\bthan\b/)[1];
  return afterThan !== undefined && TECH_AFTER_THAN.test(afterThan.trim());
}

function isComparison(t) {
  if (STRONG_COMPARISON.some((re, i) => re.test(t) && !(i === 0 && comparesTechnologies(t)))) return true;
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
  /\b(?:send|share|see|view|get|download|attach|link|copy|provide|where|have|can\s+i|could\s+i|may\s+i|access|open|email|forward)\b/;

// Talking about a project or feature ("does the PDF editor handle resume templates?") is a real
// question for the model, not a request for the candidate's own resume.
const ABOUT_A_PROJECT =
  /\b(?:project|projects|editor|parser|parsing|builder|generator|template|templates|feature|features|app|platform|system|tool|handle|handles|support|supports)\b/;

function isResumeRequest(t) {
  if (!RESUME_WORD.test(t) || ABOUT_A_PROJECT.test(t)) return false;
  // "resume please", "his cv", "resume link": too short to be anything else
  return (ACQUIRE.test(t) && wordCount(t) <= 15) || wordCount(t) <= 4;
}

const CONTACT_WORD =
  /\b(?:contact|reach|email|e-mail|phone|call|message|get\s+in\s+touch|talk\s+to|mobile\s+number)\b/;
const CONTACT_SHAPE =
  /\b(?:how|where|can\s+i|could\s+i|may\s+i|is\s+there|do\s+you\s+have|best\s+way|way\s+to|want\s+to|like\s+to|need\s+to|what(?:'s|\s+is)\s+(?:his|her|their|the))\b/;

// "How does he handle contact forms in the e-commerce project?" is about the work, not about
// reaching the candidate.
const CONTACT_ABOUT_WORK =
  /\b(?:project|projects|forms?|management|manager|module|page|database|schema|table|api|endpoints?|e-?commerce|website|dashboard|features?|app|platform|system|integration|handle|handles|handled|implement|implemented|customers?|clients?|users?)\b/;

function isContactRequest(t) {
  // "contact" alone is not enough: "Did he contact customers?" is a normal question.
  return CONTACT_WORD.test(t) && CONTACT_SHAPE.test(t) && !CONTACT_ABOUT_WORK.test(t) && wordCount(t) <= 14;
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
