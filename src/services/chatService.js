/**
 * src/services/chatService.js
 * ─────────────────────────────────────────────────────────────────────────
 * Core chat orchestrator — the full recruiter-facing pipeline.
 *
 * Pipeline per request (full-context mode):
 *  1. Session — get or create, apply resetExisting
 *  2. Concurrency lock — 429 if session is mid-request
 *  3. Intent — deterministic routing (services/intent.js). Greetings, farewells, resume and
 *             contact requests and comparisons are answered WITHOUT the LLM.
 *  4. Budget — the daily LLM budget is only checked for messages that would call the LLM
 *  5. Context — buildContextForQuery → most_relevant + remaining sections (sent once)
 *  6. LLM — llm.generateStream(), guardrails on the VISIBLE profile. On a content violation
 *            (company/title/skill/numeric) retry ONCE, telling the model what to remove.
 *  7. Session update — appendTurn (triggers summarization if needed)
 *  8. Return — clean reply (citation tags stripped), structured `sources`, `links`, and
 *             the legacy fields (sourcesUsed, feedbackId, guardrailViolation)
 *
 * `onStage` (optional) is told where the pipeline is — 'reading' | 'writing' | 'checking' |
 * 'revising' — so the route can stream honest progress to the widget while the answer is
 * generated and verified. It never affects the result.
 */

import { randomUUID } from 'crypto';
import { llm }    from '../llm-client.js';
import config, { MODELS } from '../config.js';
import { getProfile, getVisibleProfile, buildContextForQuery } from '../context.js';
import {
  getOrCreateSession,
  appendTurn,
  withSessionLock,
  formatSessionHistory,
} from './sessionService.js';
import { runGuardrails, buildFallback, RETRYABLE_TYPES } from './guardrailService.js';
import { classifyIntent } from './intent.js';
import { stripCitations, describeSources, normalizeCitations } from './sources.js';
import {
  recruiterSystemPrompt,
  buildRecruiterUserPrompt,
  buildCorrectionNote,
} from '../prompts.js';
import { sandboxUserInput } from '../middleware/sanitize.js';
import { countTokens } from '../utils/text.js';
import { withRetry, TimeoutError } from '../utils/resilience.js';

// ── Fixed responses (no LLM call) ─────────────────────────────────────────

const COMPARISON_BLOCK =
  "I present this candidate's profile on its own merits. " +
  "I'm not able to make comparisons with other candidates.";

const firstName = (profile) => (profile.name ?? '').trim().split(/\s+/)[0] || 'the candidate';
const isHttpUrl = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);

/** A link the UI can render. `path` is relative to the portfolio site; `url` is absolute when known. */
function siteLink(label, path) {
  const base = config.PORTFOLIO_URL?.replace(/\/+$/, '');
  return { label, path, ...(base ? { url: `${base}${path}` } : {}) };
}

/**
 * @param {string|null} intent
 * @param {object} profile
 * @returns {{ reply: string, links: Array<object> }|null}
 */
function cannedReply(intent, profile) {
  const name = firstName(profile);
  const contact = siteLink('Contact section', '/#contact');
  const github = isHttpUrl(profile.links?.github)
    ? [{ label: 'GitHub', url: profile.links.github }]
    : [];

  switch (intent) {
    case 'comparison':
      return { reply: COMPARISON_BLOCK, links: [] };

    case 'greeting':
      return {
        reply:
          `Hi! I'm the assistant for ${name}'s portfolio. I can tell you about their projects, ` +
          `skills, experience and education. Try "What has ${name} built?" or "What is ${name}'s tech stack?"`,
        links: [],
      };

    case 'farewell':
      return {
        reply:
          `Thanks for stopping by! If you have more questions about ${name}'s work, just ask. ` +
          `You can also get in touch through the contact section of the portfolio.`,
        links: [contact],
      };

    case 'resume_request':
      return {
        reply: `Here's ${name}'s resume. You can open or download it with the link below.`,
        links: [siteLink('Download resume', '/resume.pdf')],
      };

    case 'contact':
      return {
        reply:
          `You can reach ${name} through the contact section of the portfolio` +
          (github.length ? ', and see their code on GitHub.' : '.'),
        links: [contact, ...github],
      };

    default:
      return null;
  }
}

