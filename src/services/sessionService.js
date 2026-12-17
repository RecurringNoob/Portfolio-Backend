/**
 * src/services/sessionService.js
 * Business logic layer on top of the low-level session.js store.
 *
 * Responsibilities:
 *  - getOrCreateSession  — session lifecycle management
 *  - appendTurn          — add turns + trigger summarization at token threshold
 *  - withSessionLock     — concurrency guard with guaranteed lock release
 *  - formatSessionHistory — construct history string for LLM prompt
 */

import {
  getSession,
  createSession,
  updateSession,
  deleteSession,
  acquireLock,
  releaseLock,
} from '../session.js';
import { llm }    from '../llm-client.js';
import { MODELS } from '../config.js';
import { sessionSummaryPrompt } from '../prompts.js';
import { countTokens } from '../utils/text.js';

// ── Constants ─────────────────────────────────────────────────────────────
const SESSION_TOKEN_THRESHOLD = 2000; // trigger summarization above this (Section 9.2)
const KEEP_LAST_N_TURNS       = 5;    // never summarize the most-recent N turns

/** Sessions with a summary in flight, so two never run at once. */
const summarizing = new Set();

// ── Session Lifecycle ─────────────────────────────────────────────────────

/**
 * Gets an existing session by ID, or creates a new one.
 * If resetExisting=true, the old session is deleted first.
 *
 * @param {string|null|undefined} sessionId
 * @param {boolean} [resetExisting=false]
 * @returns {object} Session object
 */
export function getOrCreateSession(sessionId, resetExisting = false) {
  if (sessionId && resetExisting) {
    deleteSession(sessionId);
    return createSession();
  }

  if (sessionId) {
    const existing = getSession(sessionId);
    if (existing) return existing;
  }

  return createSession();
}

// ── Turn Management ───────────────────────────────────────────────────────

/**
 * Appends a conversation turn and updates the session token count.
 * Triggers summarization if the token total exceeds SESSION_TOKEN_THRESHOLD.
 *
 * @param {string} sessionId
 * @param {'user'|'assistant'|'summary'} role
 * @param {string} content
 */
export async function appendTurn(sessionId, role, content) {
  const newTurn   = { role, content, timestamp: Date.now() };
  const turnTokens = countTokens(content);

  updateSession(sessionId, (s) => ({
    turns:      [...s.turns, newTurn],
    tokenCount: s.tokenCount + turnTokens,
  }));

  // Check if we crossed the threshold after appending
  const updated = getSession(sessionId);
  if (updated && updated.tokenCount > SESSION_TOKEN_THRESHOLD) {
    // Not awaited: the visitor should not wait on housekeeping.
    void _summarizeOldTurns(sessionId);
  }
}

/**
 * Summarizes all but the last KEEP_LAST_N_TURNS turns using MODELS.AUXILIARY.
 * Failure is non-fatal — log and continue with full turn history.
 * @private
 */
async function _summarizeOldTurns(sessionId) {
  const session = getSession(sessionId);
  if (!session || session.turns.length <= KEEP_LAST_N_TURNS || summarizing.has(sessionId)) return;
  summarizing.add(sessionId);

  const { turns } = session;
  const toSummarize = turns.slice(0, turns.length - KEEP_LAST_N_TURNS);

  try {
    const summary = await llm.generate({
      model:       MODELS.AUXILIARY,
      prompt:      sessionSummaryPrompt(JSON.stringify(toSummarize, null, 2)),
      temperature: 0.3,
      maxTokens:   400,
    });

    const summaryTurn  = { role: 'summary', content: summary.trim(), timestamp: Date.now() };
    // Read the turns again: more may have arrived while the summary was being written.
    updateSession(sessionId, (s) => {
      const turns = [summaryTurn, ...s.turns.slice(toSummarize.length)];
      return { turns, tokenCount: turns.reduce((sum, t) => sum + countTokens(t.content), 0) };
    });
  } catch (err) {
    // Non-fatal: log and keep full turns (token count stays above threshold but won't break anything)
    console.error('[sessionService] Summarization failed — keeping full turn history:', err.message);
  } finally {
    summarizing.delete(sessionId);
  }
}

// ── Concurrency Lock ──────────────────────────────────────────────────────

/**
 * Wraps an async operation with the session's concurrency lock.
 * The lock is ALWAYS released in the finally block — even on thrown errors.
 *
 * @param {object}   session - Session object (from getOrCreateSession)
 * @param {function} fn      - Async handler receiving the locked session
 * @returns {Promise<*>}
 * @throws {Error} 429 if session is already locked
 */
export async function withSessionLock(session, fn) {
  if (!acquireLock(session)) {
    throw Object.assign(
      new Error('Session is processing a previous request. Please wait.'),
      { statusCode: 429 },
    );
  }

  try {
    return await fn(session);
  } finally {
    // Use sessionId-based release to guard against stale object references
    releaseLock(session.sessionId);
  }
}

// ── Context Formatting ────────────────────────────────────────────────────

/**
 * Formats session history as a readable string for the LLM prompt.
 *
 * @param {object} session
 * @returns {string}
 */
export function formatSessionHistory(session) {
  if (!session.turns || session.turns.length === 0) return '';

  return session.turns
    .map((t) => {
      if (t.role === 'summary') return `[Previous conversation summary]: ${t.content}`;
      const label = t.role === 'user' ? 'Recruiter' : 'Assistant';
      return `${label}: ${t.content}`;
    })
    .join('\n\n');
}
