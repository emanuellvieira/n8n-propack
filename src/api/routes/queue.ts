import { Router } from 'express';
import { z } from 'zod';
import type { QueueManager } from '../../queue/manager.js';
import type { JobStatus } from '../../queue/types.js';

export interface QueueDeps {
  queueManager: QueueManager;
}

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

const enqueueSchema = z.object({
  workflowId: z.string().min(1),
  payload: z.record(z.unknown()).optional(),
  priority: z.number().int().min(0).max(100).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
  tags: z.array(z.string()).optional(),
  scheduledFor: z.string().datetime().optional(),
});

const bulkEnqueueSchema = z.object({
  jobs: z.array(enqueueSchema).min(1).max(100),
});

const jobFilterSchema = z.object({
  status: z.enum(['pending', 'running', 'completed', 'failed', 'retrying']).optional(),
  workflowId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const clearCompletedSchema = z.object({
  olderThanDays: z.number().int().min(0).optional(),
});

// ---------------------------------------------------------------------------
// Router factory
// ---------------------------------------------------------------------------

export function createQueueRouter(deps: QueueDeps) {
  const router = Router();

  // POST /api/queue/enqueue
  router.post('/api/queue/enqueue', (req, res, next) => {
    try {
      const parsed = enqueueSchema.parse(req.body);
      const job = deps.queueManager.enqueue(parsed.workflowId, {
        payload: parsed.payload,
        priority: parsed.priority,
        maxAttempts: parsed.maxAttempts,
        tags: parsed.tags,
        scheduledFor: parsed.scheduledFor ? new Date(parsed.scheduledFor) : undefined,
      });
      res.status(201).json(job);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Invalid request body',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  // POST /api/queue/bulk-enqueue
  router.post('/api/queue/bulk-enqueue', (req, res, next) => {
    try {
      const parsed = bulkEnqueueSchema.parse(req.body);
      const jobs = deps.queueManager.bulkEnqueue(
        parsed.jobs.map((j) => ({
          workflowId: j.workflowId,
          options: {
            payload: j.payload,
            priority: j.priority,
            maxAttempts: j.maxAttempts,
            tags: j.tags,
            scheduledFor: j.scheduledFor ? new Date(j.scheduledFor) : undefined,
          },
        })),
      );
      res.status(201).json({ count: jobs.length, jobs });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Invalid request body',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  // GET /api/queue/jobs
  router.get('/api/queue/jobs', (req, res, next) => {
    try {
      const filter = jobFilterSchema.parse(req.query);
      const jobs = deps.queueManager.listJobs({
        status: filter.status as JobStatus | undefined,
        workflowId: filter.workflowId,
        limit: filter.limit,
        offset: filter.offset,
      });
      res.json({ count: jobs.length, jobs });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Invalid query parameters',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  // GET /api/queue/jobs/:id
  router.get('/api/queue/jobs/:id', (req, res) => {
    const job = deps.queueManager.getJob(req.params.id);
    if (!job) {
      res.status(404).json({
        error: 'NotFound',
        message: `Job ${req.params.id} not found`,
        statusCode: 404,
      });
      return;
    }
    res.json(job);
  });

  // POST /api/queue/jobs/:id/retry
  router.post('/api/queue/jobs/:id/retry', (req, res, next) => {
    try {
      const job = deps.queueManager.retry(req.params.id);
      res.json(job);
    } catch (err) {
      next(err);
    }
  });

  // POST /api/queue/retry-all
  router.post('/api/queue/retry-all', (_req, res, next) => {
    try {
      const count = deps.queueManager.retryAllFailed();
      res.json({ retriedCount: count });
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/queue/jobs/:id
  router.delete('/api/queue/jobs/:id', (req, res, next) => {
    try {
      deps.queueManager.cancel(req.params.id);
      res.json({ message: 'Job cancelled', jobId: req.params.id });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/queue/stats
  router.get('/api/queue/stats', (_req, res, next) => {
    try {
      const stats = deps.queueManager.getStats();
      res.json(stats);
    } catch (err) {
      next(err);
    }
  });

  // DELETE /api/queue/completed
  router.delete('/api/queue/completed', (req, res, next) => {
    try {
      const parsed = clearCompletedSchema.parse(req.body ?? {});
      const olderThan = parsed.olderThanDays
        ? new Date(Date.now() - parsed.olderThanDays * 86_400_000)
        : undefined;
      const count = deps.queueManager.clearCompleted(olderThan);
      res.json({ clearedCount: count });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: 'Invalid request body',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  return router;
}
