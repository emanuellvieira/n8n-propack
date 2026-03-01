import cron from 'node-cron';
import type { Logger } from './logger.js';
import type { SyncEngine, SyncReport } from '../sync/engine.js';
import type { QueueManager } from '../queue/manager.js';
import type { N8nClient } from '../n8n/client.js';
import type { GitHubClient } from '../github/client.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TaskName = 'sync' | 'cleanup' | 'healthCheck';

export interface ScheduleInfo {
  name: TaskName;
  cron: string;
  enabled: boolean;
  lastRun: string | null;
  nextDescription: string;
}

export interface SchedulerDeps {
  logger: Logger;
  syncEngine: SyncEngine;
  queueManager: QueueManager;
  n8n: N8nClient;
  github: GitHubClient;
  dbHealthy: () => boolean;
}

export interface SchedulerOptions {
  /** Cron for GitHub sync. Default: every 30 minutes */
  syncCron?: string;
  /** Whether sync is enabled. Default: false */
  syncEnabled?: boolean;
  /** Cron for queue cleanup. Default: midnight daily */
  cleanupCron?: string;
  /** Cron for health checks. Default: every 5 minutes */
  healthCheckCron?: string;
  /** Max age (days) for completed jobs before cleanup. Default: 7 */
  cleanupMaxAgeDays?: number;
}

interface TaskEntry {
  name: TaskName;
  cron: string;
  enabled: boolean;
  task: cron.ScheduledTask | null;
  lastRun: string | null;
  handler: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export class AppScheduler {
  private readonly logger: Logger;
  private readonly tasks = new Map<TaskName, TaskEntry>();
  private running = false;

  constructor(deps: SchedulerDeps, options: SchedulerOptions = {}) {
    this.logger = deps.logger.child({ component: 'scheduler' });

    const syncCron = options.syncCron ?? '*/30 * * * *';
    const cleanupCron = options.cleanupCron ?? '0 0 * * *';
    const healthCheckCron = options.healthCheckCron ?? '*/5 * * * *';
    const cleanupMaxAgeDays = options.cleanupMaxAgeDays ?? 7;
    const syncEnabled = options.syncEnabled ?? false;

    // ----- Sync task -----
    this.tasks.set('sync', {
      name: 'sync',
      cron: syncCron,
      enabled: syncEnabled,
      task: null,
      lastRun: null,
      handler: async () => {
        this.logger.info('Running scheduled sync');
        try {
          const report: SyncReport = await deps.syncEngine.syncAll();
          this.logger.info(
            { created: report.created, updated: report.updated, unchanged: report.unchanged, errors: report.errors.length },
            'Scheduled sync complete',
          );
        } catch (err) {
          this.logger.error({ err }, 'Scheduled sync failed');
        }
      },
    });

    // ----- Cleanup task -----
    this.tasks.set('cleanup', {
      name: 'cleanup',
      cron: cleanupCron,
      enabled: true,
      task: null,
      lastRun: null,
      handler: async () => {
        this.logger.info('Running queue cleanup');
        try {
          const cutoff = new Date(Date.now() - cleanupMaxAgeDays * 24 * 60 * 60 * 1_000);
          const count = deps.queueManager.clearCompleted(cutoff);
          this.logger.info({ clearedCount: count, olderThanDays: cleanupMaxAgeDays }, 'Queue cleanup complete');
        } catch (err) {
          this.logger.error({ err }, 'Queue cleanup failed');
        }
      },
    });

    // ----- Health check task -----
    this.tasks.set('healthCheck', {
      name: 'healthCheck',
      cron: healthCheckCron,
      enabled: true,
      task: null,
      lastRun: null,
      handler: async () => {
        try {
          const [n8nOk, githubOk] = await Promise.all([
            deps.n8n.healthCheck(),
            deps.github.healthCheck(),
          ]);
          const dbOk = deps.dbHealthy();

          if (!n8nOk) this.logger.warn('Health check: n8n is unreachable');
          if (!githubOk) this.logger.warn('Health check: GitHub is unreachable');
          if (!dbOk) this.logger.warn('Health check: Database is unhealthy');

          if (n8nOk && githubOk && dbOk) {
            this.logger.debug('Health check: all systems operational');
          }
        } catch (err) {
          this.logger.error({ err }, 'Health check failed');
        }
      },
    });
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  /** Start all enabled scheduled tasks. */
  start(): void {
    if (this.running) return;
    this.running = true;

    for (const entry of this.tasks.values()) {
      if (entry.enabled) {
        this.startTask(entry);
      }
    }

    this.logSchedules();
    this.logger.info('Scheduler started');
  }

  /** Stop all scheduled tasks. */
  stop(): void {
    if (!this.running) return;
    this.running = false;

    for (const entry of this.tasks.values()) {
      if (entry.task) {
        entry.task.stop();
        entry.task = null;
      }
    }

    this.logger.info('Scheduler stopped');
  }

  // -----------------------------------------------------------------------
  // Query / update
  // -----------------------------------------------------------------------

  /** Get info about all scheduled tasks. */
  getSchedules(): ScheduleInfo[] {
    const result: ScheduleInfo[] = [];

    for (const entry of this.tasks.values()) {
      result.push({
        name: entry.name,
        cron: entry.cron,
        enabled: entry.enabled,
        lastRun: entry.lastRun,
        nextDescription: this.describeSchedule(entry.cron),
      });
    }

    return result;
  }

  /** Update the cron expression for a task. Restarts it if running. */
  updateSchedule(name: TaskName, cronExpression: string): void {
    const entry = this.tasks.get(name);
    if (!entry) {
      throw new Error(`Unknown task: ${name}`);
    }

    if (!cron.validate(cronExpression)) {
      throw new Error(`Invalid cron expression: ${cronExpression}`);
    }

    // Stop existing task
    if (entry.task) {
      entry.task.stop();
      entry.task = null;
    }

    entry.cron = cronExpression;

    // Restart if scheduler is running and task is enabled
    if (this.running && entry.enabled) {
      this.startTask(entry);
    }

    this.logger.info({ task: name, cron: cronExpression }, 'Schedule updated');
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  private startTask(entry: TaskEntry): void {
    if (entry.task) {
      entry.task.stop();
    }

    entry.task = cron.schedule(entry.cron, () => {
      entry.lastRun = new Date().toISOString();
      void entry.handler();
    });

    this.logger.debug({ task: entry.name, cron: entry.cron }, 'Task scheduled');
  }

  private describeSchedule(cronExpr: string): string {
    // Provide a human-readable hint for common patterns
    const parts = cronExpr.split(' ');
    if (parts.length !== 5) return cronExpr;

    const [min, hour, dom, mon, dow] = parts;

    if (min === '0' && hour === '0' && dom === '*' && mon === '*' && dow === '*') {
      return 'daily at midnight';
    }
    if (min.startsWith('*/') && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
      return `every ${min.slice(2)} minutes`;
    }
    if (min === '0' && hour.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
      return `every ${hour.slice(2)} hours`;
    }

    return cronExpr;
  }

  private logSchedules(): void {
    for (const entry of this.tasks.values()) {
      if (entry.enabled) {
        this.logger.info(
          { task: entry.name, cron: entry.cron, schedule: this.describeSchedule(entry.cron) },
          `Scheduled: ${entry.name}`,
        );
      } else {
        this.logger.debug({ task: entry.name }, 'Task disabled');
      }
    }
  }
}
