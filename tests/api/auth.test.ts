import { describe, it, expect, afterEach } from 'vitest';
import { createTestServer, type TestServer } from './helpers.js';

let server: TestServer;

afterEach(async () => {
  await server?.close();
});

// ---------------------------------------------------------------------------
// Auth middleware
// ---------------------------------------------------------------------------

describe('auth middleware', () => {
  it('allows requests with valid API key', async () => {
    server = await createTestServer();
    const res = await server.fetch('/api/queue/stats');
    expect(res.status).toBe(200);
  });

  it('rejects requests with missing API key', async () => {
    server = await createTestServer();
    const res = await fetch(`${server.baseUrl}/api/queue/stats`);
    expect(res.status).toBe(401);

    const body = await res.json() as { message: string };
    expect(body.message).toContain('Missing');
  });

  it('rejects requests with invalid API key', async () => {
    server = await createTestServer();
    const res = await fetch(`${server.baseUrl}/api/queue/stats`, {
      headers: { 'x-propack-api-key': 'wrong-key' },
    });
    expect(res.status).toBe(401);

    const body = await res.json() as { message: string };
    expect(body.message).toContain('Invalid');
  });

  it('skips auth for GET /health', async () => {
    server = await createTestServer();
    // No API key header
    const res = await fetch(`${server.baseUrl}/health`);
    expect(res.status).toBe(200);
  });

  it('allows all requests when no API key configured', async () => {
    server = await createTestServer({
      config: {
        n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
        github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
        server: { port: 0 },
        queue: { backend: 'sqlite', sqlitePath: ':memory:' },
        sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
        logging: { level: 'info', pretty: false },
      },
    });

    const res = await fetch(`${server.baseUrl}/api/queue/stats`);
    expect(res.status).toBe(200);
  });
});
