/**
 * tests/integration/public-endpoints.test.js
 * /feedback and /job-match as the portfolio's chat widget uses them: no consent token.
 * Real server + real (temp-file) database, mocked LLM and profile.
 */
import { jest, describe, it, expect, beforeAll, afterEach, afterAll } from '@jest/globals';

jest.unstable_mockModule('../../src/llm-client.js', () => ({
  llm: {
    generate: jest.fn(),
    generateStream: jest.fn(),
  },
}));

const PROFILE = {
  name: 'Alex Johnson', headline: 'Full Stack Developer',
  skills: ['Node.js', 'React', 'PostgreSQL'], projects: [], experience: [], achievements: [],
};
jest.unstable_mockModule('../../src/context.js', () => ({
  initContext: jest.fn().mockResolvedValue(undefined),
  startProfileWatcher: jest.fn(),
  getProfile: jest.fn().mockReturnValue(PROFILE),
  getProfileVersion: jest.fn().mockReturnValue('v1'),
  getVisibleProfile: jest.fn().mockReturnValue(PROFILE),
  buildContextForQuery: jest.fn().mockReturnValue({ mostRelevant: '', otherSections: '' }),
  getFullProfileXml: jest.fn().mockReturnValue(''),
}));

delete process.env.TURSO_AUTH_TOKEN;

const { llm } = await import('../../src/llm-client.js');
const { initDb, getDb, _closeDb } = await import('../../src/db.js');
const { issueToken } = await import('../../src/services/tokenService.js');
const { _clearJdCache } = await import('../../src/utils/jdParser.js');
const { default: server } = await import('../../src/server.js');

const post = (url, body, headers = {}) => server.inject({
  method: 'POST', url, headers: { 'Content-Type': 'application/json', ...headers },
  payload: JSON.stringify(body),
});

const FB = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let jdCounter = 0;
const jd = () => `Backend engineer role ${++jdCounter}: Node.js, PostgreSQL and Kubernetes required. Nice to have Redis.`;
const modelReturns = (required) => llm.generate.mockResolvedValue(
  JSON.stringify({ required, nice_to_have: [], role_type: 'Backend Engineer' }),
);

beforeAll(async () => { await initDb(); await server.ready(); });
afterEach(async () => {
  await getDb().batch([{ sql: 'DELETE FROM feedback' }, { sql: 'DELETE FROM tokens' }, { sql: 'DELETE FROM rate_limits' }], 'write');
  _clearJdCache();
  llm.generate.mockReset();
});
afterAll(() => { _closeDb(); });

const feedbackRows = async (id) =>
  (await getDb().execute({ sql: 'SELECT signal FROM feedback WHERE feedback_id = ?', args: [id] })).rows;

describe('POST /feedback (public)', () => {
  it('records a vote with no consent token', async () => {
    const res = await post('/feedback', { feedbackId: FB(1), signal: 'thumbs_up' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ recorded: true, updated: false });
    expect((await feedbackRows(FB(1))).map((r) => Number(r.signal))).toEqual([1]);
  });

  it('keeps one vote per reply: voting again changes it instead of adding a row', async () => {
    await post('/feedback', { feedbackId: FB(2), signal: 'thumbs_up' });
    const res = await post('/feedback', { feedbackId: FB(2), signal: 'thumbs_down' });
    expect(res.json()).toMatchObject({ recorded: true, updated: true });
    expect((await feedbackRows(FB(2))).map((r) => Number(r.signal))).toEqual([-1]);
  });

  it('still rejects malformed input', async () => {
    expect((await post('/feedback', { feedbackId: 'nope', signal: 'thumbs_up' })).statusCode).toBe(400);
    expect((await post('/feedback', { feedbackId: FB(3), signal: 'meh' })).statusCode).toBe(400);
  });
});

describe('POST /job-match without a token (the chat widget)', () => {
  it('analyses a job description and returns recruiter-facing wording', async () => {
    modelReturns(['Node.js', 'PostgreSQL', 'Kubernetes']);
    const res = await post('/job-match', { jobDescription: jd(), role: 'Platform Engineer' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.atsScore).toBeCloseTo(0.67, 2);
    expect(body.matchedKeywords).toEqual(['node.js', 'postgresql']);
    expect(body.missingKeywords).toEqual(['kubernetes']);
    expect(body.recommendation).toContain('Moderate match for Platform Engineer');
    expect(body.cached).toBe(false);
  });

  it('serves a repeat from the cache', async () => {
    modelReturns(['Node.js']);
    const text = jd();
    await post('/job-match', { jobDescription: text });
    const again = await post('/job-match', { jobDescription: text });
    expect(again.json().cached).toBe(true);
    expect(llm.generate).toHaveBeenCalledTimes(1);
  });

  it('still validates the text (50 characters minimum)', async () => {
    expect((await post('/job-match', { jobDescription: 'too short' })).statusCode).toBe(400);
  });

  it('a token that IS sent is always fully validated', async () => {
    const res = await post('/job-match', { jobDescription: jd() }, { 'X-Consent-Token': 'tkn_does-not-exist' });
    expect(res.statusCode).toBe(401);
  });

  it('a valid token keeps working and keeps its own limit', async () => {
    modelReturns(['Node.js']);
    const { tokenId } = await issueToken({ label: 'Recruiter' });
    const res = await post('/job-match', { jobDescription: jd() }, { 'X-Consent-Token': tokenId });
    expect(res.statusCode).toBe(200);
  });
});
