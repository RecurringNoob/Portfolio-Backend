/**
 * tests/integration/token-auth.test.js
 * Integration tests for Phase 3: token lifecycle, rate limiting, and new routes.
 *
 * Uses @libsql/client with ':memory:' URL for full test isolation.
 * Mocks context.js and llm-client.js to avoid disk I/O and real API calls.
 */

import { jest, describe, it, expect, beforeAll, afterEach, afterAll } from '@jest/globals';

// ── Mock llm-client.js ────────────────────────────────────────────────────
jest.unstable_mockModule('../../src/llm-client.js', () => ({
  llm: {
    generate:       jest.fn().mockResolvedValue('{"required":["Node.js","PostgreSQL"],"nice_to_have":["Redis"],"role_type":"Backend Engineer"}'),
    generateStream: jest.fn().mockResolvedValue(
      'Alex has strong Node.js experience from CampusChat [proj-001].',
    ),
  },
}));

// ── Mock context.js ───────────────────────────────────────────────────────
jest.unstable_mockModule('../../src/context.js', () => ({
  initContext:          jest.fn().mockResolvedValue(undefined),
  startProfileWatcher:  jest.fn(),
  getProfile: jest.fn().mockReturnValue({
    name:        'Alex Johnson',
    headline:    'Full Stack Developer',
    skills:      ['Node.js', 'Redis', 'MongoDB', 'Python'],
    projects:    [{ id: 'proj-001', title: 'CampusChat', tech: ['Node.js', 'Redis'] }],
    experience:  [{ id: 'exp-001', title: 'Software Engineering Intern', company: 'TechCorp', tech: ['Python', 'FastAPI'] }],
    achievements: ['Top 5% Codeforces'],
  }),
  getProfileVersion: jest.fn().mockReturnValue('cf0e5ed3abc12345'),
  getVisibleProfile: jest.fn().mockImplementation(() => ({
    name:        'Alex Johnson',
    headline:    'Full Stack Developer',
    skills:      ['Node.js', 'Redis', 'MongoDB', 'Python'],
    projects:    [{ id: 'proj-001', title: 'CampusChat', tech: ['Node.js', 'Redis'] }],
    experience:  [{ id: 'exp-001', title: 'Software Engineering Intern', company: 'TechCorp', tech: ['Python', 'FastAPI'] }],
    achievements: ['Top 5% Codeforces'],
  })),
  buildContextForQuery: jest.fn().mockReturnValue({
    mostRelevant:   '<skills>Node.js, Redis</skills>',
    otherSections:  '',
    fullProfile:    '<candidate_profile></candidate_profile>',
    scores:         {},
    profileVersion: 'cf0e5ed3abc12345',
  }),
  getFullProfileXml: jest.fn().mockReturnValue('<candidate_profile></candidate_profile>'),
}));

// ── Isolated database: jest.setup.js points TURSO_DATABASE_URL at a unique temp file ──
delete process.env.TURSO_AUTH_TOKEN;

// ── Dynamic imports after mocks ───────────────────────────────────────────
const { initDb, getDb, _closeDb }                     = await import('../../src/db.js');
const { issueToken, validateToken, revokeToken }       = await import('../../src/services/tokenService.js');
const { _resetRateLimit }                              = await import('../../src/services/rateLimitService.js');
const { _clearAllSessions }                            = await import('../../src/session.js');
const { default: server }                              = await import('../../src/server.js');

// ── Helpers ───────────────────────────────────────────────────────────────

async function post(url, body, headers = {}) {
  return server.inject({
    method:  'POST',
    url,
    headers: { 'Content-Type': 'application/json', ...headers },
    payload: JSON.stringify(body),
  });
}

async function get(url, headers = {}) {
  return server.inject({ method: 'GET', url, headers });
}

async function del(url, headers = {}) {
  return server.inject({ method: 'DELETE', url, headers });
}

const ADMIN_HEADER = { Authorization: `Bearer ${process.env.ADMIN_API_KEY ?? 'test-admin-key-123456789012345678'}` };

