import { Router } from 'express';

const router = Router();

router.post('/sync/trigger', (_req, res) => {
  // TODO: trigger a sync via SyncEngine
  res.json({ message: 'Sync triggered', status: 'not_implemented' });
});

router.get('/sync/status', (_req, res) => {
  // TODO: return last sync result
  res.json({ lastSync: null, status: 'not_implemented' });
});

export default router;
