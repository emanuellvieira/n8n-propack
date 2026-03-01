/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import pino from 'pino';
import { AppLifecycle } from '../../src/core/lifecycle.js';
import type { Config } from '../../src/config/schema.js';
import type { N8nClient } from '../../src/n8n/client.js';
import type { GitHubClient } from '../../src/github/client.js';
import type { SyncEngine } from '../../src/sync/engine.js';
import type { SyncStateManager } from '../../src/sync/state.js';
import type { QueueManager } from '../../src/queue/manager.js';
import type { QueueWorker } from '../../src/queue/worker.js';
import type { AppScheduler } from '../../src/core/scheduler.js';
import type Database from 'better-sqlite3';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });

function makeConfig(): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port: 0 },
    queue: { backend: 'sqlite', sqlitePath: './data/queue.sqlite' },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
  };
}

function mockDb(): Database.Database {
  return {
    close: vi.fn(),
    pragma: vi.fn(),
  } as unknown as Database.Database;
}

function mockN8n(): N8nClient {
  return {
    healthCheck: vi.fn().mockResolvedValue(true),
  } as unknown as N8nClient;
}

function mockGitHub(): GitHubClient {
  return {
    healthCheck: vi.fn().mockResolvedValue(true),
    ensureRepoExists: vi.fn().mockResolvedValue(true),
  } as unknown as GitHubClient;
}

function mockSyncLayer() {
  return {
    stateManager: {
      getAllStates: vi.fn().mockReturnValue([]),
      close: vi.fn(),
    } as unknown as SyncStateManager,
    syncEngine: {
      syncAll: vi.fn(),
    } as unknown as SyncEngine,
  };
}

function mockQueueLayer() {
  return {
    queueManager: {
      initialize: vi.fn(),
      shutdown: vi.fn(),
      getBackendOrThrow: vi.fn(),
      clearCompleted: vi.fn(),
    } as unknown as QueueManager,
    queueWorker: {
      start: vi.fn(),
      stop: vi.fn(),
      isRunning: vi.fn().mockReturnValue(true),
      getActiveJobCount: vi.fn().mockReturnValue(0),
    } as unknown as QueueWorker,
  };
}

function mockScheduler(): AppScheduler {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    getSchedules: vi.fn().mockReturnValue([]),
  } as unknown as AppScheduler;
}

/** Creates a minimal HTTP server for testing. */
function createMockServer(): http.Server {
  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  return server;
}

function startServer(server: http.Server): Promise<http.Server> {
  return new Promise((resolve) => {
    server.listen(0, () => resolve(server));
  });
}

// ---------------------------------------------------------------------------
// Build init options from mocks
// ---------------------------------------------------------------------------

interface MockSet {
  db: Database.Database;
  n8n: N8nClient;
  github: GitHubClient;
  syncLayer: ReturnType<typeof mockSyncLayer>;
  queueLayer: ReturnType<typeof mockQueueLayer>;
  scheduler: AppScheduler;
  server: http.Server;
}

function buildInitOpts(mocks: MockSet) {
  return {
    config: makeConfig(),
    logger,
    initDatabase: () => mocks.db,
    createClients: () => ({ n8n: mocks.n8n, github: mocks.github }),
    verifyn8n: vi.fn(),
    verifyGitHub: vi.fn(),
    createSyncLayer: vi.fn().mockReturnValue(mocks.syncLayer),
    createQueueLayer: vi.fn().mockResolvedValue(mocks.queueLayer),
    createScheduler: vi.fn().mockReturnValue(mocks.scheduler),
    startServer: () => startServer(mocks.server),
  };
}