// ── Setup / Teardown ──────────────────────────────────────────────────────

beforeAll(async () => {
  await initDb(); // initialise tables
  await server.ready();
});

afterEach(async () => {
  // Clean up all rows between tests for isolation
  const db = getDb();
  await db.batch([
    { sql: 'DELETE FROM tokens' },
    { sql: 'DELETE FROM rate_limits' },
    { sql: 'DELETE FROM feedback' },
  ], 'write');
  _clearAllSessions();
  jest.clearAllMocks();
});

afterAll(() => {
  _closeDb();
});

// ── Token Issuance ────────────────────────────────────────────────────────

describe('POST /student/tokens — issuance', () => {
  it('returns 201 with a tkn_ prefixed tokenId', async () => {
    const res  = await post('/student/tokens', { label: 'Test Recruiter' }, ADMIN_HEADER);
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.tokenId).toMatch(/^tkn_/);
    expect(body.label).toBe('Test Recruiter');
    expect(body.maxUses).toBe(100);
    expect(body.usesCount).toBe(0);
    expect(body.expiresAt).toBeDefined();
  });

  it('returns 401 without ADMIN_API_KEY', async () => {
    const res = await post('/student/tokens', { label: 'Unauthorized' });
    expect(res.statusCode).toBe(401);
  });

  it('returns 401 with wrong ADMIN_API_KEY', async () => {
    const res = await post('/student/tokens', { label: 'Bad Key' }, {
      Authorization: 'Bearer wrong-key',
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 400 when label is missing', async () => {
    const res = await post('/student/tokens', {}, ADMIN_HEADER);
    expect(res.statusCode).toBe(400);
  });

  it('respects custom ttlHours and maxUses', async () => {
    const res  = await post('/student/tokens', { label: 'Custom', ttlHours: 1, maxUses: 5 }, ADMIN_HEADER);
    const body = JSON.parse(res.body);
    expect(body.maxUses).toBe(5);
    const expiresAt = new Date(body.expiresAt).getTime();
    const inOneHour = Date.now() + 3_600_000;
    expect(expiresAt).toBeLessThanOrEqual(inOneHour + 5000); // allow 5s margin
  });
});

// ── Token Revocation ──────────────────────────────────────────────────────

describe('DELETE /student/tokens/:tokenId — revocation', () => {
  it('returns 204 and makes the token invalid', async () => {
    const { tokenId } = await issueToken({ label: 'To Revoke' });

    const delRes = await del(`/student/tokens/${tokenId}`, ADMIN_HEADER);
    expect(delRes.statusCode).toBe(204);

    // Subsequent validateToken should throw 401
    await expect(validateToken(tokenId)).rejects.toThrow('revoked');
  });

  it('returns 404 for already-revoked token', async () => {
    const { tokenId } = await issueToken({ label: 'Double Revoke' });
    await revokeToken(tokenId);

    const res = await del(`/student/tokens/${tokenId}`, ADMIN_HEADER);
    expect(res.statusCode).toBe(404);
  });

  it('returns 401 without admin key', async () => {
    const { tokenId } = await issueToken({ label: 'No Auth Revoke' });
    const res = await del(`/student/tokens/${tokenId}`);
    expect(res.statusCode).toBe(401);
  });
});

// ── Token Listing ─────────────────────────────────────────────────────────

describe('GET /student/tokens — listing', () => {
  it('returns active tokens only', async () => {
    const { tokenId: active }  = await issueToken({ label: 'Active' });
    const { tokenId: revoked } = await issueToken({ label: 'Revoked' });
    await revokeToken(revoked);

    const res    = await get('/student/tokens', ADMIN_HEADER);
    const tokens = JSON.parse(res.body);
    const ids    = tokens.map((t) => t.id);
    expect(ids).toContain(active);
    expect(ids).not.toContain(revoked);
  });
});

// ── Token Validation ──────────────────────────────────────────────────────

describe('tokenService.validateToken()', () => {
  it('throws 401 for unknown token', async () => {
    await expect(validateToken('tkn_nonexistent')).rejects.toThrow();
  });

  it('throws 401 for expired token', async () => {
    const db = getDb();
    const { tokenId } = await issueToken({ label: 'Expired', ttlHours: 1 });
    // Manually set expires_at to the past
    await db.execute({
      sql:  'UPDATE tokens SET expires_at = ? WHERE id = ?',
      args: [Date.now() - 1000, tokenId],
    });
    await expect(validateToken(tokenId)).rejects.toThrow('expired');
  });

  it('throws 401 when max_uses reached', async () => {
    const db = getDb();
    const { tokenId } = await issueToken({ label: 'Max Uses', maxUses: 1 });
    await db.execute({
      sql:  'UPDATE tokens SET uses_count = 1 WHERE id = ?',
      args: [tokenId],
    });
    await expect(validateToken(tokenId)).rejects.toThrow('usage limit');
  });

  it('returns field_overrides as parsed object', async () => {
    const { tokenId } = await issueToken({
      label:          'With Overrides',
      fieldOverrides: { includeGpa: true },
    });
    const record = await validateToken(tokenId);
    expect(record.field_overrides).toEqual({ includeGpa: true });
  });
});

// ── Rate Limiting ─────────────────────────────────────────────────────────

describe('Rate limiting — /job-match', () => {
  it('blocks with 429 when limit is exceeded', async () => {
    const { tokenId } = await issueToken({ label: 'RL Burner' });
    const db = getDb();

    // Manually force the rate limit state to 10 (at the limit)
    await db.execute({
      sql:  `
        INSERT INTO rate_limits (token_id, endpoint, window_start, request_count)
        VALUES (?, '/job-match', ?, 10)
      `,
      args: [tokenId, Date.now()],
    });

    const sampleJD = 'Backend engineer with Node.js and PostgreSQL. ' +
                     'Must have experience. Nice to have Redis.';
    const res = await post('/job-match', { jobDescription: sampleJD }, {
      'X-Consent-Token': tokenId,
    });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(JSON.parse(res.body).error).toContain('Rate limit');
  });
});

// ── Public Routes ─────────────────────────────────────────────────────────

describe('GET /config', () => {
  it('returns 200 with name, headline, greeting, theme', async () => {
    const res  = await get('/config');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.name).toBe('Alex Johnson');
    expect(body.headline).toBe('Full Stack Developer');
    expect(body.greeting).toContain('Alex Johnson');
    expect(body.theme).toHaveProperty('primaryColor');
  });
});