// ── Citation extractor ────────────────────────────────────────────────────

const CITATION_RE = /\[([a-z]+-\d+|achievement|basic_info|skills)\]/g;

function extractCitations(text) {
  return [...new Set([...text.matchAll(CITATION_RE)].map((m) => m[1]))];
}

// ── Main chat handler ─────────────────────────────────────────────────────

/**
 * Handles a single chat turn in recruiter-facing mode.
 *
 * @param {object} options
 * @param {string}      options.message
 * @param {string|null} [options.sessionId]
 * @param {boolean}     [options.resetExisting=false]
 * @param {object}      [options.fieldOverrides={}]   - Privacy overrides (Phase 3)
 * @param {string}      [options.companyContext='']   - Company context from token (Phase 3)
 * @param {string}      [options.ip='unknown']
 * @param {{ exhausted: boolean, retryAfter: number }} [options.llmBudget] - Daily LLM budget status
 * @param {(stage: 'reading'|'writing'|'checking'|'revising') => void} [options.onStage]
 * @returns {Promise<{
 *   reply: string,
 *   sessionId: string,
 *   sourcesUsed: string[],
 *   sources: Array<{id:string,type:string,title:string,path:string}>,
 *   links: Array<{label:string,path?:string,url?:string}>,
 *   feedbackPrompt: string,
 *   feedbackId: string,
 *   guardrailViolation: boolean,
 *   sessionRestarted: boolean,
 *   answeredBy: 'rules'|'model',
 *   suggestion: 'job_match'|null,
 *   usedLlm: boolean
 * }>}
 */
