import { Router } from 'express';
import type { SyncEngine, SyncReport } from '../../sync/engine.js';

export interface SyncDeps {
  syncEngine: SyncEngine;
}

// Last sync report is kept in memory for the status endpoint
let lastSyncReport: SyncReport | null = null;
let syncInProgress = false;

export function createSyncRouter(deps: SyncDeps) {
  const router = Router();

  // POST /api/sync — trigger full sync
  router.post('/api/sync', async (_req, res, next) => {
    try {
      if (syncInProgress) {
        res.status(409).json({
          error: 'Conflict',
          message: 'Sync already in progress',
          statusCode: 409,
        });
        return;
      }

      syncInProgress = true;
      try {
        const report = await deps.syncEngine.syncAll();
        lastSyncReport = report;
        res.json(report);
      } finally {
        syncInProgress = false;
      }
    } catch (err) {
      next(err);
    }
  });

  // POST /api/sync/:id — sync single workflow
  router.post('/api/sync/:id', async (req, res, next) => {
    try {
      const result = await deps.syncEngine.syncOne(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/restore/:id — restore from GitHub HEAD
  router.post('/api/restore/:id', async (req, res, next) => {
    try {
      await deps.syncEngine.restoreFromGitHub(req.params.id);
      res.json({ message: 'Workflow restored', workflowId: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/restore/:id/:sha — restore from specific commit
  router.post('/api/restore/:id/:sha', async (req, res, next) => {
    try {
      await deps.syncEngine.restoreFromGitHub(req.params.id, req.params.sha);
      res.json({
        message: 'Workflow restored from commit',
        workflowId: req.params.id,
        commitSha: req.params.sha,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/sync/status — current sync status
  router.get('/api/sync/status', (_req, res) => {
    res.json({
      inProgress: syncInProgress,
      lastSync: lastSyncReport,
    });
  });

  return router;
}

/** Exported for testing: reset the in-memory state. */
export function resetSyncState(): void {
  lastSyncReport = null;
  syncInProgress = false;
}
