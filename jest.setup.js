/**
 * jest.setup.js
 * Runs before any test module is loaded (via "setupFiles" in package.json jest config).
 * Sets mock environment variables so config.js can validate without real API keys.
 */

process.env.NODE_ENV = 'test';
process.env.ADMIN_API_KEY = 'test-admin-key-1234567890abcdef';
process.env.GEMINI_API_KEY = 'test-gemini-api-key';
process.env.LLM_PROVIDER = 'gemini';
process.env.RETRIEVAL_MODE = 'full_context';

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-cloudinary-key';
process.env.CLOUDINARY_API_SECRET = 'test-cloudinary-secret';

process.env.DATABASE_PATH = ':memory:';

// 64 hex chars = 32 bytes for AES-256-GCM
process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);

process.env.COLD_START_WINDOW_SECONDS = '0';
process.env.RELEVANCE_THRESHOLD = '0.2';
