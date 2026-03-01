import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import pino from 'pino';
import { VariableRepository } from '../../src/store/repository.js';
import { migration002 } from '../../src/db/migrations/002_variables.js';
import { createTestServer, type TestServer } from './helpers.js';

// ---------------------------------------------------------------------------
// Setup: real SQLite + VariableRepository
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
const ENCRYPTION_KEY = 'test-encryption-key-at-least-32-characters!!';
let dbPath: string;
let db: Database.Database;
let repo: VariableRepository;
let server: TestServer;

beforeAll(async () => {
  const dir = join(tmpdir(), 'propack-vars-api-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  migration002.up(db);

  repo = new VariableRepository(db, logger, ENCRYPTION_KEY);

  // Seed some data
  await repo.set({ key: 'SEED_VAR', value: 'seed-value', sensitive: false, category: 'test' });
  await repo.set({ key: 'SEED_SECRET', value: 'secret-val', sensitive: true, category: 'test' });

  server = await createTestServer({
    varsRepository: repo,
    config: {
      n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
      github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
      server: { port: 0, apiKey: 'test-api-key' },
      queue: { backend: 'sqlite', sqlitePath: ':memory:' },
      sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
      logging: { level: 'info', pretty: false },
      store: { encryptionKey: ENCRYPTION_KEY, allowExternalReads: false },
    },
  });
});

afterAll(async () => {
  await server?.close();
  db?.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('GET /api/vars', () => {
  it('returns flat key-value object', async () => {
    const res = await server.fetch('/api/vars');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, string>;
    expect(body.SEED_VAR).toBe('seed-value');
    expect(body.SEED_SECRET).toBe('secret-val'); // decrypted
  });

  it('filters by category', async () => {
    await repo.set({ key: 'OTHER_CAT', value: 'val', sensitive: false, category: 'other' });
    const res = await server.fetch('/api/vars?category=other');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, string>;
    expect(body.OTHER_CAT).toBe('val');
    expect(body.SEED_VAR).toBeUndefined();
  });

  it('filters by keys', async () => {
    const res = await server.fetch('/api/vars?keys=SEED_VAR');
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, string>;
    expect(body.SEED_VAR).toBe('seed-value');
    expect(body.SEED_SECRET).toBeUndefined();
  });
});

describe('GET /api/vars/_meta', () => {
  it('returns metadata with masked values', async () => {
    const res = await server.fetch('/api/vars/_meta');
    expect(res.status).toBe(200);
    const body = await res.json() as Array<{ key: string; value: string; sensitive: boolean }>;
    expect(Array.isArray(body)).toBe(true);
    const secretMeta = body.find((v) => v.key === 'SEED_SECRET');
    expect(secretMeta).toBeTruthy();
    expect(secretMeta!.value).toBe('[ENCRYPTED]');
    expect(secretMeta!.sensitive).toBe(true);
  });
});

describe('GET /api/vars/:key', () => {
  it('returns single value as text/plain', async () => {
    const res = await server.fetch('/api/vars/SEED_VAR');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toBe('seed-value');
  });

  it('returns 404 for missing variable', async () => {
    const res = await server.fetch('/api/vars/DOES_NOT_EXIST');
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/vars/:key', () => {
  it('creates a new variable', async () => {
    const res = await server.fetch('/api/vars/NEW_VAR', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'new-value', sensitive: false, category: 'test' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { key: string; value: string };
    expect(body.key).toBe('NEW_VAR');
    expect(body.value).toBe('new-value');
  });

  it('returns 400 for invalid key', async () => {
    const res = await server.fetch('/api/vars/invalid_lowercase', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'val' }),
    });
    expect(res.status).toBe(400);
  });

  it('returns 400 for missing value', async () => {
    const res = await server.fetch('/api/vars/GOOD_KEY', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it('returns 401 without API key', async () => {
    const res = await fetch(`${server.baseUrl}/api/vars/TEST_VAR`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'val' }),
    });
    expect(res.status).toBe(401);
  });

  it('redacts sensitive value in response', async () => {
    const res = await server.fetch('/api/vars/SENSITIVE_NEW', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: 'my-secret', sensitive: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { value: string };
    expect(body.value).toBe('[ENCRYPTED]');
  });
});

describe('DELETE /api/vars/:key', () => {
  it('deletes an existing variable', async () => {
    await repo.set({ key: 'TO_DELETE', value: 'val', sensitive: false });
    const res = await server.fetch('/api/vars/TO_DELETE', { method: 'DELETE' });
    expect(res.status).toBe(200);
    const body = await res.json() as { deleted: boolean; key: string };
    expect(body.deleted).toBe(true);
    expect(body.key).toBe('TO_DELETE');
  });

  it('returns 404 for non-existent variable', async () => {
    const res = await server.fetch('/api/vars/NO_SUCH_VAR', { method: 'DELETE' });
    expect(res.status).toBe(404);
  });

  it('returns 401 without API key', async () => {
    const res = await fetch(`${server.baseUrl}/api/vars/SEED_VAR`, { method: 'DELETE' });
    expect(res.status).toBe(401);
  });
});

describe('POST /api/vars/_bulk', () => {
  it('bulk creates variables', async () => {
    const res = await server.fetch('/api/vars/_bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        variables: [
          { key: 'BULK_A', value: 'a' },
          { key: 'BULK_B', value: 'b' },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { created: number; updated: number; skipped: number };
    expect(body.created).toBe(2);
  });

  it('returns 400 for empty variables array', async () => {
    const res = await server.fetch('/api/vars/_bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variables: [] }),
    });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/vars/_export', () => {
  it('exports without sensitive values', async () => {
    const res = await server.fetch('/api/vars/_export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { count: number; variables: Array<{ key: string; value: string; sensitive: boolean }> };
    expect(body.count).toBeGreaterThan(0);
    const secret = body.variables.find((v) => v.key === 'SEED_SECRET');
    expect(secret?.value).toBe('[ENCRYPTED]');
  });

  it('exports with sensitive values', async () => {
    const res = await server.fetch('/api/vars/_export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeSensitive: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { count: number; variables: Array<{ key: string; value: string }> };
    const secret = body.variables.find((v) => v.key === 'SEED_SECRET');
    expect(secret?.value).toBe('secret-val');
  });
});
