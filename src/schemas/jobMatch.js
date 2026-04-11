/**
 * src/schemas/jobMatch.js
 * Zod schemas for POST /job-match.
 */

import { z } from 'zod';

/** POST /job-match request body */
export const JobMatchRequestSchema = z.object({
  jobDescription: z.string().min(50).max(15000),
  role:           z.string().max(200).optional(),
});

/** POST /job-match response */
export const JobMatchResponseSchema = z.object({
  atsScore:        z.number(),           // 0.0–1.0
  matchedKeywords: z.array(z.string()),
  missingKeywords: z.array(z.string()),
  recommendation:  z.string(),
  cached:          z.boolean(),
  jdHash:          z.string(),           // SHA-256 of the JD (for dedup / resume phase)
});
