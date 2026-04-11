/**
 * src/services/chatService.js
 * ─────────────────────────────────────────────────────────────────────────
 * Core chat orchestrator — the full recruiter-facing pipeline.
 *
 * Pipeline per request (full-context mode):
 *  1. Session — get or create, apply resetExisting
 *  2. Concurrency lock — 429 if session is mid-request
 *  3. Intent — keyword classification, hard-block comparisons
 *  4. Context — buildContextForQuery → most_relevant + full_profile XML
 *  5. Prompt — system prompt + user prompt with sandboxed user input
 *  6. LLM — llm.generateStream() → accumulate full response
 *  7. Guardrails — all 3 layers, retry once on violation
 *  8. Session update — appendTurn (triggers summarization if needed)
 *  9. Return — reply, sessionId, sourcesUsed, feedbackId, guardrailViolation
 */

import { randomUUID } from 'crypto';
import { llm }    from '../llm-client.js';
import { MODELS } from '../config.js';
import { getProfile, buildContextForQuery } from '../context.js';
import {
  getOrCreateSession,
  appendTurn,
  withSessionLock,
  formatSessionHistory,
} from './sessionService.js';
import { runGuardrails } from './guardrailService.js';
import {
  recruiterSystemPrompt,
  buildRecruiterUserPrompt,
} from '../prompts.js';
import { sandboxUserInput } from '../middleware/sanitize.js';
import { countTokens } from '../utils/text.js';

// ── Fixed Responses (no LLM call) ─────────────────────────────────────────

const COMPARISON_BLOCK =
  "I present this candidate's profile on its own merits. " +
  "I'm not able to make comparisons with other candidates.";

const FAREWELL_RESPONSE =
  "Thank you for your interest in this candidate! " +
  "Feel free to reach out if you'd like to learn more. Best of luck with your search.";

const RESUME_STUB =
  "To generate a tailored PDF resume, please use the /resume endpoint with your target role.";

// ── Intent Detection Keywords ─────────────────────────────────────────────

const COMPARISON_KEYWORDS = [
  'compare', 'comparison', 'better than', 'worse than', 'rank',
  'other candidates', 'other applicants', 'average candidate',
  'stronger than', 'weaker than', 'rate out of', ' vs ', 'versus', 'benchmark',
];

const FAREWELL_KEYWORDS = ['thanks', 'thank you', 'goodbye', 'bye', 'cheers', 'ta'];

// ── Intent Classifier ─────────────────────────────────────────────────────

/**
 * Keyword-first intent classification.
 * Returns null for ambiguous cases (handled by LLM fallback in Phase 6+).
 *
 * @param {string} message
 * @returns {'comparison'|'farewell'|'resume_request'|null}
 */
function classifyIntent(message) {
  const lower = message.toLowerCase();

  if (COMPARISON_KEYWORDS.some((kw) => lower.includes(kw))) return 'comparison';
  if (/\b(resume|cv|download\s+pdf)\b/i.test(lower)) return 'resume_request';
  if (FAREWELL_KEYWORDS.some((kw) => lower.includes(kw))) return 'farewell';

  return null;
}

// ── Citation Extractor ────────────────────────────────────────────────────

const CITATION_RE = /\[([a-z]+-\d+|achievement|basic_info|skills)\]/g;

function extractCitations(text) {
  return [...new Set([...text.matchAll(CITATION_RE)].map((m) => m[1]))];
}

// ── Main Chat Handler ─────────────────────────────────────────────────────

/**
 * Handles a single chat turn in recruiter-facing mode.
 *
 * @param {object} options
 * @param {string}      options.message        - Recruiter question
 * @param {string|null} options.sessionId      - Existing session ID (or null for new)
 * @param {boolean}     [options.resetExisting=false]
 * @param {object}      [options.fieldOverrides={}]  - Privacy overrides (Phase 3)
 * @param {string}      [options.companyContext='']   - Company context from token (Phase 3)
 * @param {string}      [options.ip='unknown']
 * @returns {Promise<{
 *   reply: string,
 *   sessionId: string,
 *   sourcesUsed: string[],
 *   feedbackPrompt: string,
 *   feedbackId: string,
 *   guardrailViolation: boolean
 * }>}
 */
