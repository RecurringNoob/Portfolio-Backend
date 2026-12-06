/**
 * src/config.js
 * Validates all required environment variables using Zod.
 * Exports a single frozen config object and LLM model constants.
 * Fails fast at startup if required vars are missing.
 */

import { z } from 'zod';

const isTest = process.env.NODE_ENV === 'test';

// In test mode, secrets are optional (jest.setup.js provides mocks).
// In production, all required fields must be present.
const envSchema = z.object({
  PORT: z.string().default('3000').transform(Number),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // ── Auth ────────────────────────────────────────────────
  ADMIN_API_KEY: isTest
    ? z.string().default('test-admin-key-123456789012345678')
    : z.string().min(16, 'ADMIN_API_KEY must be at least 16 characters'),

  // ── LLM ─────────────────────────────────────────────────
  LLM_PROVIDER: z.enum(['gemini']).default('gemini'),
  GEMINI_API_KEY: isTest
    ? z.string().default('test-gemini-key')
    : z.string().min(1, 'GEMINI_API_KEY is required'),

  // ── Retrieval ────────────────────────────────────────────
  RETRIEVAL_MODE: z.enum(['full_context', 'rag']).default('full_context'),

  // ── Pinecone (required only in RAG mode) ─────────────────
  PINECONE_API_KEY: z.string().optional(),
  PINECONE_INDEX_NAME: z.string().optional(),
  PINECONE_ENVIRONMENT: z.string().default('us-east-1'),

  // ── Cloudinary ───────────────────────────────────────────
  CLOUDINARY_CLOUD_NAME: isTest
    ? z.string().default('test-cloud')
    : z.string().min(1, 'CLOUDINARY_CLOUD_NAME is required'),
  CLOUDINARY_API_KEY: isTest
    ? z.string().default('test-key')
    : z.string().min(1, 'CLOUDINARY_API_KEY is required'),
  CLOUDINARY_API_SECRET: isTest
    ? z.string().default('test-secret')
    : z.string().min(1, 'CLOUDINARY_API_SECRET is required'),

  // ── Database (Turso / LibSQL) ─────────────────────────
  // Supports three modes from one package:
  //   :memory:                   ← Jest tests (no auth needed)
  //   file:./data/chatbot.db     ← local dev  (no auth needed)
  //   libsql://db.turso.io       ← Turso cloud (requires TURSO_AUTH_TOKEN)
  TURSO_DATABASE_URL: z.string().default('file:./data/chatbot.db'),
  TURSO_AUTH_TOKEN:   z.string().optional(),

  // ── Token Encryption (AES-256-GCM — 32 bytes = 64 hex chars) ──
  TOKEN_ENCRYPTION_KEY: z.string().length(64).optional(),

  // ── Rate Limiting ────────────────────────────────────────
  RATE_LIMIT_SESSION_MAX: z.string().default('30').transform(Number),
  RATE_LIMIT_TOKEN_DAILY_MAX: z.string().default('100').transform(Number),
  RATE_LIMIT_RESUME_DAILY_MAX: z.string().default('5').transform(Number),
  RATE_LIMIT_IP_PER_MINUTE: z.string().default('20').transform(Number),

  // ── RAG Hybrid Search Weights ────────────────────────────
  RAG_SEMANTIC_WEIGHT: z.string().default('0.6').transform(Number),
  RAG_BM25_WEIGHT: z.string().default('0.3').transform(Number),
  RAG_RECENCY_WEIGHT: z.string().default('0.1').transform(Number),
  RAG_TOP_K: z.string().default('20').transform(Number),

  // ── Context Relevance ────────────────────────────────────
  RELEVANCE_THRESHOLD: z.string().default('0.2').transform(Number),

  // ── Public chat abuse protection ─────────────────────────
  // (per-IP and per-session limits reuse RATE_LIMIT_IP_PER_MINUTE / RATE_LIMIT_SESSION_MAX above;
  //  the session limit is per HOUR)
  CHAT_GLOBAL_PER_MINUTE: z.string().default('60').transform(Number),
  CHAT_DAILY_LLM_LIMIT:   z.string().default('800').transform(Number),

  // ── Other public endpoints (no consent token needed) ─────
  FEEDBACK_IP_PER_HOUR:   z.string().default('30').transform(Number),  // thumbs up/down per IP
  JOB_MATCH_IP_PER_HOUR:  z.string().default('5').transform(Number),   // anonymous /job-match per IP
  JOB_MATCH_DAILY_LIMIT:  z.string().default('40').transform(Number),  // anonymous /job-match LLM runs per UTC day

  // ── Deployment ───────────────────────────────────────────
  // Public URL of the portfolio website (used for resume/contact/source links in replies).
  PORTFOLIO_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional()),
  // Comma-separated browser origins allowed to call the API. Unset = any origin (*).
  CORS_ORIGINS: z.string().optional(),
  // Fastify trustProxy: "true", "false", or a number of proxy hops. Unset = true in production.
  TRUST_PROXY: z.string().optional(),

  // ── Cold Start Protection (legacy, off by default) ───────
  // The server only starts listening AFTER the database and profile are loaded, so there is
  // nothing left to protect. Render's own wake-up delay is separate and not affected by this.
  COLD_START_WINDOW_SECONDS: z.string().default('0').transform(Number),
});

let config;
try {
  config = Object.freeze(envSchema.parse(process.env));
} catch (err) {
  console.error('❌  Invalid environment configuration — server cannot start.');
  if (err.flatten) {
    const { fieldErrors } = err.flatten();
    for (const [field, messages] of Object.entries(fieldErrors)) {
      console.error(`   ${field}: ${messages.join(', ')}`);
    }
  } else {
    console.error(err.message);
  }
  process.exit(1);
}

/**
 * LLM model identifiers used throughout the codebase.
 * All LLM calls must go through src/llm-client.js — never import the SDK directly.
 * See Section 11.1 of the design document for routing rationale.
 */
export const MODELS = Object.freeze({
  /** Gemini 2.5 Flash — primary model for chat + resume (1.5/2.0 retired April 2026) */
  PRIMARY: 'gemini-2.5-flash',
  /** Gemini 2.5 Flash — auxiliary tasks: JD parsing, summarization, guardrail verifier */
  AUXILIARY: 'gemini-2.5-flash',
});

export default config;
