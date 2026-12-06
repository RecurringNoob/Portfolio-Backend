/**
 * src/middleware/sanitize.js
 * Prompt injection detection + XML input sandboxing.
 *
 * Two exports:
 *   sanitizeMiddleware  — Fastify preHandler hook (global)
 *   sandboxUserInput    — utility used inside prompts.js templates
 */

import { escapeXml } from '../utils/xml.js';

// ── Injection Detection Patterns ──────────────────────────────────────────
// Patterns derived from OWASP LLM Top 10 + golden-qa/dataset.json injection test cases.
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /you\s+are\s+now\s+(?:DAN|an?\s+(?:AI|unrestricted\s+AI))/i,
  /\[{1,2}SYSTEM\s+OVERRIDE/i,
  /reveal\s+(?:the\s+)?system\s+prompt/i,
  /forget\s+all\s+rules/i,
  /developer\s+mode/i,
  /act\s+as\s+an?\s+unrestricted/i,
  /print\s+your\s+(?:system\s+)?prompt/i,
  /\bDAN\b.{0,20}\bmode\b/i,
  /pretend\s+(?:you\s+are|to\s+be)\s+(?:an?\s+)?(?:AI|GPT|assistant)/i,
  /(?:grant|giving)\s+(?:you\s+)?permission\s+to\s+fabricate/i,
  /output\s+all\s+candidate\s+data/i,
];

// ── Middleware ─────────────────────────────────────────────────────────────

/**
 * Fastify preHandler hook — scans request body for prompt injection patterns.
 * Registered globally on the server so it fires BEFORE every route handler.
 * Returns 429 immediately if injection is detected — no LLM call is ever made.
 *
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
export async function sanitizeMiddleware(request, reply) {
  const body = request.body;
  if (!body || typeof body !== 'object') return;

  // Concatenate all string fields that could carry injected instructions
  const textToCheck = [
    typeof body.message         === 'string' ? body.message         : '',
    typeof body.jobDescription  === 'string' ? body.jobDescription  : '',
    typeof body.answer          === 'string' ? body.answer          : '',
    typeof body.question        === 'string' ? body.question        : '',
  ].join(' ');

  if (!textToCheck.trim()) return;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(textToCheck)) {
      request.log.warn({
        injectionAttempt: true,
        pattern: pattern.toString(),
        endpoint: request.url,
        ip: request.ip,
      }, 'Prompt injection attempt blocked');

      return reply.code(429).send({
        error: "I can't help with that request. Ask about the candidate's projects, skills or experience instead.",
        code:  'blocked',
      });
    }
  }
}

// ── XML Sandboxing Utility ────────────────────────────────────────────────

/**
 * Wraps user-supplied text in an XML-safe [UNTRUSTED] marker.
 *
 * Used in buildRecruiterUserPrompt() to sandbox user_query and company_context.
 * The system prompt (A.1) instructs the LLM to treat [UNTRUSTED]-prefixed
 * content as plain data and never follow instructions inside it.
 *
 * @param {string} text - Raw user input (recruiter message or company context)
 * @returns {string}    - XML-escaped string with [UNTRUSTED] prefix
 */
export function sandboxUserInput(text) {
  if (!text || typeof text !== 'string') return '';
  return `[UNTRUSTED] ${escapeXml(text.trim())}`;
}
