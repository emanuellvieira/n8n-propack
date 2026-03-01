import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pino from 'pino';
import { createMockN8nServer, makeWorkflow, makeExecution, type MockN8nServer } from '../helpers/mockN8n.js';
import { N8nClient } from '../../src/n8n/client.js';
import { QueueManager } from '../../src/queue/manager.js';
import { QueueWorker } from '../../src/queue/worker.js';
import type { Config } from '../../src/config/schema.js';

const logger = pino({ level: 'silent' });

function makeConfig(sqlitePath: string): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port: 0 },
    queue: { backend: 'sqlite', sqlitePath },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
  };
}

describe('Integration: Queue', () => {
  let mockN8n: MockN8nServer;
  let n8nClient: N8nClient;
  let queueManager: QueueManager;
  let tmpDir: string;

  beforeEach(async () => {
    mockN8n = await createMockN8nServer();

    tmpDir = mkdtempSync(join(tmpdir(), 'propack-queue-'));
    const dbPath = join(tmpDir, 'queue.db');
    const config = makeConfig(dbPath);

    n8nClient = new N8nClient(mockN8n.url, 'test-key', {
      logger,
      maxAttempts: 1,
      baseDelayMs: 0,
      timeoutMs: 5_000,
    });

    queueManager = new QueueManager(config, logger);
    await queueManager.initialize();
  });

  afterEach(async () => {
    await queueManager.shutdown();
    await mockN8n.close();
    try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  // -----------------------------------------------------------------------
  // Enqueue & state
  // -----------------------------------------------------------------------

  it('should enqueue a job with default options', () => {
    const job = queueManager.enqueue('wf-1');
    expect(job.id).toBeTruthy();
    expect(job.workflowId).toBe('wf-1');
    expect(job.status).toBe('pending');
    expect(job.priority).toBe(0);
    expect(job.attempts).toBe(0);
    expect(job.maxAttempts).toBe(3);
  });

  it('should enqueue with custom options', () => {
    const job = queueManager.enqueue('wf-2', {
      priority: 10,
      maxAttempts: 5,
      tags: ['urgent', 'production'],
      payload: { customerId: '123' },
    });
    expect(job.priority).toBe(10);
    expect(job.maxAttempts).toBe(5);
    expect(job.tags).toEqual(['urgent', 'production']);
    expect(job.payload).toEqual({ customerId: '123' });
  });

  it('should bulk enqueue jobs', () => {
    const jobs = queueManager.bulkEnqueue([
      { workflowId: 'wf-1' },
      { workflowId: 'wf-2', options: { priority: 5 } },
      { workflowId: 'wf-3', options: { tags: ['batch'] } },
    ]);
    expect(jobs).toHaveLength(3);
    expect(jobs[1].priority).toBe(5);
    expect(jobs[2].tags).toEqual(['batch']);
  });

  it('should list jobs with filters', () => {
    queueManager.enqueue('wf-1');
    queueManager.enqueue('wf-2');
    queueManager.enqueue('wf-1');

    const all = queueManager.listJobs();
    expect(all).toHaveLength(3);

    const wf1Jobs = queueManager.listJobs({ workflowId: 'wf-1' });
    expect(wf1Jobs).toHaveLength(2);

    const limited = queueManager.listJobs({ limit: 1 });
    expect(limited).toHaveLength(1);
  });

  it('should get job by ID', () => {
    const created = queueManager.enqueue('wf-1');
    const found = queueManager.getJob(created.id);
    expect(found).toBeDefined();
    expect(found!.id).toBe(created.id);
  });

  it('should return null for non-existent job', () => {
    expect(queueManager.getJob('nonexistent')).toBeNull();
  });

  it('should get queue stats', () => {
    queueManager.enqueue('wf-1');
    queueManager.enqueue('wf-2');

    const stats = queueManager.getStats();
    expect(stats.pending).toBe(2);
    expect(stats.running).toBe(0);
    expect(stats.completed).toBe(0);
    expect(stats.failed).toBe(0);
    expect(stats.total).toBe(2);
  });

  it('should cancel a pending job', () => {
    const job = queueManager.enqueue('wf-1');
    queueManager.cancel(job.id);

    const cancelled = queueManager.getJob(job.id);
    expect(cancelled!.status).toBe('failed');
    expect(cancelled!.error).toBe('Cancelled by user');
  });

  it('should clear completed jobs', () => {
    const backend = queueManager.getBackendOrThrow();

    // Enqueue and manually mark as completed
    const job = queueManager.enqueue('wf-1');
    job.status = 'completed';
    job.completedAt = new Date(Date.now() - 86_400_000 * 10).toISOString(); // 10 days ago
    backend.updateJob(job);

    const count = queueManager.clearCompleted(new Date(Date.now() - 86_400_000 * 7));
    expect(count).toBe(1);
  });

  // -----------------------------------------------------------------------
  // Priority ordering
  // -----------------------------------------------------------------------

  it('should dequeue highest priority job first', () => {
    queueManager.enqueue('low', { priority: 0 });
    queueManager.enqueue('high', { priority: 10 });
    queueManager.enqueue('medium', { priority: 5 });

    const backend = queueManager.getBackendOrThrow();
    const first = backend.dequeue();
    expect(first).toBeDefined();
    expect(first!.workflowId).toBe('high');

    const second = backend.dequeue();
    expect(second!.workflowId).toBe('medium');

    const third = backend.dequeue();
    expect(third!.workflowId).toBe('low');
  });

  // -----------------------------------------------------------------------
  // Worker integration
  // -----------------------------------------------------------------------

  it('should process a job through the worker', async () => {
    // Setup: workflow exists, execution succeeds
    const wf = makeWorkflow('42', 'Worker Test');
    mockN8n.state.workflows.set('42', wf);
    const exec = makeExecution('exec-1', '42', { finished: true, status: 'success' });
    mockN8n.state.executions.set('exec-1', exec);

    const job = queueManager.enqueue('42');
    const backend = queueManager.getBackendOrThrow();

    const worker = new QueueWorker(logger, n8nClient, backend, {
      pollIntervalMs: 100,
      concurrency: 1,
      retryBaseDelayMs: 100,
      executionPollMs: 100,
    });

    // Dequeue and process manually
    const dequeued = backend.dequeue();
    expect(dequeued).toBeDefined();
    expect(dequeued!.id).toBe(job.id);

    await worker.processJob(dequeued!);

    const processed = backend.getJob(job.id);
    expect(processed!.status).toBe('completed');
    expect(processed!.attempts).toBe(1);
  });

  it('should retry a failed job', async () => {
    // Setup: no execution → will fail
    const wf = makeWorkflow('99', 'Failing Test');
    mockN8n.state.workflows.set('99', wf);
    // No execution means triggerWorkflow will fail

    const job = queueManager.enqueue('99', { maxAttempts: 3 });
    const backend = queueManager.getBackendOrThrow();

    const worker = new QueueWorker(logger, n8nClient, backend, {
      pollIntervalMs: 100,
      concurrency: 1,
      retryBaseDelayMs: 10,
      executionPollMs: 100,
    });

    const dequeued = backend.dequeue();
    await worker.processJob(dequeued!);

    const afterFirst = backend.getJob(job.id);
    expect(afterFirst!.status).toBe('pending'); // retrying → pending
    expect(afterFirst!.attempts).toBe(1);
    expect(afterFirst!.error).toBeTruthy();
  });

  it('should mark as failed after max retries exhausted', async () => {
    const wf = makeWorkflow('99', 'Exhausted Test');
    mockN8n.state.workflows.set('99', wf);

    const job = queueManager.enqueue('99', { maxAttempts: 1 });
    const backend = queueManager.getBackendOrThrow();

    const worker = new QueueWorker(logger, n8nClient, backend, {
      pollIntervalMs: 100,
      concurrency: 1,
      retryBaseDelayMs: 10,
      executionPollMs: 100,
    });

    const dequeued = backend.dequeue();
    await worker.processJob(dequeued!);

    const afterProcess = backend.getJob(job.id);
    expect(afterProcess!.status).toBe('failed');
    expect(afterProcess!.attempts).toBe(1);
    expect(afterProcess!.completedAt).toBeTruthy();
  });

  // -----------------------------------------------------------------------
  // Bulk performance
  // -----------------------------------------------------------------------

  it('should handle bulk enqueue of 100 jobs', () => {
    const requests = Array.from({ length: 100 }, (_, i) => ({
      workflowId: `wf-${i}`,
    }));

    const start = performance.now();
    const jobs = queueManager.bulkEnqueue(requests);
    const elapsed = performance.now() - start;

    expect(jobs).toHaveLength(100);
    expect(elapsed).toBeLessThan(5_000); // Should be fast

    const stats = queueManager.getStats();
    expect(stats.pending).toBe(100);
    expect(stats.total).toBe(100);
  });

  // -----------------------------------------------------------------------
  // Retry all failed
  // -----------------------------------------------------------------------

  it('should retry all eligible failed jobs', () => {
    const backend = queueManager.getBackendOrThrow();

    // Create and fail two jobs
    const j1 = queueManager.enqueue('wf-1', { maxAttempts: 3 });
    const j2 = queueManager.enqueue('wf-2', { maxAttempts: 3 });

    // Manually fail them
    j1.status = 'failed';
    j1.attempts = 1;
    backend.updateJob(j1);

    j2.status = 'failed';
    j2.attempts = 2;
    backend.updateJob(j2);

    const count = queueManager.retryAllFailed();
    expect(count).toBe(2);
  });
});
