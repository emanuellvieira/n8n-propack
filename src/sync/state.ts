import Database from 'better-sqlite3';
import type { Logger } from '../core/logger.js';

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface SyncState {
  workflowId: string;
  lastSyncedHash: string;
  lastSyncedAt: string;
  githubSha: string;
  githubPath: string;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export class SyncStateManager {
  private readonly db: Database.Database;
  private readonly logger: Logger;

  constructor(dbPath: string, logger: Logger) {
    this.logger = logger.child({ component: 'sync-state' });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.init();
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_state (
        workflow_id   TEXT PRIMARY KEY,
        last_synced_hash TEXT NOT NULL,
        last_synced_at   TEXT NOT NULL,
        github_sha       TEXT NOT NULL,
        github_path      TEXT NOT NULL
      )
    `);
    this.logger.debug('sync_state table ready');
  }

  getState(workflowId: string): SyncState | null {
    const row = this.db
      .prepare('SELECT * FROM sync_state WHERE workflow_id = ?')
      .get(workflowId) as Record<string, string> | undefined;

    if (!row) return null;
    return this.toSyncState(row);
  }

  setState(workflowId: string, state: Omit<SyncState, 'workflowId'>): void {
    this.db
      .prepare(`
        INSERT INTO sync_state (workflow_id, last_synced_hash, last_synced_at, github_sha, github_path)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(workflow_id) DO UPDATE SET
          last_synced_hash = excluded.last_synced_hash,
          last_synced_at   = excluded.last_synced_at,
          github_sha       = excluded.github_sha,
          github_path      = excluded.github_path
      `)
      .run(
        workflowId,
        state.lastSyncedHash,
        state.lastSyncedAt,
        state.githubSha,
        state.githubPath,
      );
    this.logger.debug({ workflowId }, 'Sync state updated');
  }

  getAllStates(): SyncState[] {
    const rows = this.db
      .prepare('SELECT * FROM sync_state ORDER BY workflow_id')
      .all() as Record<string, string>[];

    return rows.map((row) => this.toSyncState(row));
  }

  deleteState(workflowId: string): void {
    this.db
      .prepare('DELETE FROM sync_state WHERE workflow_id = ?')
      .run(workflowId);
    this.logger.debug({ workflowId }, 'Sync state deleted');
  }

  close(): void {
    this.db.close();
  }

  private toSyncState(row: Record<string, string>): SyncState {
    return {
      workflowId: row.workflow_id,
      lastSyncedHash: row.last_synced_hash,
      lastSyncedAt: row.last_synced_at,
      githubSha: row.github_sha,
      githubPath: row.github_path,
    };
  }
}