function createMocks(): MockSet {
  return {
    db: mockDb(),
    n8n: mockN8n(),
    github: mockGitHub(),
    syncLayer: mockSyncLayer(),
    queueLayer: mockQueueLayer(),
    scheduler: mockScheduler(),
    server: createMockServer(),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

let lifecycle: AppLifecycle;
let mocks: MockSet;

beforeEach(() => {
  lifecycle = new AppLifecycle(logger);
  mocks = createMocks();
});

afterEach(async () => {
  // Clean up server if it's still listening
  if (mocks.server.listening) {
    await new Promise<void>((resolve) => mocks.server.close(() => resolve()));
  }
});

// ---------------------------------------------------------------------------
// Init sequence
// ---------------------------------------------------------------------------

describe('init', () => {
  it('initializes all components in order', async () => {
    const opts = buildInitOpts(mocks);
    const callOrder: string[] = [];

    opts.initDatabase = () => {
      callOrder.push('database');
      return mocks.db;
    };
    opts.createClients = () => {
      callOrder.push('clients');
      return { n8n: mocks.n8n, github: mocks.github };
    };
    opts.verifyn8n = vi.fn().mockImplementation(async () => {
      callOrder.push('verifyn8n');
    });
    opts.verifyGitHub = vi.fn().mockImplementation(async () => {
      callOrder.push('verifyGitHub');
    });
    opts.createSyncLayer = vi.fn().mockImplementation(() => {
      callOrder.push('syncLayer');
      return mocks.syncLayer;
    });
    opts.createQueueLayer = vi.fn().mockImplementation(async () => {
      callOrder.push('queueLayer');
      return mocks.queueLayer;
    });
    opts.createScheduler = vi.fn().mockImplementation(() => {
      callOrder.push('scheduler');
      return mocks.scheduler;
    });
    const origStartServer = opts.startServer;
    opts.startServer = async () => {
      callOrder.push('server');
      return origStartServer();
    };

    await lifecycle.init(opts);

    expect(callOrder).toEqual([
      'database',
      'clients',
      'verifyn8n',
      'verifyGitHub',
      'syncLayer',
      'queueLayer',
      'scheduler',
      'server',
    ]);
  });

  it('returns AppComponents on success', async () => {
    const opts = buildInitOpts(mocks);
    const result = await lifecycle.init(opts);

    expect(result.db).toBe(mocks.db);
    expect(result.n8n).toBe(mocks.n8n);
    expect(result.github).toBe(mocks.github);
    expect(result.syncEngine).toBe(mocks.syncLayer.syncEngine);
    expect(result.queueManager).toBe(mocks.queueLayer.queueManager);
    expect(result.scheduler).toBe(mocks.scheduler);
    expect(result.server).toBeTruthy();
  });

  it('starts the scheduler', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    expect(mocks.scheduler.start).toHaveBeenCalledTimes(1);
  });

  it('reports all components as running after init', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    expect(lifecycle.isHealthy()).toBe(true);
    expect(lifecycle.getComponentStatus('database')).toBe('running');
    expect(lifecycle.getComponentStatus('n8n')).toBe('running');
    expect(lifecycle.getComponentStatus('github')).toBe('running');
    expect(lifecycle.getComponentStatus('apiServer')).toBe('running');
  });
});

// ---------------------------------------------------------------------------
// Init failure handling
// ---------------------------------------------------------------------------

describe('init failures', () => {
  it('throws on database failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.initDatabase = () => {
      throw new Error('DB open failed');
    };

    await expect(lifecycle.init(opts)).rejects.toThrow('database initialization failed');
    expect(lifecycle.getComponentStatus('database')).toBe('error');
  });

  it('throws on n8n verification failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.verifyn8n = vi.fn().mockRejectedValue(new Error('n8n unreachable'));

    await expect(lifecycle.init(opts)).rejects.toThrow('n8n initialization failed');
    expect(lifecycle.getComponentStatus('n8n')).toBe('error');
  });

  it('throws on GitHub verification failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.verifyGitHub = vi.fn().mockRejectedValue(new Error('GitHub unreachable'));

    await expect(lifecycle.init(opts)).rejects.toThrow('github initialization failed');
    expect(lifecycle.getComponentStatus('github')).toBe('error');
  });

  it('throws on queue initialization failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.createQueueLayer = vi.fn().mockRejectedValue(new Error('Queue failed'));

    await expect(lifecycle.init(opts)).rejects.toThrow('queueManager initialization failed');
    expect(lifecycle.getComponentStatus('queueManager')).toBe('error');
  });

  it('throws on scheduler failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.createScheduler = vi.fn().mockImplementation(() => {
      throw new Error('Scheduler failed');
    });

    await expect(lifecycle.init(opts)).rejects.toThrow('scheduler initialization failed');
    expect(lifecycle.getComponentStatus('scheduler')).toBe('error');
  });

  it('throws on server start failure', async () => {
    const opts = buildInitOpts(mocks);
    opts.startServer = vi.fn().mockRejectedValue(new Error('Port in use'));

    await expect(lifecycle.init(opts)).rejects.toThrow('apiServer initialization failed');
    expect(lifecycle.getComponentStatus('apiServer')).toBe('error');
  });
});

