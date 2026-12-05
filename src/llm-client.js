/**
 * src/llm-client.js
 * ─────────────────────────────────────────────────────────────
 * LLM Abstraction Layer — ALL Gemini calls MUST go through this module.
 * No other file in this codebase imports from @google/generative-ai directly.
 *
 * Design rationale: Section 2.3 of the design document.
 * Decouples the rest of the codebase from Gemini-specific API signatures,
 * making provider swaps trivial.
 *
 * Usage:
 *   import { llm } from './llm-client.js';
 *   const text = await llm.generate({ model: MODELS.PRIMARY, prompt, systemPrompt });
 *   await llm.generateStream({ model: MODELS.PRIMARY, prompt, systemPrompt, onChunk });
 */

import { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } from '@google/generative-ai';
import { withRetry, withTimeout } from './utils/resilience.js';

// ── Safety settings ────────────────────────────────────────────────────────
// Turn off Gemini's built-in safety filters for our use case.
// Our own guardrail layer (guardrailService.js) handles content validation.
const SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_NONE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_NONE },
];

class LLMClient {
  /**
   * @param {string} [provider='gemini'] - LLM provider identifier
   */
  constructor(provider = 'gemini') {
    this.provider = provider;
    this._client = this._init(provider);
  }

  /**
   * Initialises the underlying SDK client.
   * @param {string} provider
   * @returns {*} Provider SDK instance
   */
  _init(provider) {
    switch (provider) {
      case 'gemini':
        if (!process.env.GEMINI_API_KEY) {
          throw new Error('GEMINI_API_KEY environment variable is not set.');
        }
        return new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
      // Future providers:
      // case 'openai': return new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      // case 'anthropic': return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
      default:
        throw new Error(`Unknown LLM provider: ${provider}`);
    }
  }

  /**
   * Generates a complete (non-streaming) response.
   *
   * @param {object} options
   * @param {string} options.model        - Model identifier (use MODELS.PRIMARY / MODELS.AUXILIARY)
   * @param {string} options.prompt       - User-facing prompt
   * @param {string} [options.systemPrompt] - System instruction
   * @param {number} [options.temperature=0.3]
   * @param {number} [options.maxTokens=1000]
   * @param {number} [options.timeoutMs=20000] - Per-attempt timeout. Transient errors (429/503/network) are retried once.
   * @returns {Promise<string>} Generated text
   */
  async generate({ model, prompt, systemPrompt, temperature = 0.3, maxTokens = 1000, timeoutMs = 20_000 }) {
    switch (this.provider) {
      case 'gemini':
        return this._geminiGenerate(model, prompt, systemPrompt, temperature, maxTokens, timeoutMs);
      default:
        throw new Error(`generate() not implemented for provider: ${this.provider}`);
    }
  }

  /**
   * Generates a streaming response, calling onChunk for each text chunk.
   * Returns the full accumulated text when streaming completes.
   *
   * @param {object} options
   * @param {string} options.model
   * @param {string} options.prompt
   * @param {string} [options.systemPrompt]
   * @param {number} [options.temperature=0.3]
   * @param {number} [options.maxTokens=2000]
   * @param {(chunk: string) => void} options.onChunk - Called with each text chunk
   * @param {number} [options.timeoutMs=30000] - Per-attempt timeout.
   * @returns {Promise<string>} Full accumulated text
   */
  async generateStream({ model, prompt, systemPrompt, temperature = 0.3, maxTokens = 2000, onChunk, timeoutMs = 30_000 }) {
    switch (this.provider) {
      case 'gemini':
        return this._geminiStream(model, prompt, systemPrompt, temperature, maxTokens, onChunk, timeoutMs);
      default:
        throw new Error(`generateStream() not implemented for provider: ${this.provider}`);
    }
  }

  // ── Gemini implementation ──────────────────────────────────────────────

  /**
   * @private
   */
  async _geminiGenerate(model, prompt, systemPrompt, temperature, maxTokens, timeoutMs) {
    const genModel = this._client.getGenerativeModel({
      model,
      ...(systemPrompt ? { systemInstruction: systemPrompt } : {}),
      generationConfig: { temperature, maxOutputTokens: maxTokens },
      safetySettings: SAFETY_SETTINGS,
    });

    return withRetry(() => withTimeout(async () => {
      const result = await genModel.generateContent(prompt);
      return result.response.text();
    }, timeoutMs));
  }

  /**
   * @private
   */
  async _geminiStream(model, prompt, systemPrompt, temperature, maxTokens, onChunk, timeoutMs) {
    const genModel = this._client.getGenerativeModel({
      model,
      ...(systemPrompt ? { systemInstruction: systemPrompt } : {}),
      generationConfig: { temperature, maxOutputTokens: maxTokens },
      safetySettings: SAFETY_SETTINGS,
    });

    const run = () => withTimeout(async () => {
      const result = await genModel.generateContentStream(prompt);
      let fullText = '';

      for await (const chunk of result.stream) {
        const text = chunk.text();
        fullText += text;
        if (onChunk) onChunk(text);
      }

      return fullText;
    }, timeoutMs);

    // Retrying after chunks were already pushed to a consumer would duplicate output,
    // so only retry when nobody is listening to the stream.
    return onChunk ? run() : withRetry(run);
  }
}

// ── Singleton export ───────────────────────────────────────────────────────
// The rest of the codebase imports this singleton.
// Provider is controlled by LLM_PROVIDER env var (default: 'gemini').
export const llm = new LLMClient(process.env.LLM_PROVIDER ?? 'gemini');
