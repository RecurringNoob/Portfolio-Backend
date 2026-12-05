/**
 * jest.setup.js
 * Runs before any test module is loaded (via "setupFiles" in package.json jest config).
 * Sets mock environment variables so config.js can validate without real API keys.
 */

import { tmpdir } from 'os';
import { join } from 'path';

process.env.NODE_ENV = 'test';
process.env.ADMIN_API_KEY = 'test-admin-key-1234567890abcdef';
process.env.GEMINI_API_KEY = 'test-gemini-api-key';
process.env.LLM_PROVIDER = 'gemini';
process.env.RETRIEVAL_MODE = 'full_context';

process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-cloudinary-key';
process.env.CLOUDINARY_API_SECRET = 'test-cloudinary-secret';

// Turso/libSQL replaced the old SQLite path (DATABASE_PATH is no longer read).
// A unique temp FILE per test file, not ':memory:': @libsql/client swaps connections when it
// runs a transaction (db.batch), and a new in-memory connection is a brand-new EMPTY database,
// so tables created by initDb() vanished ("no such table: tokens").
process.env.TURSO_DATABASE_URL =
  `file:${join(tmpdir(), `portfolio-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)}`;

// 64 hex chars = 32 bytes for AES-256-GCM
process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);

process.env.COLD_START_WINDOW_SECONDS = '0';

// General tests must not trip the public-chat limiter; it has its own dedicated tests
// (tests/unit/services/chatLimiter.test.js and tests/integration/chat-limits.test.js).
process.env.RATE_LIMIT_IP_PER_MINUTE = '100000';
process.env.CHAT_GLOBAL_PER_MINUTE   = '100000';
process.env.CHAT_DAILY_LLM_LIMIT     = '100000';
process.env.RELEVANCE_THRESHOLD = '0.2';
