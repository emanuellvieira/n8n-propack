import type { Request, Response, NextFunction } from 'express';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RateLimitOptions {
  /** Time window in milliseconds. Default: 60_000 (1 minute) */
  windowMs?: number;
  /** Max requests per window per IP. Default: 100 */
  max?: number;
  /** Paths that skip rate limiting */
  skipPaths?: string[];
}

interface TokenBucket {
  tokens: number;
  lastRefill: number;
}

// ---------------------------------------------------------------------------
// Middleware factory
// ---------------------------------------------------------------------------

export function createRateLimitMiddleware(options: RateLimitOptions = {}) {
  const windowMs = options.windowMs ?? 60_000;
  const max = options.max ?? 100;
  const skipPaths = new Set(options.skipPaths ?? ['/health']);

  const store = new Map<string, TokenBucket>();

  // Periodic cleanup to prevent memory leaks from stale IPs
  const CLEANUP_INTERVAL_MS = 5 * 60_000;
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, bucket] of store) {
      if (now - bucket.lastRefill > windowMs * 2) {
        store.delete(ip);
      }
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (skipPaths.has(req.path)) {
      next();
      return;
    }

    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const now = Date.now();

    let bucket = store.get(ip);
    if (!bucket) {
      bucket = { tokens: max, lastRefill: now };
      store.set(ip, bucket);
    }

    // Refill tokens based on elapsed time
    const elapsed = now - bucket.lastRefill;
    const refill = (elapsed / windowMs) * max;
    bucket.tokens = Math.min(max, bucket.tokens + refill);
    bucket.lastRefill = now;

    if (bucket.tokens < 1) {
      const retryAfter = Math.ceil(windowMs / 1_000);
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: 'TooManyRequests',
        message: 'Rate limit exceeded',
        statusCode: 429,
        retryAfter,
      });
      return;
    }

    bucket.tokens -= 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.floor(bucket.tokens)));
    next();
  };
}
