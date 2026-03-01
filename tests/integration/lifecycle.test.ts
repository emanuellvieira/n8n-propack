import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pino from 'pino';
import { createMockN8nServer, type MockN8nServer } from '../helpers/mockN8n.js';
import { createMockGitHubServer, type MockGitHubServer } from '../helpers/mockGitHub.js';
import { N8nClient } from '../../src/n8n/client.js';
import { GitHubClient } from '../../src/github/client.js';
import { SyncStateManager } from '../../src/sync/state.js';
import { SyncEngine } from '../../src/sync/engine.js';
import { QueueManager } from '../../src/queue/manager.js';
import { QueueWorker } from '../../src/queue/worker.js';
import { AppScheduler } from '../../src/core/scheduler.js';
import { AppLifecycle } from '../../src/core/lifecycle.js';
import { initDatabase } from '../../src/db/index.js';
import { createServer } from '../../src/api/server.js';
import type { Config } from '../../src/config/schema.js';

const logger = pino({ level: 'silent' });

function makeConfig(port: number, sqlitePath: string): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port, apiKey: 'test-key' },
    queue: { backend: 'sqlite', sqlitePath },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
  };
}

function patchGitHubUrl(client: GitHubClient, mockUrl: string): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access
  (client as any).buildUrl = (path: string, query?: Record<string, string>) => {
    const full = `${mockUrl}${path}`;
    const parsed = new URL(full);
    if (query) for (const [k, v] of Object.entries(query)) parsed.searchParams.set(k, v);
    return parsed.toString();
  };
}

