import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import pino from 'pino';
import { Migrator } from '../../src/db/migrator.js';
import type { Migration } from '../../src/db/migrator.js';
import { migration001 } from '../../src/db/migrations/001_initial.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
let dbPath: string;
let db: Database.Database;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-migrator-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
});

afterEach(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Migrator', () => {
  it('creates _migrations table on construction', () => {
    new Migrator(db, logger, []);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_migrations'")
      .all();
    expect(tables).toHaveLength(1);
  });

  it('runs a single migration', () => {
    const m: Migration = {
      id: '001',
      name: 'test',
      up(database) {
        database.exec('CREATE TABLE test_table (id TEXT PRIMARY KEY)');
      },
    };

    const migrator = new Migrator(db, logger, [m]);
    const count = migrator.run();

    expect(count).toBe(1);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='test_table'")
      .all();
    expect(tables).toHaveLength(1);
  });

  it('records applied migrations', () => {
    const m: Migration = {
      id: '001',
      name: 'test',
      up(database) {
        database.exec('CREATE TABLE test_table (id TEXT PRIMARY KEY)');
      },
    };

    const migrator = new Migrator(db, logger, [m]);
    migrator.run();

    const applied = migrator.getApplied();
    expect(applied).toHaveLength(1);
    expect(applied[0].id).toBe('001');
    expect(applied[0].name).toBe('test');
    expect(applied[0].applied_at).toBeTruthy();
  });

  it('skips already-applied migrations', () => {
    const m: Migration = {
      id: '001',
      name: 'test',
      up(database) {
        database.exec('CREATE TABLE test_table (id TEXT PRIMARY KEY)');
      },
    };

    const migrator = new Migrator(db, logger, [m]);
    expect(migrator.run()).toBe(1);
    expect(migrator.run()).toBe(0); // Second run skips
  });

  it('runs multiple migrations in order', () => {
    const migrations: Migration[] = [
      {
        id: '001',
        name: 'first',
        up(database) {
          database.exec('CREATE TABLE first_table (id TEXT PRIMARY KEY)');
        },
      },
      {
        id: '002',
        name: 'second',
        up(database) {
          database.exec('CREATE TABLE second_table (id TEXT PRIMARY KEY)');
        },
      },
    ];

    const migrator = new Migrator(db, logger, migrations);
    const count = migrator.run();

    expect(count).toBe(2);
    expect(migrator.getApplied()).toHaveLength(2);
  });

  it('only runs new migrations when some are already applied', () => {
    const m1: Migration = {
      id: '001',
      name: 'first',
      up(database) {
        database.exec('CREATE TABLE first_table (id TEXT PRIMARY KEY)');
      },
    };

    const m2: Migration = {
      id: '002',
      name: 'second',
      up(database) {
        database.exec('CREATE TABLE second_table (id TEXT PRIMARY KEY)');
      },
    };

    // Run first migration
    const migrator1 = new Migrator(db, logger, [m1]);
    expect(migrator1.run()).toBe(1);

    // Run both — only second should apply
    const migrator2 = new Migrator(db, logger, [m1, m2]);
    expect(migrator2.run()).toBe(1);
    expect(migrator2.getApplied()).toHaveLength(2);
  });

  it('returns 0 when no migrations to run', () => {
    const migrator = new Migrator(db, logger, []);
    expect(migrator.run()).toBe(0);
  });

  it('rolls back on migration failure', () => {
    const m: Migration = {
      id: '001',
      name: 'bad',
      up() {
        throw new Error('Migration failed');
      },
    };

    const migrator = new Migrator(db, logger, [m]);
    expect(() => migrator.run()).toThrow('Migration failed');
    expect(migrator.getApplied()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 001_initial migration
// ---------------------------------------------------------------------------

describe('migration 001_initial', () => {
  it('creates sync_state, jobs, and schedules tables', () => {
    const migrator = new Migrator(db, logger, [migration001]);
    migrator.run();

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];

    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain('sync_state');
    expect(tableNames).toContain('jobs');
    expect(tableNames).toContain('schedules');
  });

  it('creates indexes on jobs table', () => {
    const migrator = new Migrator(db, logger, [migration001]);
    migrator.run();

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='jobs'")
      .all() as { name: string }[];

    const indexNames = indexes.map((i) => i.name);
    expect(indexNames).toContain('idx_jobs_status');
    expect(indexNames).toContain('idx_jobs_workflow_id');
    expect(indexNames).toContain('idx_jobs_scheduled_for');
  });

  it('is idempotent (safe to run twice)', () => {
    const migrator = new Migrator(db, logger, [migration001]);
    migrator.run();

    // Running the UP function directly again should not throw
    // because all CREATE statements use IF NOT EXISTS
    expect(() => migration001.up(db)).not.toThrow();
  });
});
