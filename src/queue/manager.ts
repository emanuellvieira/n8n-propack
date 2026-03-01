import { randomUUID } from 'node:crypto';
import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';
import { QueueError } from '../core/errors.js';
import { SqliteQueueBackend } from './backends/sqlite.js';
import type {
  QueueBackend,
  Job,
  JobFilter,
  EnqueueOptions,
  EnqueueRequest,
  QueueStats,
} from './types.js';

// ---------------------------------------------------------------------------
// Queue Manager
// ---------------------------------------------------------------------------

export class QueueManager {
  private readonly config: Config;
  private readonly logger: Logger;
  private backend: QueueBackend | null = null;

  constructor(config: Config, logger: Logger) {
    this.config = config;
    this.logger = logger.child({ component: 'queue-manager' });
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  async initialize(): Promise<void> {
    const backendType = this.config.queue.backend;
    this.logger.info({ backend: backendType }, 'Initializing queue');

    if (backendType === 'redis') {
      const redisUrl = this.config.queue.redis?.url ?? 'redis://localhost:6379';
      // Dynamic import to avoid loading bullmq/ioredis when not needed
      const { RedisQueueBackend } = await import('./backends/redis.js');
      this.backend = new RedisQueueBackend(redisUrl, this.logger);
    } else {
      this.backend = new SqliteQueueBackend(this.config.queue.sqlitePath, this.logger);
    }

    this.logger.info({ backend: backendType }, 'Queue initialized');
  }

  async shutdown(): Promise<void> {
    this.logger.info('Shutting down queue');
    this.backend?.close();
    this.backend = null;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  enqueue(workflowId: string, options?: EnqueueOptions): Job {
    const backend = this.getBackend();
    const job = this.buildJob(workflowId, options);
    backend.enqueue(job);
    this.logger.info({ jobId: job.id, workflowId }, 'Job enqueued');
    return job;
  }

  bulkEnqueue(requests: EnqueueRequest[]): Job[] {
    const backend = this.getBackend();
    const jobs: Job[] = [];

    for (const req of requests) {
      const job = this.buildJob(req.workflowId, req.options);
      backend.enqueue(job);
      jobs.push(job);
    }

    this.logger.info({ count: jobs.length }, 'Bulk enqueue complete');
    return jobs;
  }

  retry(jobId: string): Job {
    const backend = this.getBackend();
    const job = backend.retryJob(jobId);
    if (!job) {
      throw new QueueError(`Job ${jobId} not found or not in failed state`);
    }
    this.logger.info({ jobId }, 'Job retried');
    return job;
  }

  retryAllFailed(): number {
    const backend = this.getBackend();
    const failed = backend.getJobsByStatus('failed');
    let count = 0;

    for (const job of failed) {
      if (job.attempts < job.maxAttempts) {
        backend.retryJob(job.id);
        count++;
      }
    }

    this.logger.info({ count }, 'Retried all eligible failed jobs');
    return count;
  }

  cancel(jobId: string): void {
    const backend = this.getBackend();
    const job = backend.getJob(jobId);
    if (!job) {
      throw new QueueError(`Job ${jobId} not found`);
    }
    if (job.status === 'completed' || job.status === 'running') {
      throw new QueueError(`Cannot cancel job in ${job.status} state`);
    }

    job.status = 'failed';
    job.error = 'Cancelled by user';
    job.completedAt = new Date().toISOString();
    backend.updateJob(job);
    this.logger.info({ jobId }, 'Job cancelled');
  }

  getJob(jobId: string): Job | null {
    return this.getBackend().getJob(jobId);
  }

  listJobs(filter?: JobFilter): Job[] {
    return this.getBackend().listJobs(filter);
  }

  getStats(): QueueStats {
    return this.getBackend().getStats();
  }

  clearCompleted(olderThan?: Date): number {
    const count = this.getBackend().clearCompleted(olderThan);
    this.logger.info({ count, olderThan: olderThan?.toISOString() }, 'Cleared completed jobs');
    return count;
  }

  /** Expose the backend for the worker to use directly. */
  getBackendOrThrow(): QueueBackend {
    return this.getBackend();
  }

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  private getBackend(): QueueBackend {
    if (!this.backend) {
      throw new QueueError('Queue not initialized. Call initialize() first.');
    }
    return this.backend;
  }

  private buildJob(workflowId: string, options?: EnqueueOptions): Job {
    return {
      id: randomUUID(),
      workflowId,
      payload: options?.payload ?? {},
      status: 'pending',
      priority: options?.priority ?? 0,
      attempts: 0,
      maxAttempts: options?.maxAttempts ?? 3,
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      scheduledFor: options?.scheduledFor?.toISOString() ?? null,
      error: null,
      result: null,
      tags: options?.tags ?? [],
    };
  }
}
