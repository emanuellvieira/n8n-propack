import type { Server } from 'node:http';
import express from 'express';
import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';
import type { N8nClient } from '../n8n/client.js';
import type { GitHubClient } from '../github/client.js';
import type { SyncEngine } from '../sync/engine.js';
import type { QueueManager } from '../queue/manager.js';
import { SECURITY_HEADERS } from '../core/security.js';
import { metrics } from '../core/metrics.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createRateLimitMiddleware } from './middleware/rateLimit.js';
import { createHealthRouter } from './routes/health.js';
import { createSyncRouter } from './routes/sync.js';
import { createQueueRouter } from './routes/queue.js';
import { createWorkflowRouter } from './routes/workflows.js';
import { createVarsRouter } from './routes/vars.js';
import type { VariableRepository } from '../store/repository.js';

// ---------------------------------------------------------------------------
// Dependencies that the server needs
// ---------------------------------------------------------------------------

export interface ServerDeps {
  config: Config;
  logger: Logger;
  n8n: N8nClient;
  github: GitHubClient;
  syncEngine: SyncEngine;
  queueManager: QueueManager;
  dbHealthy: () => boolean;
  varsRepository?: VariableRepository;
}

// ---------------------------------------------------------------------------
// Server factory
// ---------------------------------------------------------------------------

export function createServer(deps: ServerDeps) {
  const { config, logger } = deps;
  const app = express();
  const log = logger.child({ component: 'api-server' });

  // --------------- Global middleware ---------------

  // Security headers
  app.use((_req, res, next) => {
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      res.setHeader(header, value);
    }
    next();
  });

  // CORS
  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-propack-api-key');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Body parser with size limit
  app.use(express.json({ limit: '2mb' }));

  // Request logging + metrics
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      log.info({
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        ms,
      }, 'request');
      const routePath = (req.route as { path?: string } | undefined)?.path ?? req.path;
      metrics.increment('api_requests_total', `${req.method} ${routePath}`);
    });
    next();
  });

  // Rate limiting
  app.use(createRateLimitMiddleware({
    windowMs: Number(process.env.RATE_LIMIT_WINDOW ?? 60_000),
    max: Number(process.env.RATE_LIMIT_MAX ?? 100),
    skipPaths: ['/health'],
  }));

  // Auth (skip /health, /api/metrics; skip GET /api/vars/* for network-guarded reads)
  app.use(createAuthMiddleware(config.server.apiKey, ['/health', '/api/metrics'], ['/api/vars']));

  // --------------- Routes ---------------

  app.use(createHealthRouter({
    n8n: deps.n8n,
    github: deps.github,
    dbHealthy: deps.dbHealthy,
  }));

  app.use(createSyncRouter({ syncEngine: deps.syncEngine }));
  app.use(createQueueRouter({ queueManager: deps.queueManager }));
  app.use(createWorkflowRouter({ n8n: deps.n8n, syncEngine: deps.syncEngine }));

  // Variables store routes
  if (deps.varsRepository) {
    app.use(createVarsRouter({
      varsRepository: deps.varsRepository,
      allowExternalReads: config.store.allowExternalReads,
    }));
  }

  // Metrics endpoint
  app.get('/api/metrics', (req, res) => {
    const accept = req.headers.accept ?? '';
    if (accept.includes('text/plain') || req.query.format === 'prometheus') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.send(metrics.toPrometheus());
    } else {
      res.json(metrics.getSnapshot());
    }
  });

  // Debug endpoint (only when PROPACK_DEBUG=1)
  if (process.env.PROPACK_DEBUG === '1') {
    app.get('/api/debug', (_req, res) => {
      res.json({
        env: {
          NODE_ENV: process.env.NODE_ENV,
          QUEUE_BACKEND: config.queue.backend,
          PROPACK_PORT: config.server.port,
        },
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        versions: process.versions,
      });
    });
  }

  // --------------- Error handling ---------------

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({
      error: 'NotFound',
      message: 'Route not found',
      statusCode: 404,
    });
  });

  // Error handler (must be last)
  app.use(createErrorHandler(logger));

  // --------------- Start ---------------

  function start(): Promise<Server> {
    return new Promise((resolve) => {
      const server = app.listen(config.server.port, () => {
        log.info({ port: config.server.port }, 'API server started');
        resolve(server);
      });
    });
  }

  return { app, start };
}
