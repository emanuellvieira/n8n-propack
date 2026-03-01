import { Router } from 'express';
import type { N8nClient } from '../../n8n/client.js';
import type { GitHubClient } from '../../github/client.js';

export interface HealthDeps {
  n8n: N8nClient;
  github: GitHubClient;
  dbHealthy: () => boolean;
}

export function createHealthRouter(deps: HealthDeps) {
  const router = Router();

  router.get('/health', async (_req, res) => {
    const [n8nOk, githubOk] = await Promise.all([
      deps.n8n.healthCheck().catch(() => false),
      deps.github.healthCheck().catch(() => false),
    ]);
    const dbOk = deps.dbHealthy();

    const checks = { n8n: n8nOk, github: githubOk, database: dbOk };
    const allOk = n8nOk && githubOk && dbOk;
    const anyOk = n8nOk || githubOk || dbOk;

    let status: 'ok' | 'degraded' | 'error';
    if (allOk) status = 'ok';
    else if (anyOk) status = 'degraded';
    else status = 'error';

    const statusCode = allOk ? 200 : 503;

    res.status(statusCode).json({
      status,
      checks,
      uptime: process.uptime(),
      version: process.env.npm_package_version ?? '0.1.0',
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