describe('GET /manifest', () => {
  it('returns profileVersion, skills, projectCount', async () => {
    const res  = await get('/manifest');
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.profileVersion).toBe('cf0e5ed3abc12345');
    expect(Array.isArray(body.skills)).toBe(true);
    expect(body.projectCount).toBe(1);
  });

  it('sets Cache-Control: public, max-age=86400', async () => {
    const res = await get('/manifest');
    expect(res.headers['cache-control']).toBe('public, max-age=86400');
  });
});

describe('POST /feedback', () => {
  it('records thumbs_up correctly', async () => {
    const { tokenId } = await issueToken({ label: 'Feedback Test' });
    const res  = await post('/feedback', {
      feedbackId: '00000000-0000-4000-8000-000000000001',
      signal:     'thumbs_up',
    }, { 'X-Consent-Token': tokenId });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.recorded).toBe(true);
    expect(body.id).toBeDefined();
  });

  it('returns 400 for invalid signal', async () => {
    const { tokenId } = await issueToken({ label: 'Bad Signal' });
    const res = await post('/feedback', {
      feedbackId: '00000000-0000-4000-8000-000000000003',
      signal:     'maybe',
    }, { 'X-Consent-Token': tokenId });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /admin/reload', () => {
  it('returns 200 with profileVersion', async () => {
    const res  = await get('/admin/reload', ADMIN_HEADER);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.profileVersion).toBeDefined();
    expect(body.recompiledAt).toBeDefined();
  });

  it('returns 401 without admin key', async () => {
    const res = await get('/admin/reload');
    expect(res.statusCode).toBe(401);
  });
});
