/**
 * src/services/feedbackService.js
 * Stores and retrieves recruiter feedback signals (thumbs up / down).
 * Written to the `feedback` SQLite table.
 */

import { randomUUID } from 'crypto';
import { getDb } from '../db.js';

const SIGNAL_MAP = { thumbs_up: 1, thumbs_down: -1 };

/**
 * Records a thumbs-up or thumbs-down signal.
 *
 * @param {object} opts
 * @param {string}  opts.feedbackId - UUID from the /chat response
 * @param {string}  [opts.sessionId]
 * @param {string}  opts.signal     - 'thumbs_up' | 'thumbs_down'
 * @returns {{ id: string, recorded: boolean }}
 */
export function recordFeedback({ feedbackId, sessionId, signal }) {
  const db        = getDb();
  const id        = randomUUID();
  const signalInt = SIGNAL_MAP[signal] ?? 0;

  db.prepare(`
    INSERT INTO feedback (id, feedback_id, session_id, signal, created_at)
    VALUES (@id, @feedbackId, @sessionId, @signal, @createdAt)
  `).run({
    id,
    feedbackId,
    sessionId: sessionId ?? null,
    signal:    signalInt,
    createdAt: Date.now(),
  });

  return { id, recorded: true };
}

/**
 * Returns aggregate feedback statistics.
 * positiveRate is normalized to 0.0–1.0 (null when no data).
 *
 * @returns {{ total: number, positiveRate: number|null }}
 */
export function getFeedbackStats() {
  const row = getDb()
    .prepare('SELECT COUNT(*) as total, AVG(signal) as avg FROM feedback')
    .get();

  return {
    total:        row?.total ?? 0,
    // AVG(signal) is in [-1, 1]; normalize to [0, 1]
    positiveRate: (row?.avg !== null && row?.avg !== undefined)
      ? (row.avg + 1) / 2
      : null,
  };
}
