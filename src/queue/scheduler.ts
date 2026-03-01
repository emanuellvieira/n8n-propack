import cron from 'node-cron';
import Database from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import type { QueueManager } from './manager.js';
import type { EnqueueOptions } from './types.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ScheduleDefinition {
  id: string;
  workflowId: string;
  cronExpression: string;
  enabled: boolean;
  enqueueOptions?: EnqueueOptions;
  createdAt: string;
  lastRunAt: string | null;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export class JobScheduler {
  private readonly logger: Logger;
  private readonly queue: QueueManager;
  private readonly db: Database.Database;
  private readonly tasks = new Map<string, cron.ScheduledTask>();

  constructor(dbPath: string, logger: Logger, queue: QueueManager) {
    this.logger = logger.child({ component: 'job-scheduler' });
    this.queue = queue;
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id              TEXT PRIMARY KEY,
        workflow_id     TEXT NOT NULL,
        cron_expression TEXT NOT NULL,
        enabled         INTEGER NOT NULL DEFAULT 1,
        enqueue_options TEXT,
        created_at      TEXT NOT NULL,
        last_run_at     TEXT
      )
    `);
    this.logger.debug('Schedules table ready');
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  /** Load all enabled schedules from DB and start their cron tasks. */
  startAll(): void {
    const schedules = this.getAllSchedules();
    let started = 0;

    for (const schedule of schedules) {
      if (schedule.enabled) {
        this.startCronTask(schedule);
        started++;
      }
    }

    this.logger.info({ total: schedules.length, started }, 'Scheduler loaded');
  }

  /** Stop all running cron tasks. */
  stopAll(): void {
    for (const [id, task] of this.tasks) {
      task.stop();
      this.logger.debug({ scheduleId: id }, 'Cron task stopped');
    }
    this.tasks.clear();
    this.logger.info('All scheduled tasks stopped');
  }

  /** Add a new schedule and start it immediately if enabled. */
  addSchedule(
    id: string,
    workflowId: string,
    cronExpression: string,
    options?: { enqueueOptions?: EnqueueOptions; enabled?: boolean },
  ): ScheduleDefinition {
    if (!cron.validate(cronExpression)) {
      throw new Error(`Invalid cron expression: ${cronExpression}`);
    }

    const schedule: ScheduleDefinition = {
      id,
      workflowId,
      cronExpression,
      enabled: options?.enabled ?? true,
      enqueueOptions: options?.enqueueOptions,
      createdAt: new Date().toISOString(),
      lastRunAt: null,
    };

    this.db
      .prepare(`
        INSERT INTO schedules (id, workflow_id, cron_expression, enabled, enqueue_options, created_at, last_run_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        schedule.id,
        schedule.workflowId,
        schedule.cronExpression,
        schedule.enabled ? 1 : 0,
        schedule.enqueueOptions ? JSON.stringify(schedule.enqueueOptions) : null,
        schedule.createdAt,
        schedule.lastRunAt,
      );

    if (schedule.enabled) {
      this.startCronTask(schedule);
    }

    this.logger.info({ scheduleId: id, workflowId, cron: cronExpression }, 'Schedule added');
    return schedule;
  }

  /** Remove a schedule and stop its cron task. */
  removeSchedule(id: string): void {
    const task = this.tasks.get(id);
    if (task) {
      task.stop();
      this.tasks.delete(id);
    }

    this.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    this.logger.info({ scheduleId: id }, 'Schedule removed');
  }

  /** Enable or disable a schedule. */
  setEnabled(id: string, enabled: boolean): void {
    this.db
      .prepare('UPDATE schedules SET enabled = ? WHERE id = ?')
      .run(enabled ? 1 : 0, id);

    if (enabled) {
      const schedule = this.getSchedule(id);
      if (schedule) this.startCronTask(schedule);
    } else {
      const task = this.tasks.get(id);
      if (task) {
        task.stop();
        this.tasks.delete(id);
      }
    }

    this.logger.info({ scheduleId: id, enabled }, 'Schedule toggled');
  }

  /** Get a single schedule by ID. */
  getSchedule(id: string): ScheduleDefinition | null {
    const row = this.db
      .prepare('SELECT * FROM schedules WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;

    return row ? this.toSchedule(row) : null;
  }

  /** Get all schedules. */
  getAllSchedules(): ScheduleDefinition[] {
    const rows = this.db
      .prepare('SELECT * FROM schedules ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];

    return rows.map((r) => this.toSchedule(r));
  }

  /** Close DB connection and stop all tasks. */
  close(): void {
    this.stopAll();
    this.db.close();
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  private startCronTask(schedule: ScheduleDefinition): void {
    // Stop existing task for this schedule if any
    const existing = this.tasks.get(schedule.id);
    if (existing) existing.stop();

    const task = cron.schedule(schedule.cronExpression, () => {
      this.onTick(schedule);
    });

    this.tasks.set(schedule.id, task);
    this.logger.debug({ scheduleId: schedule.id, cron: schedule.cronExpression }, 'Cron task started');
  }

  private onTick(schedule: ScheduleDefinition): void {
    try {
      this.queue.enqueue(schedule.workflowId, schedule.enqueueOptions);
      const now = new Date().toISOString();
      this.db
        .prepare('UPDATE schedules SET last_run_at = ? WHERE id = ?')
        .run(now, schedule.id);
      this.logger.info({ scheduleId: schedule.id, workflowId: schedule.workflowId }, 'Scheduled job enqueued');
    } catch (err) {
      this.logger.error({ scheduleId: schedule.id, err }, 'Failed to enqueue scheduled job');
    }
  }

  // -----------------------------------------------------------------------
  // Row mapper
  // -----------------------------------------------------------------------

  private toSchedule(row: Record<string, unknown>): ScheduleDefinition {
    let enqueueOptions: EnqueueOptions | undefined;
    if (typeof row.enqueue_options === 'string') {
      try {
        enqueueOptions = JSON.parse(row.enqueue_options) as EnqueueOptions;
      } catch { /* ignore */ }
    }

    return {
      id: this.str(row.id),
      workflowId: this.str(row.workflow_id),
      cronExpression: this.str(row.cron_expression),
      enabled: row.enabled === 1,
      enqueueOptions,
      createdAt: this.str(row.created_at),
      lastRunAt: row.last_run_at ? this.str(row.last_run_at) : null,
    };
  }

  private str(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }
}
