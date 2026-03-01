import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { SqliteQueueBackend } from '../../src/queue/backends/sqlite.js';
import type { Job } from '../../src/queue/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
let dbPath: string;
let backend: SqliteQueueBackend;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-queue-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  backend = new SqliteQueueBackend(dbPath, logger);
});

afterEach(() => {
  backend.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: randomUUID(),
    workflowId: 'wf-1',
    payload: {},
    status: 'pending',
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    scheduledFor: null,
    error: null,
    result: null,
    tags: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// enqueue / getJob
// ---------------------------------------------------------------------------

describe('enqueue / getJob', () => {
  it('stores and retrieves a job', () => {
    const job = makeJob({ id: 'job-1', workflowId: 'wf-42' });
    backend.enqueue(job);

    const result = backend.getJob('job-1');
    expect(result).not.toBeNull();
    expect(result?.id).toBe('job-1');
    expect(result?.workflowId).toBe('wf-42');
    expect(result?.status).toBe('pending');
  });

  it('returns null for non-existent job', () => {
    expect(backend.getJob('nonexistent')).toBeNull();
  });

  it('stores JSON payload correctly', () => {
    const job = makeJob({ payload: { key: 'value', nested: { a: 1 } } });
    backend.enqueue(job);

    const result = backend.getJob(job.id);
    expect(result?.payload).toEqual({ key: 'value', nested: { a: 1 } });
  });

  it('stores and retrieves tags', () => {
    const job = makeJob({ tags: ['production', 'important'] });
    backend.enqueue(job);

    const result = backend.getJob(job.id);
    expect(result?.tags).toEqual(['production', 'important']);
  });
});

// ---------------------------------------------------------------------------
// dequeue
// ---------------------------------------------------------------------------

describe('dequeue', () => {
  it('returns null when queue is empty', () => {
    expect(backend.dequeue()).toBeNull();
  });

  it('picks the oldest pending job and marks it running', () => {
    const job1 = makeJob({ id: 'j1', createdAt: '2025-01-01T00:00:00Z' });
    const job2 = makeJob({ id: 'j2', createdAt: '2025-01-01T00:00:01Z' });
    backend.enqueue(job1);
    backend.enqueue(job2);

    const dequeued = backend.dequeue();
    expect(dequeued).not.toBeNull();
    expect(dequeued?.id).toBe('j1');
    expect(dequeued?.status).toBe('running');
    expect(dequeued?.startedAt).toBeTruthy();
  });

  it('respects priority ordering (higher priority first)', () => {
    const low = makeJob({ id: 'low', priority: 0, createdAt: '2025-01-01T00:00:00Z' });
    const high = makeJob({ id: 'high', priority: 10, createdAt: '2025-01-01T00:00:01Z' });
    backend.enqueue(low);
    backend.enqueue(high);

    const dequeued = backend.dequeue();
    expect(dequeued?.id).toBe('high');
  });

  it('skips future-scheduled jobs', () => {
    const futureDate = new Date(Date.now() + 60_000).toISOString();
    const future = makeJob({ id: 'future', scheduledFor: futureDate });
    const now = makeJob({ id: 'now' });
    backend.enqueue(future);
    backend.enqueue(now);

    const dequeued = backend.dequeue();
    expect(dequeued?.id).toBe('now');
  });

  it('picks scheduled jobs whose time has arrived', () => {
    const past = new Date(Date.now() - 1_000).toISOString();
    const job = makeJob({ id: 'past-scheduled', scheduledFor: past });
    backend.enqueue(job);

    const dequeued = backend.dequeue();
    expect(dequeued?.id).toBe('past-scheduled');
  });

  it('does not dequeue already running jobs', () => {
    const running = makeJob({ id: 'r1', status: 'running' });
    backend.enqueue(running);

    expect(backend.dequeue()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// updateJob
// ---------------------------------------------------------------------------

describe('updateJob', () => {
  it('updates job fields', () => {
    const job = makeJob();
    backend.enqueue(job);

    job.status = 'completed';
    job.completedAt = new Date().toISOString();
    job.result = { executionId: 'exec-1' };
    backend.updateJob(job);

    const result = backend.getJob(job.id);
    expect(result?.status).toBe('completed');
    expect(result?.completedAt).toBeTruthy();
    expect(result?.result).toEqual({ executionId: 'exec-1' });
  });
});

// ---------------------------------------------------------------------------
// listJobs
// ---------------------------------------------------------------------------

describe('listJobs', () => {
  it('returns all jobs when no filter', () => {
    backend.enqueue(makeJob({ id: 'a' }));
    backend.enqueue(makeJob({ id: 'b' }));

    expect(backend.listJobs()).toHaveLength(2);
  });

  it('filters by status', () => {
    backend.enqueue(makeJob({ id: 'a', status: 'pending' }));
    backend.enqueue(makeJob({ id: 'b', status: 'completed' }));
    backend.enqueue(makeJob({ id: 'c', status: 'pending' }));

    const pending = backend.listJobs({ status: 'pending' });
    expect(pending).toHaveLength(2);
    expect(pending.every((j) => j.status === 'pending')).toBe(true);
  });

  it('filters by workflowId', () => {
    backend.enqueue(makeJob({ id: 'a', workflowId: 'wf-1' }));
    backend.enqueue(makeJob({ id: 'b', workflowId: 'wf-2' }));

    const result = backend.listJobs({ workflowId: 'wf-1' });
    expect(result).toHaveLength(1);
    expect(result[0].workflowId).toBe('wf-1');
  });

  it('supports limit and offset', () => {
    for (let i = 0; i < 5; i++) {
      backend.enqueue(makeJob({ id: `j${i}` }));
    }

    const page = backend.listJobs({ limit: 2, offset: 1 });
    expect(page).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// getJobsByStatus
// ---------------------------------------------------------------------------

describe('getJobsByStatus', () => {
  it('returns jobs matching the given status', () => {
    backend.enqueue(makeJob({ status: 'pending' }));
    backend.enqueue(makeJob({ status: 'failed' }));
    backend.enqueue(makeJob({ status: 'failed' }));

    const failed = backend.getJobsByStatus('failed');
    expect(failed).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// retryJob
// ---------------------------------------------------------------------------

describe('retryJob', () => {
  it('resets a failed job to pending', () => {
    const job = makeJob({ status: 'failed', error: 'boom', attempts: 1 });
    backend.enqueue(job);

    const retried = backend.retryJob(job.id);
    expect(retried).not.toBeNull();
    expect(retried?.status).toBe('pending');
    expect(retried?.error).toBeNull();
  });

  it('returns null for non-failed job', () => {
    const job = makeJob({ status: 'pending' });
    backend.enqueue(job);

    expect(backend.retryJob(job.id)).toBeNull();
  });

  it('returns null for non-existent job', () => {
    expect(backend.retryJob('nonexistent')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// clearCompleted
// ---------------------------------------------------------------------------

describe('clearCompleted', () => {
  it('removes all completed jobs', () => {
    backend.enqueue(makeJob({ status: 'completed', completedAt: '2025-01-01T00:00:00Z' }));
    backend.enqueue(makeJob({ status: 'completed', completedAt: '2025-01-01T00:00:00Z' }));
    backend.enqueue(makeJob({ status: 'pending' }));

    const count = backend.clearCompleted();
    expect(count).toBe(2);
    expect(backend.listJobs()).toHaveLength(1);
  });

  it('only removes jobs older than cutoff date', () => {
    backend.enqueue(makeJob({ id: 'old', status: 'completed', completedAt: '2024-01-01T00:00:00Z' }));
    backend.enqueue(makeJob({ id: 'new', status: 'completed', completedAt: '2025-06-01T00:00:00Z' }));

    const count = backend.clearCompleted(new Date('2025-01-01T00:00:00Z'));
    expect(count).toBe(1);

    const remaining = backend.listJobs();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('new');
  });
});

// ---------------------------------------------------------------------------
// getStats
// ---------------------------------------------------------------------------

describe('getStats', () => {
  it('returns zeros for empty queue', () => {
    const stats = backend.getStats();
    expect(stats).toEqual({ pending: 0, running: 0, completed: 0, failed: 0, total: 0 });
  });

  it('counts by status', () => {
    backend.enqueue(makeJob({ status: 'pending' }));
    backend.enqueue(makeJob({ status: 'pending' }));
    backend.enqueue(makeJob({ status: 'running' }));
    backend.enqueue(makeJob({ status: 'completed' }));
    backend.enqueue(makeJob({ status: 'failed' }));

    const stats = backend.getStats();
    expect(stats.pending).toBe(2);
    expect(stats.running).toBe(1);
    expect(stats.completed).toBe(1);
    expect(stats.failed).toBe(1);
    expect(stats.total).toBe(5);
  });
});
