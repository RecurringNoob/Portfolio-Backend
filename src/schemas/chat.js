/**
 * src/schemas/chat.js
 * Zod schemas for POST /chat (public recruiter endpoint).
 * Design doc Section 6.5.
 */

import { z } from 'zod';

// ── Request ───────────────────────────────────────────────────────────────
export const ChatRequestSchema = z.object({
  /** Recruiter's question — 1 to 4,000 characters */
  message: z.string().min(1).max(4000),

  /** Existing session UUID to continue. Pass null / omit to start a new session. */
  sessionId: z.string().uuid().nullable().optional(),

  /** If true, discard the existing session and start fresh. */
  resetExisting: z.boolean().optional().default(false),
});

// ── Response ──────────────────────────────────────────────────────────────
export const ChatResponseSchema = z.object({
  /** LLM-generated (and guardrail-checked) answer */
  reply: z.string(),

  /** UUID — client must echo this on subsequent turns */
  sessionId: z.string().uuid(),

  /** Profile section IDs cited in the reply, e.g. ["proj-001", "achievement"] */
  sourcesUsed: z.array(z.string()),

  /** Prompt displayed in Frontend feedback widget */
  feedbackPrompt: z.string(),

  /** Thumbs-up/down signal ID — written to SQLite in Phase 3 */
  feedbackId: z.string().uuid(),

  /** True if the guardrail system suppressed or modified the LLM answer */
  guardrailViolation: z.boolean().optional(),
});

/** @typedef {import('zod').infer<typeof ChatRequestSchema>} ChatRequest */
/** @typedef {import('zod').infer<typeof ChatResponseSchema>} ChatResponse */
