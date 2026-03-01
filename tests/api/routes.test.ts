/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import {
  createTestServer,
  mockN8n,
  mockGitHub,
  mockSyncEngine,
  mockQueueManager,
  makeConfig,
  logger,
  type TestServer,
} from './helpers.js';
import { resetSyncState } from '../../src/api/routes/sync.js';
import { QueueError } from '../../src/core/errors.js';

let server: TestServer;
let n8n: ReturnType<typeof mockN8n>;
let github: ReturnType<typeof mockGitHub>;
let sync: ReturnType<typeof mockSyncEngine>;
let queue: ReturnType<typeof mockQueueManager>;

beforeEach(async () => {
  resetSyncState();
  n8n = mockN8n();
  github = mockGitHub();
  sync = mockSyncEngine();
  queue = mockQueueManager();

  server = await createTestServer({
    config: makeConfig(),
    logger,
    n8n: n8n as never,
    github: github as never,
    syncEngine: sync as never,
    queueManager: queue as never,
    dbHealthy: () => true,
  });
});

afterEach(async () => {
  await server?.close();
});

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

describe('GET /health', () => {
  it('returns ok when all checks pass', async () => {
    const res = await fetch(`${server.baseUrl}/health`);
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.checks).toEqual({ n8n: true, github: true, database: true });
    expect(body.uptime).toBeTypeOf('number');
    expect(body.version).toBeTruthy();
  });

  it('returns degraded when n8n is down', async () => {
    n8n.healthCheck.mockResolvedValueOnce(false);

    const res = await fetch(`${server.baseUrl}/health`);
    expect(res.status).toBe(503);

    const body = await res.json() as Record<string, unknown>;
    expect(body.status).toBe('degraded');
  });

  it('returns error when everything is down', async () => {
    await server.close();

    n8n = mockN8n();
    github = mockGitHub();
    n8n.healthCheck.mockResolvedValue(false);
    github.healthCheck.mockResolvedValue(false);

    server = await createTestServer({
      config: makeConfig(),
      logger,
      n8n: n8n as never,
      github: github as never,
      syncEngine: sync as never,
      queueManager: queue as never,
      dbHealthy: () => false,
    });

    const res = await fetch(`${server.baseUrl}/health`);
    expect(res.status).toBe(503);

    const body = await res.json() as Record<string, unknown>;
    expect(body.status).toBe('error');
  });
});

// ---------------------------------------------------------------------------
// Sync routes
// ---------------------------------------------------------------------------

describe('POST /api/sync', () => {
  it('triggers full sync and returns report', async () => {
    const res = await server.fetch('/api/sync', { method: 'POST' });
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.created).toBe(1);
    expect(body.unchanged).toBe(2);
    expect(sync.syncAll).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/sync/:id', () => {
  it('syncs a single workflow', async () => {
    const res = await server.fetch('/api/sync/42', { method: 'POST' });
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.action).toBe('updated');
    expect(sync.syncOne).toHaveBeenCalledWith('42');
  });
});

describe('POST /api/restore/:id', () => {
  it('restores from GitHub HEAD', async () => {
    const res = await server.fetch('/api/restore/5', { method: 'POST' });
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.workflowId).toBe('5');
    expect(sync.restoreFromGitHub).toHaveBeenCalledWith('5');
  });
});

describe('POST /api/restore/:id/:sha', () => {
  it('restores from specific commit', async () => {
    const res = await server.fetch('/api/restore/5/abc123', { method: 'POST' });
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.commitSha).toBe('abc123');
    expect(sync.restoreFromGitHub).toHaveBeenCalledWith('5', 'abc123');
  });
});

describe('GET /api/sync/status', () => {
  it('returns sync status', async () => {
    const res = await server.fetch('/api/sync/status');
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.inProgress).toBe(false);
    expect(body.lastSync).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Queue routes
// ---------------------------------------------------------------------------

describe('POST /api/queue/enqueue', () => {
  it('enqueues a job', async () => {
    const res = await server.fetch('/api/queue/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-propack-api-key': 'test-api-key' },
      body: JSON.stringify({ workflowId: 'wf-1' }),
    });
    expect(res.status).toBe(201);

    const body = await res.json() as Record<string, unknown>;
    expect(body.workflowId).toBe('wf-1');
    expect(queue.enqueue).toHaveBeenCalled();
  });

  it('rejects invalid body', async () => {
    const res = await server.fetch('/api/queue/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-propack-api-key': 'test-api-key' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);

    const body = await res.json() as Record<string, unknown>;
    expect(body.error).toBe('ValidationError');
  });

  it('accepts optional fields', async () => {
    const res = await server.fetch('/api/queue/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-propack-api-key': 'test-api-key' },
      body: JSON.stringify({
        workflowId: 'wf-1',
        priority: 5,
        maxAttempts: 5,
        tags: ['urgent'],
      }),
    });
    expect(res.status).toBe(201);
  });
});

