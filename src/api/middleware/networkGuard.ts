import type { Request, Response, NextFunction } from 'express';

// ---------------------------------------------------------------------------
// Private IP detection
// ---------------------------------------------------------------------------

/**
 * Check if an IP address belongs to a private/internal network.
 * Supports IPv4, IPv6 loopback, and IPv4-mapped IPv6 addresses.
 */
export function isPrivateIP(ip: string): boolean {
  if (!ip) return false;

  // Normalize IPv4-mapped IPv6 (::ffff:127.0.0.1 → 127.0.0.1)
  const normalized = ip.replace(/^::ffff:/, '');

  // IPv6 loopback
  if (normalized === '::1') return true;

  // IPv4 checks
  if (normalized.startsWith('127.')) return true;       // 127.0.0.0/8
  if (normalized.startsWith('10.')) return true;        // 10.0.0.0/8
  if (normalized.startsWith('192.168.')) return true;   // 192.168.0.0/16

  // 172.16.0.0/12 (172.16.x.x through 172.31.x.x)
  const match172 = normalized.match(/^172\.(\d+)\./);
  if (match172) {
    const second = parseInt(match172[1], 10);
    if (second >= 16 && second <= 31) return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// Middleware factory
// ---------------------------------------------------------------------------

/**
 * Create middleware that restricts access to private/internal networks.
 * When `allowExternal` is true, all requests are allowed (bypass).
 */
export function createNetworkGuard(allowExternal: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (allowExternal) {
      next();
      return;
    }

    const ip = req.ip ?? req.socket.remoteAddress ?? '';
    if (isPrivateIP(ip)) {
      next();
      return;
    }

    res.status(403).json({
      error: 'Forbidden',
      message: 'Variable reads restricted to internal network. Set VARS_ALLOW_EXTERNAL=true to allow external access.',
      statusCode: 403,
    });
  };
}