export async function chat({
  message,
  sessionId         = null,
  resetExisting     = false,
  fieldOverrides    = {},
  companyContext    = '',
  ip                = 'unknown', // eslint-disable-line no-unused-vars
  llmBudget         = { exhausted: false, retryAfter: 0 },
  onStage           = null,
}) {
  const feedbackId = randomUUID();
  const profile = getProfile();
  const stage = (name) => { try { onStage?.(name); } catch { /* progress is best-effort */ } };

  // ── 1. Session ──────────────────────────────────────────────────────────
  const session = getOrCreateSession(sessionId, resetExisting);
  // The client sent an id the server no longer knows (restart, idle eviction): the visitor's
  // earlier messages are gone, and the UI should say so instead of answering as if nothing happened.
  const sessionRestarted = Boolean(sessionId) && !resetExisting && session.sessionId !== sessionId;

  // ── 2. Concurrency lock ─────────────────────────────────────────────────
  return withSessionLock(session, async (lockedSession) => {
    const sid = lockedSession.sessionId;

    // ── 3. Intent routing (no LLM) ──────────────────────────────────────
    const canned = cannedReply(classifyIntent(message), profile);
    if (canned) {
      return _buildResponse({ reply: canned.reply, links: canned.links, sessionId: sid, feedbackId, sessionRestarted });
    }

    // Messages over ~1500 tokens are almost certainly pasted JDs.
    if (countTokens(message) > 1500) {
      return _buildResponse({
        reply:
          'That looks like a job description. Use "Match a job" in this chat and I can ' +
          'compare it with the profile, showing which required skills match and which are missing.',
        suggestion: 'job_match',
        sessionId: sid, feedbackId, sessionRestarted,
      });
    }

    // ── 4. Daily LLM budget (only now that the LLM is actually needed) ───
    if (llmBudget.exhausted) {
      throw Object.assign(
        new Error(
          'The assistant has reached its daily limit. Please try again tomorrow, ' +
          'or use the contact section of the portfolio.',
        ),
        { statusCode: 429, code: 'daily_limit', retryAfter: llmBudget.retryAfter },
      );
    }

    // ── 5. Context + prompts ────────────────────────────────────────────
    stage('reading');
    // Guardrails check against what the model was allowed to see (hidden fields removed).
    const visibleProfile = getVisibleProfile(fieldOverrides);
    const { mostRelevant, otherSections } = buildContextForQuery(message, fieldOverrides);
    const history = formatSessionHistory(lockedSession);

    const systemPrompt = recruiterSystemPrompt(sandboxUserInput(companyContext), profile.name ?? '');
    const buildPrompt = (correction = '') => buildRecruiterUserPrompt(
      mostRelevant,
      otherSections,
      sandboxUserInput(companyContext),
      sandboxUserInput(message),
      history,
      correction,
    );

    // ── 6. LLM + guardrails (up to 2 attempts) ──────────────────────────
    let answer             = '';
    let guardrailViolation = false;
    let correction         = '';
    let lastViolation      = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      let raw;
      stage(attempt === 1 ? 'writing' : 'revising');
      const llmStart = Date.now();
      try {
        // A stalled call is abandoned early and tried once more (normal answers take a few seconds).
        raw = await withRetry(() => llm.generateStream({
          model:       MODELS.PRIMARY,
          prompt:      buildPrompt(correction),
          systemPrompt,
          temperature: 0.3,
          // Upper bound only (answers are 2-4 sentences). Headroom matters: reasoning models can
          // spend part of this budget before writing, which used to cut answers off or empty them.
          maxTokens:   2000,
          timeoutMs:   10_000,
        }), { shouldRetry: (e) => e instanceof TimeoutError });
      } catch (err) {
        if (lastViolation) {
          // The first answer was unusable and the retry failed: fall back rather than error.
          answer = buildFallback(lastViolation, '', visibleProfile);
          guardrailViolation = true;
          break;
        }
        throw Object.assign(
          new Error('LLM generation failed. Please try again.'),
          { statusCode: 500, cause: err },
        );
      }

      console.log(`[timing] llm attempt=${attempt} ms=${Date.now() - llmStart}`);

      // An empty completion is a failure, not an answer (it used to sail through as "no citation").
      if (!raw || !raw.trim()) {
        if (attempt === 1) continue;
        if (lastViolation) {
          answer = buildFallback(lastViolation, '', visibleProfile);
          guardrailViolation = true;
          break;
        }
        throw Object.assign(
          new Error('LLM generation failed. Please try again.'),
          { statusCode: 500 },
        );
      }

      raw = normalizeCitations(raw);

      stage('checking');
      const guardStart = Date.now();
      const guard = await runGuardrails(raw, visibleProfile);
      console.log(`[timing] guardrails ms=${Date.now() - guardStart} violation=${guard.violations[0]?.type ?? 'none'}`);

      if (guard.passed) {
        answer = raw;
        break;
      }

      const violation = guard.violations[0];

      // Deterministic fixes (expert -> experienced, strip unknown citation ids): no second LLM call.
      if (!RETRYABLE_TYPES.has(violation.type)) {
        answer = guard.fallback ?? raw;
        break;
      }

      lastViolation = violation;
      if (attempt === 1) {
        correction = buildCorrectionNote(violation); // tell the model WHAT to remove
        continue;
      }

      answer = buildFallback(violation, raw, visibleProfile);
      guardrailViolation = true;
    }

    // ── 7. Update session (raw text keeps its tags so follow-ups keep citing) ──
    await appendTurn(sid, 'user',      message);
    await appendTurn(sid, 'assistant', answer);

    // ── 8. Return: clean text for people, structure for the UI ──────────
    const sourcesUsed = extractCitations(answer);
    return _buildResponse({
      reply:       stripCitations(answer),
      sessionId:   sid,
      sourcesUsed,
      sources:     describeSources(sourcesUsed, profile),
      feedbackId,
      guardrailViolation,
      sessionRestarted,
      usedLlm:     true,
    });
  });
}

// ── Helper ────────────────────────────────────────────────────────────────

function _buildResponse({
  reply, sessionId, feedbackId,
  sourcesUsed = [], sources = [], links = [],
  guardrailViolation = false, sessionRestarted = false, suggestion = null, usedLlm = false,
}) {
  return {
    reply,
    sessionId,
    sourcesUsed,
    sources,
    links,
    feedbackPrompt: 'Was this helpful?',
    feedbackId,
    guardrailViolation,
    sessionRestarted,        // true: the sent sessionId was unknown, so earlier context is gone
    answeredBy: usedLlm ? 'model' : 'rules', // 'rules' = fixed reply (greeting, resume...), no thumbs needed
    suggestion,              // e.g. 'job_match': the UI can offer that tool
    usedLlm, // internal: the route strips this before sending
  };
}
