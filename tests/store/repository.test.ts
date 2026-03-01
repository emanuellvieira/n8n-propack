import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import pino from 'pino';
import { VariableRepository } from '../../src/store/repository.js';
import { migration002 } from '../../src/db/migrations/002_variables.js';

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
const ENCRYPTION_KEY = 'test-encryption-key-at-least-32-characters!!';
let dbPath: string;
let db: Database.Database;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-repo-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  // Run the variables migration
  migration002.up(db);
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

describe('VariableRepository', () => {
  describe('CRUD operations', () => {
    it('sets and gets a plain variable', async () => {
      const repo = new VariableRepository(db, logger);
      const created = await repo.set({
        key: 'MY_VAR',
        value: 'hello',
        sensitive: false,
        description: 'A test var',
        category: 'test',
      });

      expect(created.key).toBe('MY_VAR');
      expect(created.value).toBe('hello');
      expect(created.sensitive).toBe(false);
      expect(created.description).toBe('A test var');
      expect(created.category).toBe('test');
      expect(created.createdAt).toBeTruthy();
      expect(created.updatedAt).toBeTruthy();

      const fetched = await repo.get('MY_VAR');
      expect(fetched).not.toBeNull();
      expect(fetched!.value).toBe('hello');
    });

    it('sets and gets a sensitive variable (encrypted)', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({
        key: 'SECRET_KEY',
        value: 'sk-super-secret',
        sensitive: true,
      });

      const fetched = await repo.get('SECRET_KEY');
      expect(fetched).not.toBeNull();
      expect(fetched!.value).toBe('sk-super-secret');
      expect(fetched!.sensitive).toBe(true);

      // Verify raw DB value is encrypted
      const raw = db.prepare('SELECT value FROM variables WHERE key = ?').get('SECRET_KEY') as { value: string };
      expect(raw.value.startsWith('enc.v1.')).toBe(true);
    });

    it('throws when creating sensitive var without encryption key', async () => {
      const repo = new VariableRepository(db, logger); // no key
      await expect(
        repo.set({ key: 'MY_SECRET', value: 'val', sensitive: true }),
      ).rejects.toThrow('PROPACK_ENCRYPTION_KEY is not configured');
    });

    it('upserts (updates existing variable)', async () => {
      const repo = new VariableRepository(db, logger);
      const v1 = await repo.set({ key: 'MY_VAR', value: 'v1', sensitive: false });
      const v2 = await repo.set({ key: 'MY_VAR', value: 'v2', sensitive: false, description: 'updated' });

      expect(v2.value).toBe('v2');
      expect(v2.description).toBe('updated');
      // createdAt should be preserved
      expect(v2.createdAt).toBe(v1.createdAt);
      // updatedAt should change
      expect(v2.updatedAt).toBeTruthy();
    });

    it('deletes a variable', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'TO_DELETE', value: 'val', sensitive: false });
      expect(repo.delete('TO_DELETE')).toBe(true);
      expect(await repo.get('TO_DELETE')).toBeNull();
    });

    it('returns false when deleting non-existent variable', () => {
      const repo = new VariableRepository(db, logger);
      expect(repo.delete('NOPE')).toBe(false);
    });

    it('returns null for non-existent variable', async () => {
      const repo = new VariableRepository(db, logger);
      expect(await repo.get('DOES_NOT_EXIST')).toBeNull();
    });
  });

  describe('key validation', () => {
    it('rejects lowercase keys', async () => {
      const repo = new VariableRepository(db, logger);
      await expect(
        repo.set({ key: 'lowercase', value: 'val', sensitive: false }),
      ).rejects.toThrow('UPPER_SNAKE_CASE');
    });

    it('rejects keys with reserved N8N_ prefix', async () => {
      const repo = new VariableRepository(db, logger);
      await expect(
        repo.set({ key: 'N8N_SECRET', value: 'val', sensitive: false }),
      ).rejects.toThrow('reserved');
    });

    it('rejects keys with reserved PROPACK_ prefix', async () => {
      const repo = new VariableRepository(db, logger);
      await expect(
        repo.set({ key: 'PROPACK_THING', value: 'val', sensitive: false }),
      ).rejects.toThrow('reserved');
    });

    it('rejects single character keys', async () => {
      const repo = new VariableRepository(db, logger);
      await expect(
        repo.set({ key: 'X', value: 'val', sensitive: false }),
      ).rejects.toThrow();
    });

    it('rejects keys longer than 50 chars', async () => {
      const repo = new VariableRepository(db, logger);
      const longKey = 'A' + 'B'.repeat(50);
      await expect(
        repo.set({ key: longKey, value: 'val', sensitive: false }),
      ).rejects.toThrow();
    });
  });

  describe('queries', () => {
    it('getAll returns all variables sorted by key', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'ZZ_LAST', value: '3', sensitive: false });
      await repo.set({ key: 'AA_FIRST', value: '1', sensitive: false });
      await repo.set({ key: 'MM_MID', value: '2', sensitive: false });

      const all = await repo.getAll();
      expect(all).toHaveLength(3);
      expect(all[0].key).toBe('AA_FIRST');
      expect(all[1].key).toBe('MM_MID');
      expect(all[2].key).toBe('ZZ_LAST');
    });

    it('getByCategory filters correctly', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'DB_HOST', value: 'localhost', sensitive: false, category: 'database' });
      await repo.set({ key: 'DB_PORT', value: '5432', sensitive: false, category: 'database' });
      await repo.set({ key: 'API_KEY', value: 'key', sensitive: false, category: 'api' });

      const dbVars = await repo.getByCategory('database');
      expect(dbVars).toHaveLength(2);
      expect(dbVars.every((v) => v.category === 'database')).toBe(true);
    });

    it('getByKeys returns requested keys only', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'VAR_A', value: 'a', sensitive: false });
      await repo.set({ key: 'VAR_B', value: 'b', sensitive: false });
      await repo.set({ key: 'VAR_C', value: 'c', sensitive: false });

      const result = await repo.getByKeys(['VAR_A', 'VAR_C']);
      expect(result).toHaveLength(2);
      expect(result.map((v) => v.key)).toEqual(['VAR_A', 'VAR_C']);
    });

    it('getByKeys returns empty array for empty input', async () => {
      const repo = new VariableRepository(db, logger);
      const result = await repo.getByKeys([]);
      expect(result).toEqual([]);
    });

    it('exists returns true for existing key', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'EXISTS', value: 'yes', sensitive: false });
      expect(repo.exists('EXISTS')).toBe(true);
      expect(repo.exists('NOPE')).toBe(false);
    });

    it('count returns total count', async () => {
      const repo = new VariableRepository(db, logger);
      expect(repo.count()).toBe(0);
      await repo.set({ key: 'VAR_A', value: 'a', sensitive: false });
      await repo.set({ key: 'VAR_B', value: 'b', sensitive: false });
      expect(repo.count()).toBe(2);
    });

    it('countSensitive counts only sensitive vars', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({ key: 'PLAIN', value: 'p', sensitive: false });
      await repo.set({ key: 'SECRET', value: 's', sensitive: true });
      expect(repo.countSensitive()).toBe(1);
    });
  });

  describe('toFlatObject', () => {
    it('returns flat key-value object', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'HOST', value: 'localhost', sensitive: false });
      await repo.set({ key: 'PORT', value: '3000', sensitive: false });

      const flat = await repo.toFlatObject();
      expect(flat).toEqual({ HOST: 'localhost', PORT: '3000' });
    });

    it('filters by category', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'DB_HOST', value: 'db', sensitive: false, category: 'db' });
      await repo.set({ key: 'API_URL', value: 'url', sensitive: false, category: 'api' });

      const flat = await repo.toFlatObject({ category: 'db' });
      expect(flat).toEqual({ DB_HOST: 'db' });
    });

    it('filters by keys', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'VAR_A', value: 'a', sensitive: false });
      await repo.set({ key: 'VAR_B', value: 'b', sensitive: false });
      await repo.set({ key: 'VAR_C', value: 'c', sensitive: false });

      const flat = await repo.toFlatObject({ keys: ['VAR_A', 'VAR_C'] });
      expect(flat).toEqual({ VAR_A: 'a', VAR_C: 'c' });
    });

    it('decrypts sensitive values in flat object', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({ key: 'MY_SECRET', value: 'decrypted-value', sensitive: true });

      const flat = await repo.toFlatObject();
      expect(flat.MY_SECRET).toBe('decrypted-value');
    });
  });

  describe('listSummaries', () => {
    it('masks sensitive values', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({ key: 'PLAIN_VAR', value: 'visible-value', sensitive: false });
      await repo.set({ key: 'SECRET_VAR', value: 'hidden-value', sensitive: true });

      const summaries = repo.listSummaries();
      expect(summaries).toHaveLength(2);

      const plain = summaries.find((s) => s.key === 'PLAIN_VAR')!;
      // Raw DB value is not encrypted, so the mask function is applied to the raw stored value
      expect(plain.sensitive).toBe(false);

      const secret = summaries.find((s) => s.key === 'SECRET_VAR')!;
      expect(secret.sensitive).toBe(true);
      expect(secret.value).toBe('[ENCRYPTED]');
    });
  });

  describe('bulkSet', () => {
    it('creates multiple variables', async () => {
      const repo = new VariableRepository(db, logger);
      const result = await repo.bulkSet([
        { key: 'BULK_A', value: 'a', sensitive: false },
        { key: 'BULK_B', value: 'b', sensitive: false },
      ], false);

      expect(result).toEqual({ created: 2, updated: 0, skipped: 0 });
      expect(repo.count()).toBe(2);
    });

    it('skips existing variables when overwrite is false', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'EXISTING', value: 'original', sensitive: false });

      const result = await repo.bulkSet([
        { key: 'EXISTING', value: 'new', sensitive: false },
        { key: 'NEW_ONE', value: 'val', sensitive: false },
      ], false);

      expect(result).toEqual({ created: 1, updated: 0, skipped: 1 });
      const existing = await repo.get('EXISTING');
      expect(existing!.value).toBe('original');
    });

    it('overwrites existing variables when overwrite is true', async () => {
      const repo = new VariableRepository(db, logger);
      await repo.set({ key: 'EXISTING', value: 'original', sensitive: false });

      const result = await repo.bulkSet([
        { key: 'EXISTING', value: 'updated', sensitive: false },
      ], true);

      expect(result).toEqual({ created: 0, updated: 1, skipped: 0 });
      const existing = await repo.get('EXISTING');
      expect(existing!.value).toBe('updated');
    });
  });

  describe('exportAll', () => {
    it('exports all variables', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({ key: 'PLAIN', value: 'val', sensitive: false });
      await repo.set({ key: 'SECRET', value: 'hidden', sensitive: true });

      const exported = await repo.exportAll(true);
      expect(exported).toHaveLength(2);
      expect(exported.find((v) => v.key === 'SECRET')!.value).toBe('hidden');
    });

    it('redacts sensitive values when includeSensitive is false', async () => {
      const repo = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo.set({ key: 'SECRET', value: 'hidden', sensitive: true });

      const exported = await repo.exportAll(false);
      expect(exported[0].value).toBe('[ENCRYPTED]');
    });
  });

  describe('decryption edge cases', () => {
    it('returns [ENCRYPTED] when no encryption key for sensitive row', async () => {
      // First create with encryption key
      const repo1 = new VariableRepository(db, logger, ENCRYPTION_KEY);
      await repo1.set({ key: 'MY_KEY', value: 'secret', sensitive: true });

      // Then read without encryption key
      const repo2 = new VariableRepository(db, logger); // no key
      const v = await repo2.get('MY_KEY');
      expect(v!.value).toBe('[ENCRYPTED]');
    });
  });
});
