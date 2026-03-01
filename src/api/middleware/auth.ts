import type { Request, Response, NextFunction } from 'express';
import { validateApiKey } from '../../core/security.js';

const HEADER_NAME = 'x-propack-api-key';

/**
 * Create an authentication middleware that validates
 * the X-PROPACK-API-KEY header against the configured key.
 *
 * Requests to paths in `skipPaths` are not authenticated.
 */
export function createAuthMiddleware(
  apiKey: string | undefined,
  skipPaths: string[] = ['/health'],
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // No key configured → auth disabled
    if (!apiKey) {
      next();
      return;
    }

    // Skip auth for certain paths
    if (skipPaths.includes(req.path)) {
      next();
      return;
    }

    const provided = req.headers[HEADER_NAME] as string | undefined;

    if (!provided) {
      res.status(401).json({
        error: 'Unauthorized',
        message: `Missing ${HEADER_NAME} header`,
        statusCode: 401,
      });
      return;
    }

    if (!validateApiKey(provided, apiKey)) {
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid API key',
        statusCode: 401,
      });
      return;
    }

    next();
  };
}
