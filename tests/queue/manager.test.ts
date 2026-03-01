import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { QueueManager } from '../../src/queue/manager.js';
import { QueueError } from '../../src/core/errors.js';
import type { Config } from '../../src/config/schema.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
let dbPath: string;

function makeConfig(): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port: 3100 },
    queue: { backend: 'sqlite', sqlitePath: dbPath },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
  };
}

let manager: QueueManager;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-mgr-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
});

afterEach(async () => {
  await manager?.shutdown();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

async function initManager() {
  manager = new QueueManager(makeConfig(), logger);
  await manager.initialize();
  return manager;
}

// ---------------------------------------------------------------------------
// Initialize / shutdown
// ---------------------------------------------------------------------------

describe('lifecycle', () => {
  it('initializes with sqlite backend', async () => {
    const m = await initManager();
    expect(m.getStats().total).toBe(0);
  });

  it('throws if methods called before initialize', () => {
    const m = new QueueManager(makeConfig(), logger);
    expect(() => m.enqueue('wf-1')).toThrow(QueueError);
  });
});

// ---------------------------------------------------------------------------
// enqueue
// ---------------------------------------------------------------------------

describe('enqueue', () => {
  it('creates a pending job with defaults', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');

    expect(job.workflowId).toBe('wf-1');
    expect(job.status).toBe('pending');
    expect(job.priority).toBe(0);
    expect(job.maxAttempts).toBe(3);
    expect(job.attempts).toBe(0);
    expect(job.id).toBeTruthy();
  });

  it('accepts options', async () => {
    const m = await initManager();
    const scheduledFor = new Date('2026-01-01T00:00:00Z');
    const job = m.enqueue('wf-1', {
      priority: 5,
      maxAttempts: 5,
      payload: { key: 'val' },
      tags: ['urgent'],
      scheduledFor,
    });

    expect(job.priority).toBe(5);
    expect(job.maxAttempts).toBe(5);
    expect(job.payload).toEqual({ key: 'val' });
    expect(job.tags).toEqual(['urgent']);
    expect(job.scheduledFor).toBe(scheduledFor.toISOString());
  });

  it('is retrievable via getJob', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');

    const retrieved = m.getJob(job.id);
    expect(retrieved?.id).toBe(job.id);
  });
});

// ---------------------------------------------------------------------------
// bulkEnqueue
// ---------------------------------------------------------------------------

describe('bulkEnqueue', () => {
  it('enqueues multiple jobs', async () => {
    const m = await initManager();
    const jobs = m.bulkEnqueue([
      { workflowId: 'wf-1' },
      { workflowId: 'wf-2', options: { priority: 10 } },
      { workflowId: 'wf-3' },
    ]);

    expect(jobs).toHaveLength(3);
    expect(m.getStats().total).toBe(3);
    expect(jobs[1].priority).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// retry / retryAllFailed
// ---------------------------------------------------------------------------

describe('retry', () => {
  it('retries a failed job', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');

    // Simulate failure
    const backend = m.getBackendOrThrow();
    const stored = backend.getJob(job.id)!;
    stored.status = 'failed';
    stored.error = 'boom';
    stored.attempts = 1;
    backend.updateJob(stored);

    const retried = m.retry(job.id);
    expect(retried.status).toBe('pending');
    expect(retried.error).toBeNull();
  });

  it('throws for non-existent job', async () => {
    const m = await initManager();
    expect(() => m.retry('nonexistent')).toThrow(QueueError);
  });

  it('throws for non-failed job', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');
    expect(() => m.retry(job.id)).toThrow(QueueError);
  });
});

describe('retryAllFailed', () => {
  it('retries all eligible failed jobs', async () => {
    const m = await initManager();
    const backend = m.getBackendOrThrow();

    // Enqueue and fail 3 jobs
    for (let i = 0; i < 3; i++) {
      const job = m.enqueue(`wf-${i}`);
      const stored = backend.getJob(job.id)!;
      stored.status = 'failed';
      stored.attempts = 1;
      backend.updateJob(stored);
    }

    const count = m.retryAllFailed();
    expect(count).toBe(3);
    expect(m.getStats().pending).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// cancel
// ---------------------------------------------------------------------------

describe('cancel', () => {
  it('cancels a pending job', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');

    m.cancel(job.id);

    const cancelled = m.getJob(job.id);
    expect(cancelled?.status).toBe('failed');
    expect(cancelled?.error).toBe('Cancelled by user');
  });

  it('throws for non-existent job', async () => {
    const m = await initManager();
    expect(() => m.cancel('nonexistent')).toThrow(QueueError);
  });

  it('throws when cancelling a running job', async () => {
    const m = await initManager();
    const job = m.enqueue('wf-1');

    // Set to running
    const backend = m.getBackendOrThrow();
    const stored = backend.getJob(job.id)!;
    stored.status = 'running';
    backend.updateJob(stored);

    expect(() => m.cancel(job.id)).toThrow(QueueError);
  });
});

// ---------------------------------------------------------------------------
// listJobs / getStats / clearCompleted
// ---------------------------------------------------------------------------

describe('listJobs / getStats', () => {
  it('lists jobs with filters', async () => {
    const m = await initManager();
    m.enqueue('wf-1');
    m.enqueue('wf-2');

    const all = m.listJobs();
    expect(all).toHaveLength(2);

    const filtered = m.listJobs({ workflowId: 'wf-1' });
    expect(filtered).toHaveLength(1);
  });

  it('returns correct stats', async () => {
    const m = await initManager();
    m.enqueue('wf-1');
    m.enqueue('wf-2');

    const stats = m.getStats();
    expect(stats.pending).toBe(2);
    expect(stats.total).toBe(2);
  });
});

describe('clearCompleted', () => {
  it('removes completed jobs', async () => {
    const m = await initManager();
    const backend = m.getBackendOrThrow();

    const job = m.enqueue('wf-1');
    const stored = backend.getJob(job.id)!;
    stored.status = 'completed';
    stored.completedAt = new Date().toISOString();
    backend.updateJob(stored);

    const count = m.clearCompleted();
    expect(count).toBe(1);
    expect(m.getStats().total).toBe(0);
  });
});
