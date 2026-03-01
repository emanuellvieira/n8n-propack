import type { Server } from 'node:http';
import type Database from 'better-sqlite3';
import type { Logger } from './logger.js';
import type { Config } from '../config/index.js';
import type { N8nClient } from '../n8n/client.js';
import type { GitHubClient } from '../github/client.js';
import type { SyncEngine } from '../sync/engine.js';
import type { SyncStateManager } from '../sync/state.js';
import type { QueueManager } from '../queue/manager.js';
import type { QueueWorker } from '../queue/worker.js';
import type { AppScheduler } from './scheduler.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ComponentName =
  | 'database'
  | 'n8n'
  | 'github'
  | 'syncEngine'
  | 'queueManager'
  | 'queueWorker'
  | 'scheduler'
  | 'apiServer';

export type ComponentStatus = 'stopped' | 'starting' | 'running' | 'degraded' | 'error';

export interface ComponentHealth {
  name: ComponentName;
  status: ComponentStatus;
  message?: string;
}

export interface AppComponents {
  config: Config;
  logger: Logger;
  db: Database.Database;
  n8n: N8nClient;
  github: GitHubClient;
  stateManager: SyncStateManager;
  syncEngine: SyncEngine;
  queueManager: QueueManager;
  queueWorker: QueueWorker;
  scheduler: AppScheduler;
  server: Server;
}

// ---------------------------------------------------------------------------
// Lifecycle Manager
// ---------------------------------------------------------------------------

const SHUTDOWN_TIMEOUT_MS = 30_000;

export class AppLifecycle {
  private readonly logger: Logger;
  private components: Partial<AppComponents> = {};
  private readonly health = new Map<ComponentName, ComponentStatus>();
  private shuttingDown = false;

  constructor(logger: Logger) {
    this.logger = logger.child({ component: 'lifecycle' });
  }

  // -----------------------------------------------------------------------
  // Init
  // -----------------------------------------------------------------------

  /**
   * Initialize the application in order. Each step depends on the previous.
   * If any step fails, throws with a clear message.
   */
  async init(opts: {
    config: Config;
    logger: Logger;
    initDatabase: () => Database.Database;
    createClients: () => { n8n: N8nClient; github: GitHubClient };
    verifyn8n: (n8n: N8nClient) => Promise<void>;
    verifyGitHub: (github: GitHubClient) => Promise<void>;
    createSyncLayer: (db: Database.Database, n8n: N8nClient, github: GitHubClient) => {
      stateManager: SyncStateManager;
      syncEngine: SyncEngine;
    };
    createQueueLayer: (config: Config, logger: Logger, n8n: N8nClient) => Promise<{
      queueManager: QueueManager;
      queueWorker: QueueWorker;
    }>;
    createScheduler: (deps: {
      syncEngine: SyncEngine;
      queueManager: QueueManager;
      n8n: N8nClient;
      github: GitHubClient;
      dbHealthy: () => boolean;
    }) => AppScheduler;
    startServer: () => Promise<Server>;
  }): Promise<AppComponents> {
    const { config, logger } = opts;
    this.components.config = config;
    this.components.logger = logger;

    // 1. Database
    this.setStatus('database', 'starting');
    try {
      this.components.db = opts.initDatabase();
      this.setStatus('database', 'running');
    } catch (err) {
      this.setStatus('database', 'error', 'Failed to initialize database');
      throw this.initError('database', err);
    }

    // 2. Create clients + verify connectivity
    this.setStatus('n8n', 'starting');
    this.setStatus('github', 'starting');
    let n8n: N8nClient;
    let github: GitHubClient;
    try {
      ({ n8n, github } = opts.createClients());
      this.components.n8n = n8n;
      this.components.github = github;
    } catch (err) {
      this.setStatus('n8n', 'error');
      this.setStatus('github', 'error');
      throw this.initError('n8n/github client creation', err);
    }

    try {
      await opts.verifyn8n(n8n);
      this.setStatus('n8n', 'running');
    } catch (err) {
      this.setStatus('n8n', 'error', 'n8n connectivity check failed');
      throw this.initError('n8n', err);
    }

    try {
      await opts.verifyGitHub(github);
      this.setStatus('github', 'running');
    } catch (err) {
      this.setStatus('github', 'error', 'GitHub connectivity check failed');
      throw this.initError('github', err);
    }

    // 3. Sync engine
    this.setStatus('syncEngine', 'starting');
    try {
      const { stateManager, syncEngine } = opts.createSyncLayer(this.components.db, n8n, github);
      this.components.stateManager = stateManager;
      this.components.syncEngine = syncEngine;
      this.setStatus('syncEngine', 'running');
    } catch (err) {
      this.setStatus('syncEngine', 'error');
      throw this.initError('syncEngine', err);
    }

    // 4. Queue manager + worker
    this.setStatus('queueManager', 'starting');
    this.setStatus('queueWorker', 'starting');
    try {
      const { queueManager, queueWorker } = await opts.createQueueLayer(config, logger, n8n);
      this.components.queueManager = queueManager;
      this.components.queueWorker = queueWorker;
      this.setStatus('queueManager', 'running');
      this.setStatus('queueWorker', 'running');
    } catch (err) {
      this.setStatus('queueManager', 'error');
      this.setStatus('queueWorker', 'error');
      throw this.initError('queueManager', err);
    }

    // 5. Scheduler
    this.setStatus('scheduler', 'starting');
    const syncEng = this.components.syncEngine;
    const queueMgr = this.components.queueManager;
    const stateMgr = this.components.stateManager;
    try {
      if (!syncEng || !queueMgr) {
        throw new Error('Sync engine or queue manager not initialized');
      }

      const dbHealthy = () => {
        try {
          stateMgr?.getAllStates();
          return true;
        } catch {
          return false;
        }
      };

      const scheduler = opts.createScheduler({
        syncEngine: syncEng,
        queueManager: queueMgr,
        n8n,
        github,
        dbHealthy,
      });
      scheduler.start();
      this.components.scheduler = scheduler;
      this.setStatus('scheduler', 'running');
    } catch (err) {
      this.setStatus('scheduler', 'error');
      throw this.initError('scheduler', err);
    }

    // 6. API server
    this.setStatus('apiServer', 'starting');
    try {
      this.components.server = await opts.startServer();
      this.setStatus('apiServer', 'running');
    } catch (err) {
      this.setStatus('apiServer', 'error');
      throw this.initError('apiServer', err);
    }

    return this.components as AppComponents;
  }

