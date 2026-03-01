import { Router } from 'express';
import { z } from 'zod';
import type { VariableRepository } from '../../store/repository.js';
import {
  variableKeySchema,
  putVariableSchema,
  bulkImportSchema,
  exportSchema,
} from '../../store/types.js';
import { createNetworkGuard } from '../middleware/networkGuard.js';

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface VarsDeps {
  varsRepository: VariableRepository;
  allowExternalReads: boolean;
}

// ---------------------------------------------------------------------------
// Router factory
// ---------------------------------------------------------------------------

export function createVarsRouter(deps: VarsDeps): Router {
  const router = Router();
  const networkGuard = createNetworkGuard(deps.allowExternalReads);

  // =======================================================================
  // READ endpoints — network-guarded, no API key required
  // =======================================================================

  // GET /api/vars — flat { KEY: value } object
  router.get('/api/vars', networkGuard, async (req, res, next) => {
    try {
      const category = req.query.category as string | undefined;
      const keysParam = req.query.keys as string | undefined;
      const keys = keysParam ? keysParam.split(',').map((k) => k.trim()).filter(Boolean) : undefined;

      const flat = await deps.varsRepository.toFlatObject({
        category: category || undefined,
        keys,
      });
      res.json(flat);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/vars/_meta — metadata array (values redacted)
  router.get('/api/vars/_meta', networkGuard, (_req, res, next) => {
    try {
      const summaries = deps.varsRepository.listSummaries();
      res.json(summaries);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/vars/:key — single value as plain text
  router.get('/api/vars/:key', networkGuard, async (req, res, next) => {
    try {
      const key = String(req.params.key);
      const v = await deps.varsRepository.get(key);
      if (!v) {
        res.status(404).json({
          error: 'NotFound',
          message: `Variable '${key}' not found`,
          statusCode: 404,
        });
        return;
      }
      res.type('text/plain').send(v.value);
    } catch (err) {
      next(err);
    }
  });

  // =======================================================================
  // WRITE endpoints — require X-PROPACK-API-KEY (handled by global auth)
  // =======================================================================

  // PUT /api/vars/:key — create or update
  router.put('/api/vars/:key', async (req, res, next) => {
    try {
      const key = variableKeySchema.parse(req.params.key);
      const body = putVariableSchema.parse(req.body);

      const v = await deps.varsRepository.set({
        key,
        value: body.value,
        sensitive: body.sensitive,
        description: body.description,
        category: body.category,
      });

      // Don't return the actual value for sensitive variables
      if (v.sensitive) {
        v.value = '[ENCRYPTED]';
      }

      res.json(v);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: err.errors[0]?.message ?? 'Invalid input',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  // DELETE /api/vars/:key
  router.delete('/api/vars/:key', (req, res, next) => {
    try {
      const key = String(req.params.key);
      const deleted = deps.varsRepository.delete(key);
      if (!deleted) {
        res.status(404).json({
          error: 'NotFound',
          message: `Variable '${key}' not found`,
          statusCode: 404,
        });
        return;
      }
      res.json({ deleted: true, key });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/vars/_bulk — bulk import
  router.post('/api/vars/_bulk', async (req, res, next) => {
    try {
      const body = bulkImportSchema.parse(req.body);
      const result = await deps.varsRepository.bulkSet(
        body.variables.map((v) => ({
          key: v.key,
          value: v.value,
          sensitive: v.sensitive,
          description: v.description,
          category: v.category,
        })),
        body.overwrite,
      );
      res.json(result);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: err.errors[0]?.message ?? 'Invalid input',
          statusCode: 400,
          details: err.errors,
        });
        return;
      }
      next(err);
    }
  });

  // POST /api/vars/_export — export all
  router.post('/api/vars/_export', async (req, res, next) => {
    try {
      const body = exportSchema.parse(req.body ?? {});
      const vars = await deps.varsRepository.exportAll(body.includeSensitive);
      res.json({ count: vars.length, variables: vars });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          error: 'ValidationError',
          message: err.errors[0]?.message ?? 'Invalid input',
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
