import Database from 'better-sqlite3';
import type { Logger } from '../core/logger.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Migration {
  id: string;
  name: string;
  up: (db: Database.Database) => void;
}

interface MigrationRecord {
  id: string;
  name: string;
  applied_at: string;
}

// ---------------------------------------------------------------------------
// Migrator
// ---------------------------------------------------------------------------

export class Migrator {
  private readonly db: Database.Database;
  private readonly logger: Logger;
  private readonly migrations: Migration[];

  constructor(db: Database.Database, logger: Logger, migrations: Migration[]) {
    this.db = db;
    this.logger = logger.child({ component: 'migrator' });
    this.migrations = migrations;
    this.ensureMigrationTable();
  }

  private ensureMigrationTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS _migrations (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )
    `);
  }

  /** Run all pending migrations in order. Returns count of applied migrations. */
  run(): number {
    const applied = this.getApplied();
    const appliedIds = new Set(applied.map((m) => m.id));
    let count = 0;

    for (const migration of this.migrations) {
      if (appliedIds.has(migration.id)) {
        this.logger.debug({ id: migration.id, name: migration.name }, 'Migration already applied');
        continue;
      }

      this.logger.info({ id: migration.id, name: migration.name }, 'Applying migration');

      // Run each migration in a transaction
      this.db.transaction(() => {
        migration.up(this.db);

        this.db
          .prepare('INSERT INTO _migrations (id, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.id, migration.name, new Date().toISOString());
      })();

      count++;
      this.logger.info({ id: migration.id, name: migration.name }, 'Migration applied');
    }

    if (count === 0) {
      this.logger.debug('No pending migrations');
    } else {
      this.logger.info({ count }, 'Migrations complete');
    }

    return count;
  }

  /** Get list of already-applied migrations. */
  getApplied(): MigrationRecord[] {
    return this.db
      .prepare('SELECT * FROM _migrations ORDER BY id ASC')
      .all() as MigrationRecord[];
  }
}
