import type { Logger } from '../core/logger.js';
import type { N8nClient, N8nExecution } from '../n8n/client.js';
import type { QueueBackend, Job } from './types.js';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface WorkerOptions {
  /** Polling interval in milliseconds. Default: 5000 */
  pollIntervalMs?: number;
  /** Max concurrent jobs. Default: 3 */
  concurrency?: number;
  /** Base delay between retries in ms. Default: 5000 */
  retryBaseDelayMs?: number;
  /** How often to poll n8n for execution status (ms). Default: 3000 */
  executionPollMs?: number;
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

export class QueueWorker {
  private readonly logger: Logger;
  private readonly n8n: N8nClient;
  private readonly backend: QueueBackend;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private readonly retryBaseDelayMs: number;
  private readonly executionPollMs: number;

  private running = false;
  private activeJobs = 0;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    logger: Logger,
    n8n: N8nClient,
    backend: QueueBackend,
    options: WorkerOptions = {},
  ) {
    this.logger = logger.child({ component: 'queue-worker' });
    this.n8n = n8n;
    this.backend = backend;
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
    this.concurrency = options.concurrency ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 5_000;
    this.executionPollMs = options.executionPollMs ?? 3_000;
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info({ concurrency: this.concurrency, pollIntervalMs: this.pollIntervalMs }, 'Worker started');
    this.schedulePoll();
  }

  stop(): void {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    this.logger.info({ activeJobs: this.activeJobs }, 'Worker stopped');
  }

  isRunning(): boolean {
    return this.running;
  }

  getActiveJobCount(): number {
    return this.activeJobs;
  }

  // -----------------------------------------------------------------------
  // Poll loop
  // -----------------------------------------------------------------------

  private schedulePoll(): void {
    if (!this.running) return;
    this.pollTimer = setTimeout(() => void this.poll(), this.pollIntervalMs);
  }

  private async poll(): Promise<void> {
    if (!this.running) return;

    try {
      while (this.running && this.activeJobs < this.concurrency) {
        const job = this.backend.dequeue();
        if (!job) break;

        this.activeJobs++;
        // Fire and forget — processJob handles its own errors
        void this.processJob(job).finally(() => {
          this.activeJobs--;
        });
      }
    } catch (err) {
      this.logger.error({ err }, 'Error during poll');
    }

    this.schedulePoll();
  }

  // -----------------------------------------------------------------------
  // Job processing
  // -----------------------------------------------------------------------

  async processJob(job: Job): Promise<void> {
    this.logger.info({ jobId: job.id, workflowId: job.workflowId, attempt: job.attempts + 1 }, 'Processing job');

    job.attempts++;
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    this.backend.updateJob(job);

    try {
      // Trigger workflow execution via n8n API
      const execution = await this.triggerWorkflow(job);

      // Wait for execution to complete
      const finalExecution = await this.waitForExecution(job, execution.id);

      if (finalExecution.status === 'success') {
        job.status = 'completed';
        job.completedAt = new Date().toISOString();
        job.result = { executionId: finalExecution.id, status: finalExecution.status };
        job.error = null;
        this.logger.info({ jobId: job.id, executionId: finalExecution.id }, 'Job completed');
      } else {
        throw new Error(`Execution ${finalExecution.id} ended with status: ${finalExecution.status}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn({ jobId: job.id, attempt: job.attempts, maxAttempts: job.maxAttempts, err }, 'Job failed');

      if (job.attempts < job.maxAttempts) {
        job.status = 'retrying';
        job.error = message;
        job.completedAt = null;

        // Schedule retry with exponential backoff
        const delay = this.retryBaseDelayMs * Math.pow(2, job.attempts - 1);
        job.scheduledFor = new Date(Date.now() + delay).toISOString();
        job.status = 'pending';
        this.logger.info({ jobId: job.id, retryIn: delay }, 'Job scheduled for retry');
      } else {
        job.status = 'failed';
        job.error = message;
        job.completedAt = new Date().toISOString();
        this.logger.error({ jobId: job.id }, 'Job exhausted retries');
      }
    }

    this.backend.updateJob(job);
  }

  // -----------------------------------------------------------------------
  // n8n interaction
  // -----------------------------------------------------------------------

  private async triggerWorkflow(job: Job): Promise<N8nExecution> {
    // Ensure workflow is active, then fetch its most recent execution
    // n8n's public API doesn't have a direct "run workflow" endpoint,
    // so we activate it and poll for a new execution.
    await this.n8n.activateWorkflow(job.workflowId);

    // Give n8n a moment to start the execution
    await this.sleep(1_000);

    const executions = await this.n8n.getExecutions({
      workflowId: job.workflowId,
      limit: 1,
    });

    if (executions.length === 0) {
      throw new Error(`No execution found after triggering workflow ${job.workflowId}`);
    }

    return executions[0];
  }

  private async waitForExecution(job: Job, executionId: string): Promise<N8nExecution> {
    const maxWaitMs = 5 * 60 * 1_000; // 5 minutes
    const start = Date.now();

    while (Date.now() - start < maxWaitMs) {
      const executions = await this.n8n.getExecutions({
        workflowId: job.workflowId,
        limit: 10,
      });

      const execution = executions.find((e) => e.id === executionId);
      if (execution && execution.finished) {
        return execution;
      }

      await this.sleep(this.executionPollMs);
    }

    throw new Error(`Execution ${executionId} timed out after ${maxWaitMs / 1_000}s`);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
