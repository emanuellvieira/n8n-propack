import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './config/index.js';
import { createLogger } from './core/logger.js';
import { AppLifecycle } from './core/lifecycle.js';
import { AppScheduler } from './core/scheduler.js';
import { initDatabase } from './db/index.js';
import { N8nClient } from './n8n/client.js';
import { GitHubClient } from './github/client.js';
import { SyncStateManager } from './sync/state.js';
import { SyncEngine } from './sync/engine.js';
import { QueueManager } from './queue/manager.js';
import { QueueWorker } from './queue/worker.js';
import { createServer } from './api/server.js';
import { VariableRepository } from './store/repository.js';
import type Database from 'better-sqlite3';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf-8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function redactKey(key: string): string {
  if (key.length <= 8) return '****';
  return key.slice(0, 4) + '****' + key.slice(-4);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function elapsed(start: number): string {
  return `${(performance.now() - start).toFixed(0)}ms`;
}

async function main() {
  const bootStart = performance.now();
  const config = loadConfig();
  const logger = createLogger(config.logging.level, config.logging.pretty);
  const version = getVersion();
  const lifecycle = new AppLifecycle(logger);

  // ----- Startup banner -----
  logger.info('='.repeat(60));
  logger.info(`  n8n-propack v${version}`);
  logger.info('='.repeat(60));
  logger.info(`  API:      http://localhost:${config.server.port}`);
  logger.info(`  n8n:      ${config.n8n.apiUrl} (key: ${redactKey(config.n8n.apiKey)})`);
  logger.info(`  GitHub:   ${config.github.repo} (branch: ${config.github.branch})`);
  logger.info(`  Queue:    ${config.queue.backend}`);
  logger.info(`  Sync:     ${config.sync.enabled ? `enabled (${config.sync.cron})` : 'disabled'}`);
  logger.info(`  Vars:     encryption ${config.store.encryptionKey ? 'enabled' : 'disabled'}`);
  logger.info('='.repeat(60));

  // ----- Database path -----
  const dbPath = resolve(config.queue.backend === 'sqlite'
    ? config.queue.sqlitePath
    : './data/propack.db');

  // ----- Shared references (populated during init) -----
  let db: Database.Database;
  let n8nClient: N8nClient;
  let githubClient: GitHubClient;
  let stateManager: SyncStateManager;
  let syncEngine: SyncEngine;
  let queueManager: QueueManager;

  // ----- Initialize via lifecycle -----
  await lifecycle.init({
    config,
    logger,

    initDatabase: () => {
      const t = performance.now();
      db = initDatabase(dbPath, logger);
      logger.info({ elapsed: elapsed(t) }, 'Database initialized');
      return db;
    },

    createClients: () => {
      const t = performance.now();
      n8nClient = new N8nClient(config.n8n.apiUrl, config.n8n.apiKey, { logger });
      const [ghOwner, ghRepo] = config.github.repo.split('/');
      githubClient = new GitHubClient(
        config.github.token, ghOwner, ghRepo, config.github.branch, { logger },
      );
      logger.info({ elapsed: elapsed(t) }, 'API clients created');
      return { n8n: n8nClient, github: githubClient };
    },

    verifyn8n: async (n8n) => {
      const t = performance.now();
      const ok = await n8n.healthCheck();
      if (!ok) {
        throw new Error(
          'Cannot reach n8n API.\n' +
          '  - Check that n8n is running and accessible\n' +
          `  - Verify N8N_API_URL (current: ${config.n8n.apiUrl})\n` +
          '  - Verify N8N_API_KEY is correct',
        );
      }
      logger.info({ elapsed: elapsed(t) }, 'n8n connectivity verified');
    },

    verifyGitHub: async (github) => {
      const t = performance.now();
      const ok = await github.healthCheck();
      if (!ok) {
        throw new Error(
          'Cannot reach GitHub API.\n' +
          `  - Verify GITHUB_TOKEN has access to ${config.github.repo}\n` +
          '  - Ensure the token has "repo" scope',
        );
      }

      await github.ensureRepoExists();
      logger.info({ repo: config.github.repo, elapsed: elapsed(t) }, 'GitHub repo verified');
    },

    createSyncLayer: (_db, n8n, github) => {
      stateManager = new SyncStateManager(dbPath, logger);
      syncEngine = new SyncEngine(
        logger, n8n, github, stateManager, config.github.workflowPath,
      );
      return { stateManager, syncEngine };
    },

    createQueueLayer: async (cfg, log, n8n) => {
      queueManager = new QueueManager(cfg, log);
      await queueManager.initialize();

      const queueWorker = new QueueWorker(log, n8n, queueManager.getBackendOrThrow());
      queueWorker.start();

      return { queueManager, queueWorker };
    },

    createScheduler: (deps) => {
      return new AppScheduler(
        { logger, ...deps },
        {
          syncCron: config.sync.cron,
          syncEnabled: config.sync.enabled,
        },
      );
    },

    startServer: () => {
      const varsRepository = new VariableRepository(db, logger, config.store.encryptionKey);
      logger.info(
        { total: varsRepository.count(), sensitive: varsRepository.countSensitive() },
        'Variables store loaded',
      );

      const { start } = createServer({
        config,
        logger,
        n8n: n8nClient,
        github: githubClient,
        syncEngine,
        queueManager,
        varsRepository,
        dbHealthy: () => {
          try {
            stateManager.getAllStates();
            return true;
          } catch {
            return false;
          }
        },
      });
      return start();
    },
  });

  logger.info({ elapsed: elapsed(bootStart) }, `n8n-propack v${version} ready`);

  // ----- Signal handlers -----
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Received signal, shutting down');
    await lifecycle.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    void lifecycle.shutdown().finally(() => process.exit(1));
  });

  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled rejection');
    void lifecycle.shutdown().finally(() => process.exit(1));
  });
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error('Fatal startup error:', err instanceof Error ? err.message : err);

  if (err instanceof Error && err.message.includes('Cannot reach n8n')) {
    // eslint-disable-next-line no-console
    console.error('\nTo fix: ensure n8n is running and check your N8N_API_URL / N8N_API_KEY env vars.');
  } else if (err instanceof Error && err.message.includes('Cannot reach GitHub')) {
    // eslint-disable-next-line no-console
    console.error('\nTo fix: check your GITHUB_TOKEN and GITHUB_REPO env vars.');
  } else if (err instanceof Error && err.message.includes('database')) {
    // eslint-disable-next-line no-console
    console.error('\nTo fix: ensure the data directory is writable.');
  }

  process.exit(1);
});
