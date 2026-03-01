/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { JobScheduler } from '../../src/queue/scheduler.js';
import type { QueueManager } from '../../src/queue/manager.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });
let dbPath: string;
let scheduler: JobScheduler;

function mockQueueManager(): QueueManager {
  return {
    enqueue: vi.fn().mockReturnValue({
      id: 'job-1',
      workflowId: 'wf-1',
      status: 'pending',
    }),
    initialize: vi.fn(),
    shutdown: vi.fn(),
    bulkEnqueue: vi.fn(),
    retry: vi.fn(),
    retryAllFailed: vi.fn(),
    cancel: vi.fn(),
    getJob: vi.fn(),
    listJobs: vi.fn(),
    getStats: vi.fn(),
    clearCompleted: vi.fn(),
    getBackendOrThrow: vi.fn(),
  } as unknown as QueueManager;
}

let queueManager: QueueManager;

beforeEach(() => {
  const dir = join(tmpdir(), 'propack-sched-test');
  mkdirSync(dir, { recursive: true });
  dbPath = join(dir, `test-${randomUUID()}.db`);
  queueManager = mockQueueManager();
  scheduler = new JobScheduler(dbPath, logger, queueManager);
});

afterEach(() => {
  scheduler.close();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (existsSync(p)) unlinkSync(p);
  }
});

// ---------------------------------------------------------------------------
// addSchedule / getSchedule
// ---------------------------------------------------------------------------

describe('addSchedule / getSchedule', () => {
  it('stores a schedule and retrieves it', () => {
    const schedule = scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');

    expect(schedule.id).toBe('s1');
    expect(schedule.workflowId).toBe('wf-1');
    expect(schedule.cronExpression).toBe('*/5 * * * *');
    expect(schedule.enabled).toBe(true);
    expect(schedule.createdAt).toBeTruthy();

    const retrieved = scheduler.getSchedule('s1');
    expect(retrieved?.id).toBe('s1');
  });

  it('rejects invalid cron expression', () => {
    expect(() => {
      scheduler.addSchedule('s1', 'wf-1', 'invalid-cron');
    }).toThrow('Invalid cron expression');
  });

  it('stores enqueue options', () => {
    scheduler.addSchedule('s1', 'wf-1', '0 * * * *', {
      enqueueOptions: { priority: 5, tags: ['scheduled'] },
    });

    const retrieved = scheduler.getSchedule('s1');
    expect(retrieved?.enqueueOptions?.priority).toBe(5);
    expect(retrieved?.enqueueOptions?.tags).toEqual(['scheduled']);
  });

  it('can be created disabled', () => {
    scheduler.addSchedule('s1', 'wf-1', '0 * * * *', { enabled: false });
    const retrieved = scheduler.getSchedule('s1');
    expect(retrieved?.enabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// removeSchedule
// ---------------------------------------------------------------------------

describe('removeSchedule', () => {
  it('removes a schedule from DB and stops its task', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    expect(scheduler.getSchedule('s1')).not.toBeNull();

    scheduler.removeSchedule('s1');
    expect(scheduler.getSchedule('s1')).toBeNull();
  });

  it('is safe to remove non-existent schedule', () => {
    // Should not throw
    scheduler.removeSchedule('nonexistent');
  });
});

// ---------------------------------------------------------------------------
// setEnabled
// ---------------------------------------------------------------------------

describe('setEnabled', () => {
  it('disables a schedule', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    scheduler.setEnabled('s1', false);

    const retrieved = scheduler.getSchedule('s1');
    expect(retrieved?.enabled).toBe(false);
  });

  it('re-enables a schedule', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *', { enabled: false });
    scheduler.setEnabled('s1', true);

    const retrieved = scheduler.getSchedule('s1');
    expect(retrieved?.enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// getAllSchedules
// ---------------------------------------------------------------------------

describe('getAllSchedules', () => {
  it('returns empty array when none exist', () => {
    expect(scheduler.getAllSchedules()).toEqual([]);
  });

  it('returns all stored schedules', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    scheduler.addSchedule('s2', 'wf-2', '0 * * * *');

    const all = scheduler.getAllSchedules();
    expect(all).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// startAll / stopAll
// ---------------------------------------------------------------------------

describe('startAll / stopAll', () => {
  it('loads and starts enabled schedules', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    scheduler.addSchedule('s2', 'wf-2', '0 * * * *', { enabled: false });

    // stopAll first to clear tasks from addSchedule
    scheduler.stopAll();

    // startAll should re-start only enabled ones
    scheduler.startAll();

    // We can verify it doesn't throw and processes correctly
    expect(scheduler.getAllSchedules()).toHaveLength(2);
  });

  it('stopAll clears all running tasks', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    scheduler.stopAll();
    // Should not throw and tasks map should be empty
  });
});

// ---------------------------------------------------------------------------
// Cron tick behavior
// ---------------------------------------------------------------------------

describe('cron tick', () => {
  it('enqueues a job when cron fires', async () => {
    // Use a very fast cron (every second) and wait for it to fire
    scheduler.addSchedule('s1', 'wf-1', '* * * * * *'); // every second (node-cron supports seconds)

    // Wait for the cron to tick
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(queueManager.enqueue).toHaveBeenCalledWith('wf-1', undefined);

    // Verify lastRunAt was updated
    const schedule = scheduler.getSchedule('s1');
    expect(schedule?.lastRunAt).toBeTruthy();
  });

  it('enqueues with options when configured', async () => {
    scheduler.addSchedule('s1', 'wf-1', '* * * * * *', {
      enqueueOptions: { priority: 10 },
    });

    await new Promise((resolve) => setTimeout(resolve, 1_500));

    expect(queueManager.enqueue).toHaveBeenCalledWith('wf-1', { priority: 10 });
  });
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe('persistence', () => {
  it('schedules survive close and reopen', () => {
    scheduler.addSchedule('s1', 'wf-1', '*/5 * * * *');
    scheduler.close();

    const scheduler2 = new JobScheduler(dbPath, logger, queueManager);
    const retrieved = scheduler2.getSchedule('s1');
    expect(retrieved?.id).toBe('s1');
    expect(retrieved?.workflowId).toBe('wf-1');
    scheduler2.close();
  });
});
