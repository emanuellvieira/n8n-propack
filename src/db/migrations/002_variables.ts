import type { Migration } from '../migrator.js';

/**
 * Add the variables table for the Global Variables Store.
 */
export const migration002: Migration = {
  id: '002',
  name: 'variables',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS variables (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        sensitive   INTEGER NOT NULL DEFAULT 0,
        description TEXT,
        category    TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )
    `);

    db.exec('CREATE INDEX IF NOT EXISTS idx_vars_category ON variables (category)');
  },
};
