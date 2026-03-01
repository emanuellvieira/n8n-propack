import { Queue, Worker, type Job as BullJob } from 'bullmq';
import type { Logger } from '../../core/logger.js';
import type {
  QueueBackend,
  Job,
  JobFilter,
  JobStatus,
  QueueStats,
} from '../types.js';

// ---------------------------------------------------------------------------
// BullMQ → internal status mapping
// ---------------------------------------------------------------------------

function toBullState(status: JobStatus): string {
  switch (status) {
    case 'pending': return 'waiting';
    case 'running': return 'active';
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'retrying': return 'waiting';
  }
}

function fromBullState(state: string | undefined): JobStatus {
  switch (state) {
    case 'waiting':
    case 'delayed':
      return 'pending';
    case 'active':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    default:
      return 'pending';
  }
}

// ---------------------------------------------------------------------------
// Redis / BullMQ Queue Backend
// ---------------------------------------------------------------------------

export class RedisQueueBackend implements QueueBackend {
  private readonly queue: Queue;
  private worker: Worker | null = null;
  private readonly logger: Logger;
  private readonly jobMap = new Map<string, Job>();

  constructor(redisUrl: string, logger: Logger) {
    this.logger = logger.child({ component: 'queue-redis' });

    const connection = this.parseRedisUrl(redisUrl);
    this.queue = new Queue('propack-jobs', { connection });
    this.logger.debug('Redis queue backend initialized');
  }

  // -----------------------------------------------------------------------
  // QueueBackend interface
  // -----------------------------------------------------------------------

  enqueue(job: Job): void {
    this.jobMap.set(job.id, job);

    const delay = job.scheduledFor
      ? Math.max(0, new Date(job.scheduledFor).getTime() - Date.now())
      : 0;

    void this.queue.add(job.workflowId, job.payload, {
      jobId: job.id,
      priority: this.invertPriority(job.priority),
      attempts: job.maxAttempts,
      delay,
    });
  }

  dequeue(): Job | null {
    // BullMQ handles dequeue internally via its Worker — this is a no-op
    // for the Redis backend since the worker pulls jobs automatically.
    this.logger.debug('dequeue() is a no-op for Redis backend; use worker callbacks');
    return null;
  }

  getJob(id: string): Job | null {
    return this.jobMap.get(id) ?? null;
  }

  updateJob(job: Job): void {
    this.jobMap.set(job.id, job);
  }

  listJobs(filter?: JobFilter): Job[] {
    let jobs = [...this.jobMap.values()];

    if (filter?.status) {
      jobs = jobs.filter((j) => j.status === filter.status);
    }
    if (filter?.workflowId) {
      jobs = jobs.filter((j) => j.workflowId === filter.workflowId);
    }

    // Sort by priority desc, createdAt desc
    jobs.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.createdAt.localeCompare(a.createdAt);
    });

    const offset = filter?.offset ?? 0;
    const limit = filter?.limit ?? jobs.length;
    return jobs.slice(offset, offset + limit);
  }

  getJobsByStatus(status: JobStatus): Job[] {
    return [...this.jobMap.values()].filter((j) => j.status === status);
  }

  retryJob(id: string): Job | null {
    const job = this.jobMap.get(id);
    if (!job || job.status !== 'failed') return null;

    job.status = 'pending';
    job.error = null;
    job.startedAt = null;
    job.completedAt = null;
    this.jobMap.set(id, job);

    void this.queue.add(job.workflowId, job.payload, {
      jobId: `${id}-retry-${Date.now()}`,
      priority: this.invertPriority(job.priority),
      attempts: job.maxAttempts - job.attempts,
    });

    return job;
  }

  clearCompleted(olderThan?: Date): number {
    let count = 0;
    for (const [id, job] of this.jobMap) {
      if (job.status !== 'completed') continue;
      if (olderThan && job.completedAt && new Date(job.completedAt) >= olderThan) continue;
      this.jobMap.delete(id);
      count++;
    }
    void this.queue.clean(0, 0, 'completed');
    return count;
  }

  getStats(): QueueStats {
    const stats: QueueStats = { pending: 0, running: 0, completed: 0, failed: 0, total: 0 };
    for (const job of this.jobMap.values()) {
      const key = job.status === 'retrying' ? 'pending' as const : job.status;
      stats[key]++;
      stats.total++;
    }
    return stats;
  }

  close(): void {
    void this.queue.close();
    if (this.worker) {
      void this.worker.close();
    }
  }

  // -----------------------------------------------------------------------
  // BullMQ worker integration
  // -----------------------------------------------------------------------

  /** Start a BullMQ Worker that updates internal job tracking. */
  startWorker(
    processor: (job: Job) => Promise<Record<string, unknown> | null>,
    concurrency = 3,
  ): void {
    const connection = this.parseRedisUrl(this.queue.opts.connection as { host: string; port: number });

    this.worker = new Worker(
      'propack-jobs',
      async (bullJob: BullJob) => {
        const tracked = this.jobMap.get(bullJob.id ?? '');
        if (!tracked) return;

        tracked.status = 'running';
        tracked.startedAt = new Date().toISOString();
        tracked.attempts++;

        try {
          tracked.result = await processor(tracked);
          tracked.status = 'completed';
          tracked.completedAt = new Date().toISOString();
        } catch (err) {
          tracked.error = err instanceof Error ? err.message : String(err);
          tracked.status = tracked.attempts < tracked.maxAttempts ? 'retrying' : 'failed';
        }
      },
      { connection: connection as { host: string; port: number }, concurrency },
    );
  }

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  /** BullMQ uses lower = higher priority. Invert our priority scale. */
  private invertPriority(priority: number): number {
    return Math.max(0, 100 - priority);
  }

  private parseRedisUrl(urlOrConfig: unknown): { host: string; port: number } {
    if (typeof urlOrConfig === 'object' && urlOrConfig !== null && 'host' in urlOrConfig) {
      return urlOrConfig as { host: string; port: number };
    }
    const parsed = new URL(String(urlOrConfig));
    return {
      host: parsed.hostname || 'localhost',
      port: parseInt(parsed.port || '6379', 10),
    };
  }
}

// Re-export utility types for consumer use
export { toBullState, fromBullState };
