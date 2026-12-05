/**
 * tests/integration/cors.test.js
 * CORS_ORIGINS restricts which BROWSER origins may call the API. (config.js reads the env at
 * import time, so it is set before the server is imported.)
 */
import { describe, it, expect, beforeAll } from '@jest/globals';

process.env.CORS_ORIGINS = 'https://portfolio.example.com, https://www.example.org/';

const { default: server } = await import('../../src/server.js');

const preflight = (origin) =>
  server.inject({ method: 'OPTIONS', url: '/chat', headers: origin ? { origin } : {} });

beforeAll(async () => { await server.ready(); });

describe('CORS allowlist', () => {
  it('echoes an allowed origin', async () => {
    const res = await preflight('https://portfolio.example.com');
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://portfolio.example.com');
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it('tolerates a trailing slash in the configured value', async () => {
    const res = await preflight('https://www.example.org');
    expect(res.headers['access-control-allow-origin']).toBe('https://www.example.org');
  });

  it('does not grant other origins', async () => {
    const res = await preflight('https://evil.example.net');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never answers with a wildcard once an allowlist is set', async () => {
    const res = await preflight('https://evil.example.net');
    expect(res.headers['access-control-allow-origin']).not.toBe('*');
  });

  it('/health stays reachable', async () => {
    const res = await server.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
  });
});
