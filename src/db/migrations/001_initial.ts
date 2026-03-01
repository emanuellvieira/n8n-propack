import type { Migration } from '../migrator.js';

/**
 * Initial migration — creates the sync_state and jobs tables.
 *
 * These tables were previously created inline by SyncStateManager and
 * SqliteQueueBackend. This migration centralizes table creation so the
 * database schema is managed in one place.
 */
export const migration001: Migration = {
  id: '001',
  name: 'initial',
  up(db) {
    // ----- Sync state -----
    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_state (
        workflow_id      TEXT PRIMARY KEY,
        last_synced_hash TEXT NOT NULL,
        last_synced_at   TEXT NOT NULL,
        github_sha       TEXT NOT NULL,
        github_path      TEXT NOT NULL
      )
    `);

    // ----- Job queue -----
    db.exec(`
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

    db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs (status)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_workflow_id ON jobs (workflow_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_scheduled_for ON jobs (scheduled_for)');

    // ----- Job schedules -----
    db.exec(`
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
  },
};
