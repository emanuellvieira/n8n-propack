import express from 'express';
import type { Logger } from '../core/logger.js';
import type { Config } from '../config/index.js';
import { AuthError } from '../core/errors.js';
import healthRouter from './routes/health.js';
import syncRouter from './routes/sync.js';
import queueRouter from './routes/queue.js';

export function createServer(config: Config, logger: Logger) {
  const app = express();
  const log = logger.child({ component: 'api-server' });

  app.use(express.json());

  // API key auth middleware (skip for /health)
  if (config.server.apiKey) {
    app.use((req, res, next) => {
      if (req.path === '/health') return next();

      const key = req.headers['x-api-key'] ?? req.query.apiKey;
      if (key !== config.server.apiKey) {
        const err = new AuthError();
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      next();
    });
  }

  app.use(healthRouter);
  app.use(syncRouter);
  app.use(queueRouter);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  function start(): Promise<void> {
    return new Promise((resolve) => {
      app.listen(config.server.port, () => {
        log.info({ port: config.server.port }, 'API server started');
        resolve();
      });
    });
  }

  return { app, start };
}
