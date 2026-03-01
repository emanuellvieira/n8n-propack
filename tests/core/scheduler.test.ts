/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import { AppScheduler } from '../../src/core/scheduler.js';
import type { SchedulerDeps } from '../../src/core/scheduler.js';
import type { SyncEngine, SyncReport } from '../../src/sync/engine.js';
import type { QueueManager } from '../../src/queue/manager.js';
import type { N8nClient } from '../../src/n8n/client.js';
import type { GitHubClient } from '../../src/github/client.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });

function mockDeps(): SchedulerDeps {
  const syncReport: SyncReport = {
    created: 1,
    updated: 0,
    deleted: 0,
    unchanged: 2,
    errors: [],
    timestamp: new Date().toISOString(),
  };

  return {
    logger,
    syncEngine: {
      syncAll: vi.fn().mockResolvedValue(syncReport),
    } as unknown as SyncEngine,
    queueManager: {
      clearCompleted: vi.fn().mockReturnValue(5),
    } as unknown as QueueManager,
    n8n: {
      healthCheck: vi.fn().mockResolvedValue(true),
    } as unknown as N8nClient,
    github: {
      healthCheck: vi.fn().mockResolvedValue(true),
    } as unknown as GitHubClient,
    dbHealthy: vi.fn().mockReturnValue(true),
  };
}

let scheduler: AppScheduler;

afterEach(() => {
  scheduler?.stop();
});

// ---------------------------------------------------------------------------
// Constructor & start/stop
// ---------------------------------------------------------------------------

describe('start / stop', () => {
  beforeEach(() => {
    scheduler = new AppScheduler(mockDeps(), {
      syncEnabled: false,
    });
  });

  it('starts without errors', () => {
    expect(() => scheduler.start()).not.toThrow();
  });

  it('stops without errors', () => {
    scheduler.start();
    expect(() => scheduler.stop()).not.toThrow();
  });

  it('is safe to call start twice', () => {
    scheduler.start();
    expect(() => scheduler.start()).not.toThrow();
  });

  it('is safe to call stop without starting', () => {
    expect(() => scheduler.stop()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// getSchedules
// ---------------------------------------------------------------------------

describe('getSchedules', () => {
  it('returns all three tasks', () => {
    scheduler = new AppScheduler(mockDeps());
    const schedules = scheduler.getSchedules();

    expect(schedules).toHaveLength(3);
    const names = schedules.map((s) => s.name);
    expect(names).toContain('sync');
    expect(names).toContain('cleanup');
    expect(names).toContain('healthCheck');
  });

  it('respects syncEnabled option', () => {
    scheduler = new AppScheduler(mockDeps(), { syncEnabled: false });
    const sync = scheduler.getSchedules().find((s) => s.name === 'sync');
    expect(sync?.enabled).toBe(false);
  });

  it('uses custom cron expressions', () => {
    scheduler = new AppScheduler(mockDeps(), {
      syncCron: '0 */2 * * *',
      cleanupCron: '0 3 * * *',
      healthCheckCron: '*/10 * * * *',
    });

    const schedules = scheduler.getSchedules();
    const crons = Object.fromEntries(schedules.map((s) => [s.name, s.cron]));
    expect(crons.sync).toBe('0 */2 * * *');
    expect(crons.cleanup).toBe('0 3 * * *');
    expect(crons.healthCheck).toBe('*/10 * * * *');
  });

  it('has human-readable descriptions for common patterns', () => {
    scheduler = new AppScheduler(mockDeps(), {
      syncCron: '*/30 * * * *',
      cleanupCron: '0 0 * * *',
      healthCheckCron: '*/5 * * * *',
    });

    const schedules = scheduler.getSchedules();
    const descs = Object.fromEntries(schedules.map((s) => [s.name, s.nextDescription]));
    expect(descs.sync).toBe('every 30 minutes');
    expect(descs.cleanup).toBe('daily at midnight');
    expect(descs.healthCheck).toBe('every 5 minutes');
  });
});

// ---------------------------------------------------------------------------
// updateSchedule
// ---------------------------------------------------------------------------

describe('updateSchedule', () => {
  it('updates cron expression', () => {
    scheduler = new AppScheduler(mockDeps());
    scheduler.updateSchedule('cleanup', '0 2 * * *');

    const cleanup = scheduler.getSchedules().find((s) => s.name === 'cleanup');
    expect(cleanup?.cron).toBe('0 2 * * *');
  });

  it('throws for invalid cron', () => {
    scheduler = new AppScheduler(mockDeps());
    expect(() => scheduler.updateSchedule('cleanup', 'bad-cron')).toThrow('Invalid cron');
  });

  it('throws for unknown task', () => {
    scheduler = new AppScheduler(mockDeps());
    expect(() => scheduler.updateSchedule('unknown' as never, '* * * * *')).toThrow('Unknown task');
  });
});

// ---------------------------------------------------------------------------
// Task execution
// ---------------------------------------------------------------------------

describe('sync task', () => {
  it('calls syncAll on tick', async () => {
    const deps = mockDeps();
    // Use every-second cron to trigger quickly
    scheduler = new AppScheduler(deps, {
      syncEnabled: true,
      syncCron: '* * * * * *',
    });
    scheduler.start();

    await new Promise((r) => setTimeout(r, 1_500));

    expect(deps.syncEngine.syncAll).toHaveBeenCalled();
  });

  it('does not run when sync is disabled', async () => {
    const deps = mockDeps();
    scheduler = new AppScheduler(deps, {
      syncEnabled: false,
      syncCron: '* * * * * *',
    });
    scheduler.start();

    await new Promise((r) => setTimeout(r, 1_500));

    expect(deps.syncEngine.syncAll).not.toHaveBeenCalled();
  });
});

describe('cleanup task', () => {
  it('calls clearCompleted on tick', async () => {
    const deps = mockDeps();
    scheduler = new AppScheduler(deps, {
      cleanupCron: '* * * * * *',
      cleanupMaxAgeDays: 7,
    });
    scheduler.start();

    await new Promise((r) => setTimeout(r, 1_500));

    expect(deps.queueManager.clearCompleted).toHaveBeenCalled();
    // Verify cutoff date is roughly 7 days ago
    const call = (deps.queueManager.clearCompleted as ReturnType<typeof vi.fn>).mock.calls[0];
    const cutoff = call[0] as Date;
    const daysDiff = (Date.now() - cutoff.getTime()) / (24 * 60 * 60 * 1_000);
    expect(daysDiff).toBeGreaterThan(6.9);
    expect(daysDiff).toBeLessThan(7.1);
  });
});

describe('health check task', () => {
  it('calls health checks on tick', async () => {
    const deps = mockDeps();
    scheduler = new AppScheduler(deps, {
      healthCheckCron: '* * * * * *',
    });
    scheduler.start();

    await new Promise((r) => setTimeout(r, 1_500));

    expect(deps.n8n.healthCheck).toHaveBeenCalled();
    expect(deps.github.healthCheck).toHaveBeenCalled();
    expect(deps.dbHealthy).toHaveBeenCalled();
  });

  it('handles health check failures gracefully', async () => {
    const deps = mockDeps();
    (deps.n8n.healthCheck as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    (deps.github.healthCheck as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    (deps.dbHealthy as ReturnType<typeof vi.fn>).mockReturnValue(false);

    scheduler = new AppScheduler(deps, {
      healthCheckCron: '* * * * * *',
    });
    scheduler.start();

    await new Promise((r) => setTimeout(r, 1_500));

    // Should not throw — just log warnings
    expect(deps.n8n.healthCheck).toHaveBeenCalled();
  });
});
