import type { Request, Response, NextFunction } from 'express';
import type { Logger } from '../../core/logger.js';
import { PropackError } from '../../core/errors.js';

/**
 * Express error-handling middleware. Must be the last middleware registered.
 * Logs every error and returns a structured JSON response.
 */
export function createErrorHandler(logger: Logger) {
  const log = logger.child({ component: 'error-handler' });

  // Express error handlers require the 4-param signature even if `next` is unused.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof PropackError) {
      log.warn({ err, code: err.code, statusCode: err.statusCode }, err.message);
      res.status(err.statusCode).json({
        error: err.name,
        message: err.message,
        statusCode: err.statusCode,
      });
      return;
    }

    if (err instanceof SyntaxError && 'body' in err) {
      // JSON parse error from express.json()
      log.warn({ err }, 'Invalid JSON in request body');
      res.status(400).json({
        error: 'BadRequest',
        message: 'Invalid JSON in request body',
        statusCode: 400,
      });
      return;
    }

    const message = err instanceof Error ? err.message : 'Internal server error';
    log.error({ err }, 'Unhandled error');
    res.status(500).json({
      error: 'InternalServerError',
      message,
      statusCode: 500,
    });
  };
}
