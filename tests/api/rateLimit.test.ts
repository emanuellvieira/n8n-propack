import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { createRateLimitMiddleware } from '../../src/api/middleware/rateLimit.js';

function makeMockReq(ip = '127.0.0.1', path = '/api/test'): Partial<Request> {
  return {
    ip,
    path,
    socket: { remoteAddress: ip } as Request['socket'],
  };
}

function makeMockRes(): Partial<Response> & { _headers: Record<string, string>; _status: number; _body: unknown } {
  const res: Partial<Response> & { _headers: Record<string, string>; _status: number; _body: unknown } = {
    _headers: {},
    _status: 200,
    _body: undefined,
    setHeader(name: string, value: string) {
      res._headers[name] = value;
      return res as Response;
    },
    status(code: number) {
      res._status = code;
      return res as Response;
    },
    json(body: unknown) {
      res._body = body;
      return res as Response;
    },
  };
  return res;
}

describe('createRateLimitMiddleware', () => {
  it('should allow requests under the limit', () => {
    const middleware = createRateLimitMiddleware({ max: 5, windowMs: 60_000 });
    const req = makeMockReq();
    const res = makeMockRes();
    const next = vi.fn();

    middleware(req as Request, res as Response, next as NextFunction);

    expect(next).toHaveBeenCalled();
    expect(res._headers['X-RateLimit-Limit']).toBe('5');
    expect(Number(res._headers['X-RateLimit-Remaining'])).toBeLessThanOrEqual(5);
  });

  it('should block requests over the limit', () => {
    const middleware = createRateLimitMiddleware({ max: 2, windowMs: 60_000 });
    const next = vi.fn();

    // Use up tokens
    for (let i = 0; i < 2; i++) {
      const req = makeMockReq();
      const res = makeMockRes();
      middleware(req as Request, res as Response, next as NextFunction);
    }

    // Third request should be blocked
    const req = makeMockReq();
    const res = makeMockRes();
    middleware(req as Request, res as Response, next as NextFunction);

    expect(res._status).toBe(429);
    expect((res._body as Record<string, unknown>).error).toBe('TooManyRequests');
    expect(res._headers['Retry-After']).toBeDefined();
    expect(res._headers['X-RateLimit-Remaining']).toBe('0');
  });

  it('should skip configured paths', () => {
    const middleware = createRateLimitMiddleware({
      max: 1,
      windowMs: 60_000,
      skipPaths: ['/health'],
    });
    const next = vi.fn();

    // First request to skip path
    const req = makeMockReq('127.0.0.1', '/health');
    const res = makeMockRes();
    middleware(req as Request, res as Response, next as NextFunction);

    expect(next).toHaveBeenCalled();
    // No rate limit headers on skipped paths
    expect(res._headers['X-RateLimit-Limit']).toBeUndefined();
  });

  it('should track different IPs separately', () => {
    const middleware = createRateLimitMiddleware({ max: 1, windowMs: 60_000 });
    const next = vi.fn();

    // IP 1
    const req1 = makeMockReq('1.1.1.1');
    const res1 = makeMockRes();
    middleware(req1 as Request, res1 as Response, next as NextFunction);
    expect(next).toHaveBeenCalledTimes(1);

    // IP 2 should still have tokens
    const req2 = makeMockReq('2.2.2.2');
    const res2 = makeMockRes();
    middleware(req2 as Request, res2 as Response, next as NextFunction);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('should use socket.remoteAddress as fallback when req.ip is undefined', () => {
    const middleware = createRateLimitMiddleware({ max: 2, windowMs: 60_000 });
    const next = vi.fn();

    const req = { path: '/api/test', socket: { remoteAddress: '10.0.0.1' } } as unknown as Request;
    const res = makeMockRes();
    middleware(req, res as Response, next as NextFunction);

    expect(next).toHaveBeenCalled();
  });

  it('should use defaults when no options provided', () => {
    const middleware = createRateLimitMiddleware();
    const req = makeMockReq();
    const res = makeMockRes();
    const next = vi.fn();

    middleware(req as Request, res as Response, next as NextFunction);

    expect(next).toHaveBeenCalled();
    expect(res._headers['X-RateLimit-Limit']).toBe('100');
  });
});
