import { Router } from 'express';

const router = Router();

router.get('/queue/jobs', (_req, res) => {
  // TODO: list jobs from QueueManager
  res.json({ jobs: [], status: 'not_implemented' });
});

router.post('/queue/jobs', (_req, res) => {
  // TODO: add job via QueueManager
  res.status(201).json({ job: null, status: 'not_implemented' });
});

router.get('/queue/jobs/:id', (req, res) => {
  // TODO: get job by id from QueueManager
  res.json({ job: null, id: req.params.id, status: 'not_implemented' });
});

export default router;