  // -----------------------------------------------------------------------
  // Shutdown
  // -----------------------------------------------------------------------

  /** Graceful shutdown in reverse order. */
  async shutdown(): Promise<void> {
    if (this.shuttingDown) {
      this.logger.warn('Shutdown already in progress');
      return;
    }
    this.shuttingDown = true;
    this.logger.info('Shutdown sequence started');

    // 1. Stop accepting new API requests
    if (this.components.server) {
      this.logger.info('Closing API server');
      await this.closeServer(this.components.server);
      this.setStatus('apiServer', 'stopped');
    }

    // 2. Stop scheduler
    if (this.components.scheduler) {
      this.logger.info('Stopping scheduler');
      this.components.scheduler.stop();
      this.setStatus('scheduler', 'stopped');
    }

    // 3. Stop queue worker and wait for running jobs (timeout: 30s)
    if (this.components.queueWorker) {
      this.logger.info('Stopping queue worker');
      this.components.queueWorker.stop();
      await this.waitForWorkerDrain(this.components.queueWorker);
      this.setStatus('queueWorker', 'stopped');
    }

    // 4. Shutdown queue manager
    if (this.components.queueManager) {
      this.logger.info('Shutting down queue manager');
      await this.components.queueManager.shutdown();
      this.setStatus('queueManager', 'stopped');
    }

    // 5. Close database
    if (this.components.db) {
      this.logger.info('Closing database');
      try {
        this.components.db.close();
      } catch {
        // Already closed (e.g. by stateManager)
      }
      this.setStatus('database', 'stopped');
    }

    this.logger.info('Shutdown complete');
  }

  // -----------------------------------------------------------------------
  // Health
  // -----------------------------------------------------------------------

  getHealth(): ComponentHealth[] {
    const result: ComponentHealth[] = [];
    for (const [name, status] of this.health) {
      result.push({ name, status });
    }
    return result;
  }

  getComponentStatus(name: ComponentName): ComponentStatus {
    return this.health.get(name) ?? 'stopped';
  }

  isHealthy(): boolean {
    for (const status of this.health.values()) {
      if (status === 'error') return false;
    }
    return true;
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  private setStatus(name: ComponentName, status: ComponentStatus, message?: string): void {
    this.health.set(name, status);
    if (message) {
      this.logger.debug({ component: name, status, message }, 'Component status changed');
    }
  }

  private initError(component: string, err: unknown): Error {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error({ component, err }, `Failed to initialize ${component}`);
    return new Error(`${component} initialization failed: ${message}`);
  }

  private closeServer(server: Server): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      // Force close after timeout
      setTimeout(() => resolve(), 5_000);
    });
  }

  private waitForWorkerDrain(worker: QueueWorker): Promise<void> {
    return new Promise((resolve) => {
      const start = Date.now();

      const check = () => {
        if (worker.getActiveJobCount() === 0 || Date.now() - start > SHUTDOWN_TIMEOUT_MS) {
          if (worker.getActiveJobCount() > 0) {
            this.logger.warn(
              { activeJobs: worker.getActiveJobCount() },
              'Timed out waiting for queue worker to drain',
            );
          }
          resolve();
          return;
        }
        setTimeout(check, 500);
      };

      check();
    });
  }
}
