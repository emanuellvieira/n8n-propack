import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { SyncStateManager } from '../../src/sync/state.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });

let dbPath: string;
let manager: SyncStateManager;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  manager = new SyncStateManager(dbPath, logger);
});

afterEach(() => {
  manager.close();
  // Clean up db files
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

function makeState(overrides: Partial<{
  lastSyncedHash: string;
  lastSyncedAt: string;
  githubSha: string;
  githubPath: string;
}> = {}) {
  return {
    lastSyncedHash: 'abc123hash',
    lastSyncedAt: '2025-01-01T00:00:00.000Z',
    githubSha: 'sha456',
    githubPath: 'workflows/test-1.json',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// getState / setState
// ---------------------------------------------------------------------------

describe('getState / setState', () => {
  it('returns null for non-existent workflow', () => {
    expect(manager.getState('999')).toBeNull();
  });

  it('stores and retrieves sync state', () => {
    const state = makeState();
    manager.setState('1', state);

    const result = manager.getState('1');
    expect(result).toEqual({
      workflowId: '1',
      ...state,
    });
  });

  it('updates existing state via upsert', () => {
    manager.setState('1', makeState({ lastSyncedHash: 'hash-v1' }));
    manager.setState('1', makeState({ lastSyncedHash: 'hash-v2', githubSha: 'new-sha' }));

    const result = manager.getState('1');
    expect(result?.lastSyncedHash).toBe('hash-v2');
    expect(result?.githubSha).toBe('new-sha');
  });
});

// ---------------------------------------------------------------------------
// getAllStates
// ---------------------------------------------------------------------------

describe('getAllStates', () => {
  it('returns empty array when no states exist', () => {
    expect(manager.getAllStates()).toEqual([]);
  });

  it('returns all stored states ordered by workflow_id', () => {
    manager.setState('3', makeState({ githubPath: 'workflows/c-3.json' }));
    manager.setState('1', makeState({ githubPath: 'workflows/a-1.json' }));
    manager.setState('2', makeState({ githubPath: 'workflows/b-2.json' }));

    const all = manager.getAllStates();
    expect(all).toHaveLength(3);
    expect(all.map((s) => s.workflowId)).toEqual(['1', '2', '3']);
  });
});

// ---------------------------------------------------------------------------
// deleteState
// ---------------------------------------------------------------------------

describe('deleteState', () => {
  it('removes a workflow state', () => {
    manager.setState('1', makeState());
    expect(manager.getState('1')).not.toBeNull();

    manager.deleteState('1');
    expect(manager.getState('1')).toBeNull();
  });

  it('is a no-op for non-existent workflow', () => {
    // Should not throw
    manager.deleteState('999');
    expect(manager.getAllStates()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Database persistence
// ---------------------------------------------------------------------------

describe('persistence', () => {
  it('data survives close and reopen', () => {
    manager.setState('1', makeState({ lastSyncedHash: 'persistent' }));
    manager.close();

    // Reopen
    const manager2 = new SyncStateManager(dbPath, logger);
    const result = manager2.getState('1');
    expect(result?.lastSyncedHash).toBe('persistent');
    manager2.close();
  });
});
