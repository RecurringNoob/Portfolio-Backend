/**
 * src/services/feedbackService.js
 * Stores and retrieves recruiter feedback signals (thumbs up / down).
 * Written to the `feedback` table via @libsql/client.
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
 * @returns {Promise<{ id: string, recorded: boolean }>}
 */
export async function recordFeedback({ feedbackId, sessionId, signal }) {
  const db        = getDb();
  const id        = randomUUID();
  const signalInt = SIGNAL_MAP[signal] ?? 0;

  await db.execute({
    sql:  `
      INSERT INTO feedback (id, feedback_id, session_id, signal, created_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    args: [id, feedbackId, sessionId ?? null, signalInt, Date.now()],
  });

  return { id, recorded: true };
}

/**
 * Returns aggregate feedback statistics.
 * positiveRate is normalized to 0.0–1.0 (null when no data).
 *
 * @returns {Promise<{ total: number, positiveRate: number|null }>}
 */
export async function getFeedbackStats() {
  const result = await getDb().execute({
    sql: 'SELECT COUNT(*) as total, AVG(signal) as avg FROM feedback',
  });
  const row = result.rows[0] ?? null;

  return {
    total:        row?.total  != null ? Number(row.total)  : 0,
    // AVG(signal) is in [-1, 1]; normalize to [0, 1]
    positiveRate: row?.avg    != null ? (Number(row.avg) + 1) / 2 : null,
  };
}