describe('POST /api/queue/bulk-enqueue', () => {
  it('enqueues multiple jobs', async () => {
    const res = await server.fetch('/api/queue/bulk-enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-propack-api-key': 'test-api-key' },
      body: JSON.stringify({
        jobs: [{ workflowId: 'wf-1' }, { workflowId: 'wf-2' }],
      }),
    });
    expect(res.status).toBe(201);

    const body = await res.json() as { count: number };
    expect(body.count).toBe(1); // Mock returns 1 job
  });
});

describe('GET /api/queue/jobs', () => {
  it('lists jobs', async () => {
    const res = await server.fetch('/api/queue/jobs');
    expect(res.status).toBe(200);

    const body = await res.json() as { count: number };
    expect(body.count).toBe(1);
  });

  it('accepts filter parameters', async () => {
    const res = await server.fetch('/api/queue/jobs?status=pending&limit=10');
    expect(res.status).toBe(200);
    expect(queue.listJobs).toHaveBeenCalled();
  });
});

describe('GET /api/queue/jobs/:id', () => {
  it('returns a job by id', async () => {
    const res = await server.fetch('/api/queue/jobs/job-1');
    expect(res.status).toBe(200);

    const body = await res.json() as { id: string };
    expect(body.id).toBe('job-1');
  });

  it('returns 404 for non-existent job', async () => {
    queue.getJob.mockReturnValueOnce(null);

    const res = await server.fetch('/api/queue/jobs/nonexistent');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/queue/jobs/:id/retry', () => {
  it('retries a failed job', async () => {
    const res = await server.fetch('/api/queue/jobs/job-1/retry', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(queue.retry).toHaveBeenCalledWith('job-1');
  });

  it('returns error for non-failed job', async () => {
    queue.retry.mockImplementationOnce(() => {
      throw new QueueError('Job not found or not in failed state');
    });

    const res = await server.fetch('/api/queue/jobs/job-1/retry', { method: 'POST' });
    expect(res.status).toBe(500);
  });
});

describe('POST /api/queue/retry-all', () => {
  it('retries all failed jobs', async () => {
    const res = await server.fetch('/api/queue/retry-all', { method: 'POST' });
    expect(res.status).toBe(200);

    const body = await res.json() as { retriedCount: number };
    expect(body.retriedCount).toBe(3);
  });
});

describe('DELETE /api/queue/jobs/:id', () => {
  it('cancels a job', async () => {
    const res = await server.fetch('/api/queue/jobs/job-1', { method: 'DELETE' });
    expect(res.status).toBe(200);

    const body = await res.json() as { jobId: string };
    expect(body.jobId).toBe('job-1');
    expect(queue.cancel).toHaveBeenCalledWith('job-1');
  });
});

describe('GET /api/queue/stats', () => {
  it('returns queue statistics', async () => {
    const res = await server.fetch('/api/queue/stats');
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, number>;
    expect(body.pending).toBe(1);
    expect(body.total).toBe(3);
  });
});

describe('DELETE /api/queue/completed', () => {
  it('clears completed jobs', async () => {
    const res = await server.fetch('/api/queue/completed', { method: 'DELETE' });
    expect(res.status).toBe(200);

    const body = await res.json() as { clearedCount: number };
    expect(body.clearedCount).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Workflow routes
// ---------------------------------------------------------------------------

describe('GET /api/workflows', () => {
  it('returns workflow list from n8n', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([
      { id: '1', name: 'WF 1', active: false } as never,
      { id: '2', name: 'WF 2', active: true } as never,
    ]);

    const res = await server.fetch('/api/workflows');
    expect(res.status).toBe(200);

    const body = await res.json() as { count: number };
    expect(body.count).toBe(2);
  });
});

describe('GET /api/workflows/:id/history', () => {
  it('returns commit history', async () => {
    const res = await server.fetch('/api/workflows/1/history');
    expect(res.status).toBe(200);

    const body = await res.json() as { workflowId: string; count: number };
    expect(body.workflowId).toBe('1');
    expect(body.count).toBe(1);
    expect(sync.getHistory).toHaveBeenCalledWith('1');
  });
});

// ---------------------------------------------------------------------------
// 404
// ---------------------------------------------------------------------------

describe('404 handler', () => {
  it('returns 404 for unknown routes', async () => {
    const res = await server.fetch('/api/nonexistent');
    expect(res.status).toBe(404);

    const body = await res.json() as { error: string };
    expect(body.error).toBe('NotFound');
  });
});

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

describe('CORS', () => {
  it('responds to OPTIONS with CORS headers', async () => {
    const res = await fetch(`${server.baseUrl}/api/queue/stats`, {
      method: 'OPTIONS',
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handler', () => {
  it('returns structured error for PropackError', async () => {
    queue.retry.mockImplementationOnce(() => {
      throw new QueueError('test error');
    });

    const res = await server.fetch('/api/queue/jobs/x/retry', { method: 'POST' });
    expect(res.status).toBe(500);

    const body = await res.json() as { error: string; message: string; statusCode: number };
    expect(body.error).toBe('QueueError');
    expect(body.message).toBe('test error');
    expect(body.statusCode).toBe(500);
  });
});