// ---------------------------------------------------------------------------
// Shutdown
// ---------------------------------------------------------------------------

describe('shutdown', () => {
  it('shuts down all components in reverse order', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    const callOrder: string[] = [];

    // Track shutdown calls
    mocks.server.close = vi.fn().mockImplementation((cb?: () => void) => {
      callOrder.push('server');
      if (cb) cb();
      return mocks.server;
    });
    (mocks.scheduler.stop as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callOrder.push('scheduler');
    });
    (mocks.queueLayer.queueWorker.stop as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callOrder.push('worker');
    });
    (mocks.queueLayer.queueManager.shutdown as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      callOrder.push('queueManager');
    });
    (mocks.db.close as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callOrder.push('database');
    });

    await lifecycle.shutdown();

    expect(callOrder).toEqual([
      'server',
      'scheduler',
      'worker',
      'queueManager',
      'database',
    ]);
  });

  it('is safe to call shutdown twice', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    // Replace server.close to avoid double-close issues
    mocks.server.close = vi.fn().mockImplementation((cb?: () => void) => {
      if (cb) cb();
      return mocks.server;
    });

    await lifecycle.shutdown();
    await lifecycle.shutdown(); // Should not throw
  });

  it('reports all components as stopped after shutdown', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    mocks.server.close = vi.fn().mockImplementation((cb?: () => void) => {
      if (cb) cb();
      return mocks.server;
    });

    await lifecycle.shutdown();

    expect(lifecycle.getComponentStatus('apiServer')).toBe('stopped');
    expect(lifecycle.getComponentStatus('scheduler')).toBe('stopped');
    expect(lifecycle.getComponentStatus('queueWorker')).toBe('stopped');
    expect(lifecycle.getComponentStatus('queueManager')).toBe('stopped');
    expect(lifecycle.getComponentStatus('database')).toBe('stopped');
  });

  it('waits for active jobs to drain', async () => {
    const opts = buildInitOpts(mocks);
    await lifecycle.init(opts);

    let activeCount = 2;
    (mocks.queueLayer.queueWorker.getActiveJobCount as ReturnType<typeof vi.fn>)
      .mockImplementation(() => {
        // Simulate jobs draining over time
        if (activeCount > 0) activeCount--;
        return activeCount;
      });

    mocks.server.close = vi.fn().mockImplementation((cb?: () => void) => {
      if (cb) cb();
      return mocks.server;
    });

    await lifecycle.shutdown();

    expect(mocks.queueLayer.queueWorker.stop).toHaveBeenCalled();
    expect(lifecycle.getComponentStatus('queueWorker')).toBe('stopped');
  });
});

// ---------------------------------------------------------------------------
// Health tracking
// ---------------------------------------------------------------------------

describe('health', () => {
  it('returns empty health before init', () => {
    expect(lifecycle.getHealth()).toEqual([]);
    expect(lifecycle.isHealthy()).toBe(true);
  });

  it('returns stopped for unknown component', () => {
    expect(lifecycle.getComponentStatus('database')).toBe('stopped');
  });
});