describe('Integration: Lifecycle', () => {
  let mockN8n: MockN8nServer;
  let mockGitHub: MockGitHubServer;
  let lifecycle: AppLifecycle;
  let tmpDir: string;

  beforeAll(async () => {
    mockN8n = await createMockN8nServer();
    mockGitHub = await createMockGitHubServer();
  });

  afterAll(async () => {
    await mockN8n.close();
    await mockGitHub.close();
  });

  beforeEach(() => {
    mockN8n.reset();
    mockGitHub.reset();
    tmpDir = mkdtempSync(join(tmpdir(), 'propack-lc-'));
    lifecycle = new AppLifecycle(logger);
  });

  afterEach(async () => {
    try {
      await lifecycle.shutdown();
    } catch { /* may already be shutdown */ }
    try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  it('should complete full init and shutdown cycle', async () => {
    const dbPath = join(tmpDir, 'test.db');
    const config = makeConfig(0, dbPath);

    let n8nClient: N8nClient;
    let githubClient: GitHubClient;
    let stateManager: SyncStateManager;
    let syncEng: SyncEngine;
    let queueMgr: QueueManager;

    const components = await lifecycle.init({
      config,
      logger,

      initDatabase: () => initDatabase(dbPath, logger),

      createClients: () => {
        n8nClient = new N8nClient(mockN8n.url, 'test-key', {
          logger, maxAttempts: 1, baseDelayMs: 0,
        });
        githubClient = new GitHubClient(
          'tok', 'test-owner', 'test-repo', 'main',
          { logger, maxAttempts: 1, baseDelayMs: 0 },
        );
        patchGitHubUrl(githubClient, mockGitHub.url);
        return { n8n: n8nClient, github: githubClient };
      },

      verifyn8n: async (n8n) => {
        const ok = await n8n.healthCheck();
        if (!ok) throw new Error('n8n unreachable');
      },

      verifyGitHub: async (github) => {
        const ok = await github.healthCheck();
        if (!ok) throw new Error('GitHub unreachable');
      },

      createSyncLayer: (_db, n8n, github) => {
        stateManager = new SyncStateManager(dbPath, logger);
        syncEng = new SyncEngine(logger, n8n, github, stateManager, 'workflows');
        return { stateManager, syncEngine: syncEng };
      },

      createQueueLayer: async (cfg, log, n8n) => {
        queueMgr = new QueueManager(cfg, log);
        await queueMgr.initialize();
        const queueWorker = new QueueWorker(log, n8n, queueMgr.getBackendOrThrow(), {
          pollIntervalMs: 60_000, // Don't poll during test
        });
        queueWorker.start();
        return { queueManager: queueMgr, queueWorker };
      },

      createScheduler: (deps) => {
        return new AppScheduler({ logger, ...deps }, { syncEnabled: false });
      },

      startServer: () => {
        const { start } = createServer({
          config,
          logger,
          n8n: n8nClient,
          github: githubClient,
          syncEngine: syncEng,
          queueManager: queueMgr,
          dbHealthy: () => true,
        });
        return start();
      },
    });

    // Verify all components initialized
    expect(components.db).toBeDefined();
    expect(components.n8n).toBeDefined();
    expect(components.github).toBeDefined();
    expect(components.syncEngine).toBeDefined();
    expect(components.queueManager).toBeDefined();
    expect(components.queueWorker).toBeDefined();
    expect(components.scheduler).toBeDefined();
    expect(components.server).toBeDefined();

    // Verify health
    expect(lifecycle.isHealthy()).toBe(true);
    const health = lifecycle.getHealth();
    expect(health.length).toBeGreaterThanOrEqual(6);
    for (const h of health) {
      expect(h.status).toBe('running');
    }

    // Graceful shutdown
    await lifecycle.shutdown();

    // After shutdown, components should be stopped
    expect(lifecycle.getComponentStatus('apiServer')).toBe('stopped');
    expect(lifecycle.getComponentStatus('scheduler')).toBe('stopped');
    expect(lifecycle.getComponentStatus('database')).toBe('stopped');
  });

  it('should fail gracefully when n8n is unreachable', async () => {
    const dbPath = join(tmpDir, 'test2.db');
    const config = makeConfig(0, dbPath);

    // Inject error on n8n health endpoint
    mockN8n.state.errors.set('/api/v1/healthz', { status: 500, body: { error: 'down' } });

    await expect(lifecycle.init({
      config,
      logger,
      initDatabase: () => initDatabase(dbPath, logger),
      createClients: () => {
        const n8n = new N8nClient(mockN8n.url, 'test-key', {
          logger, maxAttempts: 1, baseDelayMs: 0,
        });
        const github = new GitHubClient(
          'tok', 'test-owner', 'test-repo', 'main',
          { logger, maxAttempts: 1, baseDelayMs: 0 },
        );
        return { n8n, github };
      },
      verifyn8n: async (n8n) => {
        const ok = await n8n.healthCheck();
        if (!ok) throw new Error('n8n unreachable');
      },
      verifyGitHub: async (github) => {
        const ok = await github.healthCheck();
        if (!ok) throw new Error('GitHub unreachable');
      },
      createSyncLayer: (_db, n8n, github) => {
        const sm = new SyncStateManager(dbPath, logger);
        const se = new SyncEngine(logger, n8n, github, sm, 'workflows');
        return { stateManager: sm, syncEngine: se };
      },
      createQueueLayer: async (cfg, log, n8n) => {
        const qm = new QueueManager(cfg, log);
        await qm.initialize();
        const qw = new QueueWorker(log, n8n, qm.getBackendOrThrow());
        return { queueManager: qm, queueWorker: qw };
      },
      createScheduler: (deps) => new AppScheduler({ logger, ...deps }),
      startServer: () => Promise.resolve(null as never),
    })).rejects.toThrow('n8n');

    expect(lifecycle.getComponentStatus('n8n')).toBe('error');
  });

  it('should handle double shutdown gracefully', async () => {
    const dbPath = join(tmpDir, 'test3.db');
    const config = makeConfig(0, dbPath);

    await lifecycle.init({
      config,
      logger,
      initDatabase: () => initDatabase(dbPath, logger),
      createClients: () => {
        const n8n = new N8nClient(mockN8n.url, 'key', { logger, maxAttempts: 1, baseDelayMs: 0 });
        const github = new GitHubClient('tok', 'test-owner', 'test-repo', 'main', {
          logger, maxAttempts: 1, baseDelayMs: 0,
        });
        patchGitHubUrl(github, mockGitHub.url);
        return { n8n, github };
      },
      verifyn8n: async () => { /* skip */ },
      verifyGitHub: async () => { /* skip */ },
      createSyncLayer: (_db, n8n, github) => {
        const sm = new SyncStateManager(dbPath, logger);
        return { stateManager: sm, syncEngine: new SyncEngine(logger, n8n, github, sm, 'workflows') };
      },
      createQueueLayer: async (cfg, log, n8n) => {
        const qm = new QueueManager(cfg, log);
        await qm.initialize();
        const qw = new QueueWorker(log, n8n, qm.getBackendOrThrow(), { pollIntervalMs: 60_000 });
        qw.start();
        return { queueManager: qm, queueWorker: qw };
      },
      createScheduler: (deps) => new AppScheduler({ logger, ...deps }, { syncEnabled: false }),
      startServer: () => {
        return new Promise((resolve) => {
          const s = http.createServer();
          s.listen(0, () => resolve(s));
        });
      },
    });

    // Both shutdowns should succeed
    await lifecycle.shutdown();
    await lifecycle.shutdown(); // Should not throw
  });
});