export async function chat({
  message,
  sessionId         = null,
  resetExisting     = false,
  fieldOverrides    = {},
  companyContext    = '',
  ip                = 'unknown',
}) {
  const feedbackId = randomUUID();

  // ── 1. Session ──────────────────────────────────────────────────────────
  const session = getOrCreateSession(sessionId, resetExisting);

  // ── 2. Concurrency lock ─────────────────────────────────────────────────
  return withSessionLock(session, async (lockedSession) => {

    // ── 3. Intent classification ────────────────────────────────────────
    const intent = classifyIntent(message);

    if (intent === 'comparison') {
      return _buildResponse(COMPARISON_BLOCK, lockedSession.sessionId, [], feedbackId, false);
    }

    if (intent === 'farewell') {
      return _buildResponse(FAREWELL_RESPONSE, lockedSession.sessionId, [], feedbackId, false);
    }

    if (intent === 'resume_request') {
      // Phase 3 stub: direct to /resume endpoint
      return _buildResponse(RESUME_STUB, lockedSession.sessionId, [], feedbackId, false);
    }

    // ── 3b. Large-body auto-routing (Phase 3) ──────────────────────────
    // Messages over ~1500 tokens are almost certainly pasted JDs.
    // Redirecting saves a primary LLM call and gives a better UX response.
    if (countTokens(message) > 1500) {
      return _buildResponse(
        "Your message looks like a job description. For a full ATS skills-gap analysis, " +
        "please use the /job-match endpoint with your job description.",
        lockedSession.sessionId, [], feedbackId, false,
      );
    }

    const profile = getProfile();
    const { mostRelevant, fullProfile } = buildContextForQuery(message, fieldOverrides);

    // ── 5. Build conversation history ───────────────────────────────────
    const history = formatSessionHistory(lockedSession);

    // ── 6. Build prompt ─────────────────────────────────────────────────
    const systemPrompt = recruiterSystemPrompt(sandboxUserInput(companyContext));
    const userPrompt   = buildRecruiterUserPrompt(
      mostRelevant,
      fullProfile,
      sandboxUserInput(companyContext),
      sandboxUserInput(message),
      history,
    );

    // ── 7–8. LLM + Guardrail (up to 2 attempts) ─────────────────────────
    let finalAnswer        = '';
    let guardrailViolation = false;
    let sourcesUsed        = [];

    for (let attempt = 1; attempt <= 2; attempt++) {
      let rawAnswer;
      try {
        rawAnswer = await llm.generateStream({
          model:       MODELS.PRIMARY,
          prompt:      userPrompt,
          systemPrompt,
          temperature: 0.3,
          maxTokens:   1000,
        });
      } catch (err) {
        throw Object.assign(
          new Error('LLM generation failed. Please try again.'),
          { statusCode: 500, cause: err },
        );
      }

      const guardResult = await runGuardrails(rawAnswer, profile);

      if (guardResult.passed) {
        finalAnswer = rawAnswer;
        sourcesUsed = extractCitations(rawAnswer);
        break;
      }

      // First failure: use fallback as the response, retry just once
      if (attempt === 1) {
        finalAnswer = guardResult.fallback ?? rawAnswer;
        // Continue loop for retry
      } else {
        // Second failure: suppress and flag
        finalAnswer = guardResult.fallback ??
          "I can only share information from this candidate's verified profile. Could you rephrase your question?";
        guardrailViolation = true;
      }
    }

    // ── 9. Update session ───────────────────────────────────────────────
    await appendTurn(lockedSession.sessionId, 'user',      message);
    await appendTurn(lockedSession.sessionId, 'assistant', finalAnswer);

    // ── 10. Return ──────────────────────────────────────────────────────
    return _buildResponse(finalAnswer, lockedSession.sessionId, sourcesUsed, feedbackId, guardrailViolation);
  });
}

// ── Helper ────────────────────────────────────────────────────────────────

function _buildResponse(reply, sessionId, sourcesUsed, feedbackId, guardrailViolation) {
  return {
    reply,
    sessionId,
    sourcesUsed,
    feedbackPrompt:     'Was this helpful?',
    feedbackId,
    guardrailViolation,
  };
}
