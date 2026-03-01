import { Router } from 'express';
import type { N8nClient } from '../../n8n/client.js';
import type { SyncEngine } from '../../sync/engine.js';

export interface WorkflowDeps {
  n8n: N8nClient;
  syncEngine: SyncEngine;
}

export function createWorkflowRouter(deps: WorkflowDeps) {
  const router = Router();

  // GET /api/workflows — proxied list from n8n
  router.get('/api/workflows', async (_req, res, next) => {
    try {
      const workflows = await deps.n8n.getWorkflows();
      res.json({ count: workflows.length, workflows });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/workflows/:id/history — git commit history
  router.get('/api/workflows/:id/history', async (req, res, next) => {
    try {
      const history = await deps.syncEngine.getHistory(req.params.id);
      res.json({ workflowId: req.params.id, count: history.length, commits: history });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
