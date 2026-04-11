/**
 * src/schemas/feedback.js
 * Zod schemas for POST /feedback.
 */

import { z } from 'zod';

/** POST /feedback request body */
export const FeedbackRequestSchema = z.object({
  /** UUID returned in the /chat response */
  feedbackId: z.string().uuid(),

  /** Optional — the session the feedback applies to */
  sessionId:  z.string().uuid().optional(),

  /** Thumbs up = positive, thumbs down = negative */
  signal: z.enum(['thumbs_up', 'thumbs_down']),
});

/** POST /feedback response */
export const FeedbackResponseSchema = z.object({
  recorded: z.boolean(),
  id:       z.string(),
});
