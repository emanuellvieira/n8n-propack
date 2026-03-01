import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import { Migrator } from './migrator.js';
import { migration001 } from './migrations/001_initial.js';
import { migration002 } from './migrations/002_variables.js';

// ---------------------------------------------------------------------------
// All migrations in order
// ---------------------------------------------------------------------------

const allMigrations = [migration001, migration002];

// ---------------------------------------------------------------------------
// Database initializer
// ---------------------------------------------------------------------------

/**
 * Opens (or creates) the SQLite database, runs pending migrations,
 * and returns the ready-to-use database instance.
 */
export function initDatabase(dbPath: string, logger: Logger): Database.Database {
  const log = logger.child({ component: 'database' });

  // Ensure the parent directory exists
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  log.info({ path: dbPath }, 'Database opened');

  // Run migrations
  const migrator = new Migrator(db, logger, allMigrations);
  migrator.run();

  return db;
}

export { Migrator } from './migrator.js';
