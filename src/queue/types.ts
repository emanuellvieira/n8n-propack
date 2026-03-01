// ---------------------------------------------------------------------------
// Job status & types
// ---------------------------------------------------------------------------

export type JobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'retrying';

export interface Job {
  id: string;
  workflowId: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  scheduledFor: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  tags: string[];
}

export interface EnqueueOptions {
  payload?: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  scheduledFor?: Date;
  tags?: string[];
}

export interface EnqueueRequest {
  workflowId: string;
  options?: EnqueueOptions;
}

export interface JobFilter {
  status?: JobStatus;
  workflowId?: string;
  limit?: number;
  offset?: number;
}

export interface QueueStats {
  pending: number;
  running: number;
  completed: number;
  failed: number;
  total: number;
}

// ---------------------------------------------------------------------------
// Backend interface
// ---------------------------------------------------------------------------

export interface QueueBackend {
  /** Add a job to the queue. */
  enqueue(job: Job): void;

  /** Atomically pick the next eligible pending job and mark it as running. */
  dequeue(): Job | null;

  /** Retrieve a job by ID. */
  getJob(id: string): Job | null;

  /** Update an existing job in-place. */
  updateJob(job: Job): void;

  /** List jobs matching optional filters. */
  listJobs(filter?: JobFilter): Job[];

  /** Get all jobs with a specific status. */
  getJobsByStatus(status: JobStatus): Job[];

  /** Mark a failed job for retry (reset status to pending, bump attempts). */
  retryJob(id: string): Job | null;

  /** Remove completed jobs, optionally only those completed before a date. */
  clearCompleted(olderThan?: Date): number;

  /** Get aggregate counts by status. */
  getStats(): QueueStats;

  /** Close underlying resources. */
  close(): void;
}
