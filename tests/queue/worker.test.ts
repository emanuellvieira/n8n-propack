/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';
import type { N8nExecution } from '../../src/n8n/client.js';
import type { QueueBackend, Job } from '../../src/queue/types.js';
import { QueueWorker } from '../../src/queue/worker.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    workflowId: 'wf-1',
    payload: {},
    status: 'running',
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    completedAt: null,
    scheduledFor: null,
    error: null,
    result: null,
    tags: [],
    ...overrides,
  };
}

function makeExecution(overrides: Partial<N8nExecution> = {}): N8nExecution {
  return {
    id: 'exec-1',
    finished: true,
    mode: 'manual',
    startedAt: '2025-01-01T00:00:00Z',
    stoppedAt: '2025-01-01T00:00:01Z',
    workflowId: 'wf-1',
    status: 'success',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function mockN8nClient() {
  return {
    activateWorkflow: vi.fn().mockResolvedValue(undefined),
    getExecutions: vi.fn().mockResolvedValue([makeExecution()]),
    getWorkflows: vi.fn(),
    getWorkflow: vi.fn(),
    createWorkflow: vi.fn(),
    updateWorkflow: vi.fn(),
    deactivateWorkflow: vi.fn(),
    getTags: vi.fn(),
    healthCheck: vi.fn(),
  };
}

function mockBackend(): QueueBackend {
  const jobs = new Map<string, Job>();
  return {
    enqueue: vi.fn((job: Job) => { jobs.set(job.id, job); }),
    dequeue: vi.fn(() => null),
    getJob: vi.fn((id: string) => jobs.get(id) ?? null),
    updateJob: vi.fn((job: Job) => { jobs.set(job.id, job); }),
    listJobs: vi.fn(() => [...jobs.values()]),
    getJobsByStatus: vi.fn(() => []),
    retryJob: vi.fn(() => null),
    clearCompleted: vi.fn(() => 0),
    getStats: vi.fn(() => ({ pending: 0, running: 0, completed: 0, failed: 0, total: 0 })),
    close: vi.fn(),
  };
}

type MockN8n = ReturnType<typeof mockN8nClient>;

let n8n: MockN8n;
let backend: QueueBackend;

beforeEach(() => {
  n8n = mockN8nClient();
  backend = mockBackend();
});

// ---------------------------------------------------------------------------
// processJob — success flow
// ---------------------------------------------------------------------------

describe('processJob — success', () => {
  it('triggers workflow and marks job completed on success', async () => {
    const job = makeJob({ attempts: 0, status: 'running' });
    n8n.activateWorkflow.mockResolvedValueOnce(undefined);
    n8n.getExecutions
      .mockResolvedValueOnce([makeExecution({ id: 'exec-1', finished: false })])
      .mockResolvedValueOnce([makeExecution({ id: 'exec-1', finished: true, status: 'success' })]);

    const worker = new QueueWorker(logger, n8n as never, backend, {
      executionPollMs: 0,
      retryBaseDelayMs: 0,
    });

    await worker.processJob(job);

    expect(job.status).toBe('completed');
    expect(job.attempts).toBe(1);
    expect(job.completedAt).toBeTruthy();
    expect(job.result).toEqual({ executionId: 'exec-1', status: 'success' });
    expect(n8n.activateWorkflow).toHaveBeenCalledWith('wf-1');
    expect(backend.updateJob).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// processJob — failure + retry
// ---------------------------------------------------------------------------

describe('processJob — failure', () => {
  it('retries when attempts < maxAttempts', async () => {
    const job = makeJob({ attempts: 0, maxAttempts: 3 });
    n8n.activateWorkflow.mockRejectedValueOnce(new Error('n8n down'));

    const worker = new QueueWorker(logger, n8n as never, backend, {
      retryBaseDelayMs: 0,
    });

    await worker.processJob(job);

    expect(job.status).toBe('pending');
    expect(job.attempts).toBe(1);
    expect(job.error).toBe('n8n down');
    expect(job.scheduledFor).toBeTruthy();
  });

  it('marks as failed when max attempts exhausted', async () => {
    const job = makeJob({ attempts: 2, maxAttempts: 3 });
    n8n.activateWorkflow.mockRejectedValueOnce(new Error('still down'));

    const worker = new QueueWorker(logger, n8n as never, backend, {
      retryBaseDelayMs: 0,
    });

    await worker.processJob(job);

    expect(job.status).toBe('failed');
    expect(job.attempts).toBe(3);
    expect(job.error).toBe('still down');
    expect(job.completedAt).toBeTruthy();
  });

  it('fails when execution ends with error status', async () => {
    const job = makeJob({ attempts: 2, maxAttempts: 3 });
    n8n.activateWorkflow.mockResolvedValueOnce(undefined);
    n8n.getExecutions
      .mockResolvedValueOnce([makeExecution({ id: 'exec-1', finished: false })])
      .mockResolvedValueOnce([makeExecution({ id: 'exec-1', finished: true, status: 'error' })]);

    const worker = new QueueWorker(logger, n8n as never, backend, {
      executionPollMs: 0,
      retryBaseDelayMs: 0,
    });

    await worker.processJob(job);

    expect(job.status).toBe('failed');
    expect(job.error).toContain('error');
  });
});

// ---------------------------------------------------------------------------
// processJob — no execution found
// ---------------------------------------------------------------------------

describe('processJob — edge cases', () => {
  it('fails when no execution is found after triggering', async () => {
    const job = makeJob({ attempts: 2, maxAttempts: 3 });
    n8n.activateWorkflow.mockResolvedValueOnce(undefined);
    n8n.getExecutions.mockResolvedValueOnce([]);

    const worker = new QueueWorker(logger, n8n as never, backend, {
      retryBaseDelayMs: 0,
    });

    await worker.processJob(job);

    expect(job.status).toBe('failed');
    expect(job.error).toContain('No execution found');
  });
});

// ---------------------------------------------------------------------------
// start / stop
// ---------------------------------------------------------------------------

describe('start / stop', () => {
  it('starts and stops the worker', () => {
    const worker = new QueueWorker(logger, n8n as never, backend, {
      pollIntervalMs: 100_000,
    });

    expect(worker.isRunning()).toBe(false);

    worker.start();
    expect(worker.isRunning()).toBe(true);

    worker.stop();
    expect(worker.isRunning()).toBe(false);
  });

  it('start is idempotent', () => {
    const worker = new QueueWorker(logger, n8n as never, backend, {
      pollIntervalMs: 100_000,
    });

    worker.start();
    worker.start(); // should not throw
    expect(worker.isRunning()).toBe(true);
    worker.stop();
  });
});

// ---------------------------------------------------------------------------
// Retry backoff
// ---------------------------------------------------------------------------

describe('retry backoff', () => {
  it('schedules retry with exponential delay', async () => {
    const job = makeJob({ attempts: 0, maxAttempts: 3 });
    n8n.activateWorkflow.mockRejectedValueOnce(new Error('fail'));

    const worker = new QueueWorker(logger, n8n as never, backend, {
      retryBaseDelayMs: 1_000,
    });

    const before = Date.now();
    await worker.processJob(job);

    // After first failure (attempt=1), delay = 1000 * 2^0 = 1000ms
    const scheduledTime = new Date(job.scheduledFor!).getTime();
    expect(scheduledTime).toBeGreaterThanOrEqual(before + 900); // allow some jitter
    expect(scheduledTime).toBeLessThanOrEqual(before + 2_000);
  });
});
