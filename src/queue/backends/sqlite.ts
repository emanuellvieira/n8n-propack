import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { Logger } from '../../core/logger.js';
import type {
  QueueBackend,
  Job,
  JobFilter,
  JobStatus,
  QueueStats,
} from '../types.js';

// ---------------------------------------------------------------------------
// SQLite Queue Backend
// ---------------------------------------------------------------------------

export class SqliteQueueBackend implements QueueBackend {
  private readonly db: Database.Database;
  private readonly logger: Logger;

  constructor(dbPath: string, logger: Logger) {
    this.logger = logger.child({ component: 'queue-sqlite' });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id            TEXT PRIMARY KEY,
        workflow_id   TEXT NOT NULL,
        payload       TEXT NOT NULL DEFAULT '{}',
        status        TEXT NOT NULL DEFAULT 'pending',
        priority      INTEGER NOT NULL DEFAULT 0,
        attempts      INTEGER NOT NULL DEFAULT 0,
        max_attempts  INTEGER NOT NULL DEFAULT 3,
        created_at    TEXT NOT NULL,
        started_at    TEXT,
        completed_at  TEXT,
        scheduled_for TEXT,
        error         TEXT,
        result        TEXT,
        tags          TEXT NOT NULL DEFAULT '[]'
      )
    `);

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status);
      CREATE INDEX IF NOT EXISTS idx_jobs_workflow_id ON jobs (workflow_id);
      CREATE INDEX IF NOT EXISTS idx_jobs_scheduled_for ON jobs (scheduled_for);
    `);

    this.logger.debug('Jobs table ready');
  }

  // -----------------------------------------------------------------------
  // QueueBackend interface
  // -----------------------------------------------------------------------

  enqueue(job: Job): void {
    this.db
      .prepare(`
        INSERT INTO jobs (
          id, workflow_id, payload, status, priority, attempts, max_attempts,
          created_at, started_at, completed_at, scheduled_for, error, result, tags
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        job.id,
        job.workflowId,
        JSON.stringify(job.payload),
        job.status,
        job.priority,
        job.attempts,
        job.maxAttempts,
        job.createdAt,
        job.startedAt,
        job.completedAt,
        job.scheduledFor,
        job.error,
        job.result ? JSON.stringify(job.result) : null,
        JSON.stringify(job.tags),
      );
  }

  dequeue(): Job | null {
    const now = new Date().toISOString();

    // Use a transaction for atomicity: SELECT + UPDATE in one step
    const row = this.db.transaction(() => {
      const found = this.db
        .prepare(`
          SELECT * FROM jobs
          WHERE status = 'pending'
            AND (scheduled_for IS NULL OR scheduled_for <= ?)
          ORDER BY priority DESC, created_at ASC
          LIMIT 1
        `)
        .get(now) as Record<string, unknown> | undefined;

      if (!found) return null;

      this.db
        .prepare(`UPDATE jobs SET status = 'running', started_at = ? WHERE id = ?`)
        .run(now, found.id as string);

      return { ...found, status: 'running', started_at: now };
    })();

    if (!row) return null;
    return this.toJob(row as Record<string, unknown>);
  }

  getJob(id: string): Job | null {
    const row = this.db
      .prepare('SELECT * FROM jobs WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;

    return row ? this.toJob(row) : null;
  }

  updateJob(job: Job): void {
    this.db
      .prepare(`
        UPDATE jobs SET
          workflow_id = ?, payload = ?, status = ?, priority = ?,
          attempts = ?, max_attempts = ?, started_at = ?, completed_at = ?,
          scheduled_for = ?, error = ?, result = ?, tags = ?
        WHERE id = ?
      `)
      .run(
        job.workflowId,
        JSON.stringify(job.payload),
        job.status,
        job.priority,
        job.attempts,
        job.maxAttempts,
        job.startedAt,
        job.completedAt,
        job.scheduledFor,
        job.error,
        job.result ? JSON.stringify(job.result) : null,
        JSON.stringify(job.tags),
        job.id,
      );
  }

  listJobs(filter?: JobFilter): Job[] {
    let sql = 'SELECT * FROM jobs WHERE 1=1';
    const params: unknown[] = [];

    if (filter?.status) {
      sql += ' AND status = ?';
      params.push(filter.status);
    }
    if (filter?.workflowId) {
      sql += ' AND workflow_id = ?';
      params.push(filter.workflowId);
    }

    sql += ' ORDER BY priority DESC, created_at DESC';

    if (filter?.limit) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
    }
    if (filter?.offset) {
      sql += ' OFFSET ?';
      params.push(filter.offset);
    }

    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.toJob(r));
  }

  getJobsByStatus(status: JobStatus): Job[] {
    const rows = this.db
      .prepare('SELECT * FROM jobs WHERE status = ? ORDER BY priority DESC, created_at ASC')
      .all(status) as Record<string, unknown>[];

    return rows.map((r) => this.toJob(r));
  }

  retryJob(id: string): Job | null {
    const job = this.getJob(id);
    if (!job) return null;
    if (job.status !== 'failed') return null;

    job.status = 'pending';
    job.error = null;
    job.startedAt = null;
    job.completedAt = null;
    this.updateJob(job);
    return job;
  }

  clearCompleted(olderThan?: Date): number {
    let sql = `DELETE FROM jobs WHERE status = 'completed'`;
    const params: unknown[] = [];

    if (olderThan) {
      sql += ' AND completed_at < ?';
      params.push(olderThan.toISOString());
    }

    const result = this.db.prepare(sql).run(...params);
    return result.changes;
  }

  getStats(): QueueStats {
    const rows = this.db
      .prepare(`
        SELECT status, COUNT(*) as count FROM jobs GROUP BY status
      `)
      .all() as { status: string; count: number }[];

    const stats: QueueStats = { pending: 0, running: 0, completed: 0, failed: 0, total: 0 };
    for (const row of rows) {
      const s = row.status as keyof Omit<QueueStats, 'total'>;
      if (s in stats) {
        stats[s] = row.count;
      }
      stats.total += row.count;
    }
    return stats;
  }

  close(): void {
    this.db.close();
  }

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  /** Build a Job from a raw SQLite row. */
  private toJob(row: Record<string, unknown>): Job {
    return {
      id: this.str(row.id),
      workflowId: this.str(row.workflow_id),
      payload: this.parseJson(row.payload) as Record<string, unknown>,
      status: this.str(row.status) as JobStatus,
      priority: Number(row.priority ?? 0),
      attempts: Number(row.attempts ?? 0),
      maxAttempts: Number(row.max_attempts ?? 3),
      createdAt: this.str(row.created_at),
      startedAt: row.started_at ? this.str(row.started_at) : null,
      completedAt: row.completed_at ? this.str(row.completed_at) : null,
      scheduledFor: row.scheduled_for ? this.str(row.scheduled_for) : null,
      error: row.error ? this.str(row.error) : null,
      result: row.result ? this.parseJson(row.result) as Record<string, unknown> : null,
      tags: this.parseJson(row.tags) as string[],
    };
  }

  /** Safely parse a JSON column, defaulting to the raw value on failure. */
  static createId(): string {
    return randomUUID();
  }

  private str(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  private parseJson(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
}
