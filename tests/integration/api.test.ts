import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import pino from 'pino';
import { createMockN8nServer, makeWorkflow, type MockN8nServer } from '../helpers/mockN8n.js';
import { createMockGitHubServer, type MockGitHubServer } from '../helpers/mockGitHub.js';
import { N8nClient } from '../../src/n8n/client.js';
import { GitHubClient } from '../../src/github/client.js';
import { SyncStateManager } from '../../src/sync/state.js';
import { SyncEngine } from '../../src/sync/engine.js';
import { QueueManager } from '../../src/queue/manager.js';
import { createServer, type ServerDeps } from '../../src/api/server.js';
import type { Config } from '../../src/config/schema.js';

const logger = pino({ level: 'silent' });

function makeConfig(sqlitePath: string): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port: 0, apiKey: 'test-api-key' },
    queue: { backend: 'sqlite', sqlitePath },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
  };
}

describe('Integration: API', () => {
  let mockN8n: MockN8nServer;
  let mockGitHub: MockGitHubServer;
  let n8nClient: N8nClient;
  let githubClient: GitHubClient;
  let stateManager: SyncStateManager;
  let syncEngine: SyncEngine;
  let queueManager: QueueManager;
  let tmpDir: string;
  let baseUrl: string;
  let server: http.Server;

  const apiFetch = (path: string, init?: RequestInit) =>
    fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'x-propack-api-key': 'test-api-key',
        'Content-Type': 'application/json',
        ...init?.headers,
      },
    });

  beforeAll(async () => {
    mockN8n = await createMockN8nServer();
    mockGitHub = await createMockGitHubServer();
  });

  afterAll(async () => {
    await mockN8n.close();
    await mockGitHub.close();
  });

  beforeEach(async () => {
    mockN8n.reset();
    mockGitHub.reset();

    tmpDir = mkdtempSync(join(tmpdir(), 'propack-api-'));
    const dbPath = join(tmpDir, 'test.db');
    const config = makeConfig(dbPath);

    n8nClient = new N8nClient(mockN8n.url, 'test-key', {
      logger, maxAttempts: 1, baseDelayMs: 0, timeoutMs: 5_000,
    });

    githubClient = new GitHubClient(
      'test-token', 'test-owner', 'test-repo', 'main',
      { logger, maxAttempts: 1, baseDelayMs: 0, timeoutMs: 5_000 },
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access
    (githubClient as any).buildUrl = (path: string, query?: Record<string, string>) => {
      const full = `${mockGitHub.url}${path}`;
      const parsed = new URL(full);
      if (query) for (const [k, v] of Object.entries(query)) parsed.searchParams.set(k, v);
      return parsed.toString();
    };

    stateManager = new SyncStateManager(dbPath, logger);
    syncEngine = new SyncEngine(logger, n8nClient, githubClient, stateManager, 'workflows');

    queueManager = new QueueManager(config, logger);
    await queueManager.initialize();

    const deps: ServerDeps = {
      config,
      logger,
      n8n: n8nClient,
      github: githubClient,
      syncEngine,
      queueManager,
      dbHealthy: () => true,
    };

    const { app } = createServer(deps);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await queueManager.shutdown();
    try { stateManager.close(); } catch { /* may already be closed */ }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  // -----------------------------------------------------------------------
  // Health
  // -----------------------------------------------------------------------

  it('GET /health should return status', async () => {
    const res = await apiFetch('/health');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.checks).toBeDefined();
  });

  it('GET /health should not require auth', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
  });

  // -----------------------------------------------------------------------
  // Auth
  // -----------------------------------------------------------------------

  it('should reject requests without API key', async () => {
    const res = await fetch(`${baseUrl}/api/sync/status`);
    expect(res.status).toBe(401);
  });

  it('should reject requests with wrong API key', async () => {
    const res = await fetch(`${baseUrl}/api/sync/status`, {
      headers: { 'x-propack-api-key': 'wrong-key' },
    });
    expect(res.status).toBe(401);
  });

  // -----------------------------------------------------------------------
  // Sync endpoints
  // -----------------------------------------------------------------------

  it('POST /api/sync should trigger full sync', async () => {
    mockN8n.state.workflows.set('1', makeWorkflow('1', 'Test'));

    const res = await apiFetch('/api/sync', { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.created).toBe(1);
  });

  it('POST /api/sync/:id should sync single workflow', async () => {
    mockN8n.state.workflows.set('5', makeWorkflow('5', 'Single'));

    const res = await apiFetch('/api/sync/5', { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.action).toBe('created');
  });

  it('GET /api/sync/status should return sync status', async () => {
    const res = await apiFetch('/api/sync/status');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.inProgress).toBe(false);
  });

  // -----------------------------------------------------------------------
  // Queue endpoints
  // -----------------------------------------------------------------------

  it('POST /api/queue/enqueue should create a job', async () => {
    const res = await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({ workflowId: 'wf-1' }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as Record<string, unknown>;
    expect(body.workflowId).toBe('wf-1');
    expect(body.status).toBe('pending');
  });

  it('POST /api/queue/enqueue should validate input', async () => {
    const res = await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({}), // missing workflowId
    });
    expect(res.status).toBe(400);
    const body = await res.json() as Record<string, unknown>;
    expect(body.error).toBe('ValidationError');
  });

  it('GET /api/queue/jobs should list jobs', async () => {
    await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({ workflowId: 'wf-1' }),
    });

    const res = await apiFetch('/api/queue/jobs');
    expect(res.status).toBe(200);
    const body = await res.json() as { count: number; jobs: unknown[] };
    expect(body.count).toBe(1);
    expect(body.jobs).toHaveLength(1);
  });

  it('GET /api/queue/stats should return stats', async () => {
    await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({ workflowId: 'wf-1' }),
    });

    const res = await apiFetch('/api/queue/stats');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.pending).toBe(1);
    expect(body.total).toBe(1);
  });

  it('DELETE /api/queue/jobs/:id should cancel a job', async () => {
    const createRes = await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({ workflowId: 'wf-1' }),
    });
    const job = await createRes.json() as { id: string };

    const res = await apiFetch(`/api/queue/jobs/${job.id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
  });

  it('POST /api/queue/bulk-enqueue should create multiple jobs', async () => {
    const res = await apiFetch('/api/queue/bulk-enqueue', {
      method: 'POST',
      body: JSON.stringify({
        jobs: [
          { workflowId: 'wf-1' },
          { workflowId: 'wf-2', priority: 5 },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { count: number };
    expect(body.count).toBe(2);
  });

  // -----------------------------------------------------------------------
  // Workflow endpoints
  // -----------------------------------------------------------------------

  it('GET /api/workflows should list n8n workflows', async () => {
    mockN8n.state.workflows.set('1', makeWorkflow('1', 'Test'));

    const res = await apiFetch('/api/workflows');
    expect(res.status).toBe(200);
    const body = await res.json() as { count: number };
    expect(body.count).toBe(1);
  });

  // -----------------------------------------------------------------------
  // Metrics
  // -----------------------------------------------------------------------

  it('GET /api/metrics should return JSON by default', async () => {
    const res = await apiFetch('/api/metrics');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.uptime_seconds).toBeDefined();
    expect(body.counters).toBeDefined();
  });

  it('GET /api/metrics?format=prometheus should return text', async () => {
    const res = await apiFetch('/api/metrics?format=prometheus');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('uptime_seconds');
  });

  // -----------------------------------------------------------------------
  // Security headers
  // -----------------------------------------------------------------------

  it('should set security headers on responses', async () => {
    const res = await apiFetch('/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  // -----------------------------------------------------------------------
  // 404
  // -----------------------------------------------------------------------

  it('should return 404 for unknown routes', async () => {
    const res = await apiFetch('/api/nonexistent');
    expect(res.status).toBe(404);
    const body = await res.json() as Record<string, unknown>;
    expect(body.error).toBe('NotFound');
  });
});
