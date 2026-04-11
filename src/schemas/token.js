/**
 * src/schemas/token.js
 * Zod schemas for consent token CRUD routes.
 * POST /student/tokens  — create
 * DELETE /student/tokens/:tokenId — revoke
 */

import { z } from 'zod';

/** POST /student/tokens request body */
export const CreateTokenSchema = z.object({
  /** Human-readable label (e.g. "Google recruiter — SWE role") */
  label: z.string().min(1).max(100),

  /** Company name shown in LLM recruiter system prompt */
  company: z.string().max(100).optional().default(''),

  /** Company context injected into recruiter prompt */
  companyContext: z.string().max(500).optional().default(''),

  /** Per-token PII visibility overrides */
  fieldOverrides: z.object({
    includeGpa:   z.boolean().optional(),
    includeEmail: z.boolean().optional(),
    includePhone: z.boolean().optional(),
  }).optional().default({}),

  /** Maximum number of chat turns allowed with this token */
  maxUses: z.number().int().min(1).max(1000).optional().default(100),

  /** Token lifetime in hours (1–720 = 30 days) */
  ttlHours: z.number().int().min(1).max(720).optional().default(72),
});

/** POST /student/tokens response */
export const TokenResponseSchema = z.object({
  tokenId:   z.string(),
  label:     z.string(),
  expiresAt: z.string(),  // ISO date string
  maxUses:   z.number(),
  usesCount: z.number(),
});
