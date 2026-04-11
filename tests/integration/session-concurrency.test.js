/**
 * tests/integration/session-concurrency.test.js
 * Tests for the isProcessing concurrency lock and TTL eviction.
 *
 * These tests use the low-level session.js store directly to avoid
 * the complexity of HTTP-layer concurrent requests in Jest.
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  createSession,
  getSession,
  acquireLock,
  releaseLock,
  deleteSession,
  _clearAllSessions,
  _getSessionCount,
} from '../../src/session.js';
import {
  getOrCreateSession,
  withSessionLock,
  appendTurn,
  formatSessionHistory,
} from '../../src/services/sessionService.js';

// ── Setup ─────────────────────────────────────────────────────────────────

beforeEach(() => {
  _clearAllSessions();
});

afterEach(() => {
  _clearAllSessions();
});

// ── Session CRUD ──────────────────────────────────────────────────────────

describe('session store — CRUD', () => {
  it('createSession() returns a session with a UUID', () => {
    const session = createSession();
    expect(session.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(session.turns).toEqual([]);
    expect(session.tokenCount).toBe(0);
    expect(session.isProcessing).toBe(false);
  });

  it('getSession() returns null for unknown ID', () => {
    expect(getSession('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('deleteSession() removes the session from the store', () => {
    const session = createSession();
    deleteSession(session.sessionId);
    expect(getSession(session.sessionId)).toBeNull();
    expect(_getSessionCount()).toBe(0);
  });

  it('createSession() stores multiple sessions independently', () => {
    createSession();
    createSession();
    expect(_getSessionCount()).toBe(2);
  });
});

// ── Concurrency Lock ──────────────────────────────────────────────────────

describe('concurrency lock', () => {
  it('acquireLock() returns true on first acquire', () => {
    const session = createSession();
    expect(acquireLock(session)).toBe(true);
    expect(session.isProcessing).toBe(true);
  });

  it('acquireLock() returns false when already locked', () => {
    const session = createSession();
    acquireLock(session);
    expect(acquireLock(session)).toBe(false);
  });

  it('releaseLock() frees the lock by sessionId', () => {
    const session = createSession();
    acquireLock(session);
    releaseLock(session.sessionId);
    // Fetch fresh from store
    const fresh = getSession(session.sessionId);
    expect(fresh.isProcessing).toBe(false);
  });
});

// ── withSessionLock ───────────────────────────────────────────────────────

describe('withSessionLock()', () => {
  it('runs the handler and returns its result', async () => {
    const session = getOrCreateSession(null, false);
    const result  = await withSessionLock(session, async () => 'success');
    expect(result).toBe('success');
  });

  it('throws 429 if session is already locked', async () => {
    const session = createSession();
    acquireLock(session); // lock it manually

    await expect(withSessionLock(session, async () => {})).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it('releases the lock in finally — even when handler throws', async () => {
    const session = createSession();

    await expect(
      withSessionLock(session, async () => { throw new Error('handler blew up'); }),
    ).rejects.toThrow('handler blew up');

    // Lock must be released so the next request can proceed
    const fresh = getSession(session.sessionId);
    expect(fresh.isProcessing).toBe(false);
  });

  it('does not leave session locked after successful completion', async () => {
    const session = createSession();
    await withSessionLock(session, async () => 'ok');
    const fresh = getSession(session.sessionId);
    expect(fresh.isProcessing).toBe(false);
  });
});

// ── Session Service ───────────────────────────────────────────────────────

describe('getOrCreateSession()', () => {
  it('creates a new session when sessionId is null', () => {
    const session = getOrCreateSession(null, false);
    expect(session.sessionId).toBeDefined();
    expect(_getSessionCount()).toBe(1);
  });

  it('returns existing session when valid sessionId provided', () => {
    const first  = getOrCreateSession(null,              false);
    const second = getOrCreateSession(first.sessionId,  false);
    expect(second.sessionId).toBe(first.sessionId);
    expect(_getSessionCount()).toBe(1);
  });

  it('creates new session when resetExisting:true', () => {
    const first  = getOrCreateSession(null,              false);
    const second = getOrCreateSession(first.sessionId,  true);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(_getSessionCount()).toBe(1); // old one deleted
  });

  it('creates new session when provided sessionId does not exist', () => {
    const nonExistentId = '00000000-0000-4000-8000-000000000000';
    const session = getOrCreateSession(nonExistentId, false);
    expect(session.sessionId).not.toBe(nonExistentId);
  });
});

describe('appendTurn()', () => {
  it('adds turn to session history', async () => {
    const session = createSession();
    await appendTurn(session.sessionId, 'user', 'Hello!');
    const updated = getSession(session.sessionId);
    expect(updated.turns).toHaveLength(1);
    expect(updated.turns[0].role).toBe('user');
    expect(updated.turns[0].content).toBe('Hello!');
  });

  it('increments tokenCount after appending', async () => {
    const session = createSession();
    expect(session.tokenCount).toBe(0);
    await appendTurn(session.sessionId, 'user', 'a'.repeat(400)); // ~100 tokens
    const updated = getSession(session.sessionId);
    expect(updated.tokenCount).toBeGreaterThan(0);
  });
});

describe('formatSessionHistory()', () => {
  it('returns empty string for empty session', () => {
    const session = createSession();
    expect(formatSessionHistory(session)).toBe('');
  });

  it('formats user and assistant turns correctly', async () => {
    const session = createSession();
    await appendTurn(session.sessionId, 'user',      'Does the candidate know Redis?');
    await appendTurn(session.sessionId, 'assistant', 'Yes — Redis was used in CampusChat [proj-001].');
    const updated  = getSession(session.sessionId);
    const history  = formatSessionHistory(updated);
    expect(history).toContain('Recruiter: Does the candidate know Redis?');
    expect(history).toContain('Assistant: Yes');
  });

  it('formats summary turns with a [Previous conversation summary] prefix', async () => {
    const session = createSession();
    // Directly inject a summary turn
    Object.assign(session, {
      turns: [{ role: 'summary', content: 'Alex discussed Node.js experience.', timestamp: Date.now() }],
    });
    const history = formatSessionHistory(session);
    expect(history).toContain('[Previous conversation summary]:');
  });
});
