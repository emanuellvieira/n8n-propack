import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import pino from 'pino';
import { createErrorHandler } from '../../src/api/middleware/errorHandler.js';
import { PropackError } from '../../src/core/errors.js';

const logger = pino({ level: 'silent' });

function makeMockRes() {
  const res = {
    _status: 200,
    _body: undefined as unknown,
    status(code: number) {
      res._status = code;
      return res;
    },
    json(body: unknown) {
      res._body = body;
      return res;
    },
  };
  return res as unknown as Response & { _status: number; _body: unknown };
}

describe('createErrorHandler', () => {
  const handler = createErrorHandler(logger);
  const req = {} as Request;
  const next = vi.fn() as NextFunction;

  it('should handle PropackError with correct status', () => {
    const err = new PropackError('Test error', 'TEST_ERROR', 422);
    const res = makeMockRes();

    handler(err, req, res, next);

    expect(res._status).toBe(422);
    const body = res._body as Record<string, unknown>;
    expect(body.error).toBe('PropackError');
    expect(body.message).toBe('Test error');
    expect(body.statusCode).toBe(422);
  });

  it('should handle SyntaxError with body (JSON parse error)', () => {
    const err = new SyntaxError('Unexpected token');
    // Express attaches 'body' to JSON parse errors
    (err as SyntaxError & { body: string }).body = 'invalid json';
    const res = makeMockRes();

    handler(err, req, res, next);

    expect(res._status).toBe(400);
    const body = res._body as Record<string, unknown>;
    expect(body.error).toBe('BadRequest');
    expect(body.message).toBe('Invalid JSON in request body');
  });

  it('should handle generic Error as 500', () => {
    const err = new Error('Something broke');
    const res = makeMockRes();

    handler(err, req, res, next);

    expect(res._status).toBe(500);
    const body = res._body as Record<string, unknown>;
    expect(body.error).toBe('InternalServerError');
    expect(body.message).toBe('Something broke');
  });

  it('should handle non-Error thrown values', () => {
    const res = makeMockRes();

    handler('string error', req, res, next);

    expect(res._status).toBe(500);
    const body = res._body as Record<string, unknown>;
    expect(body.error).toBe('InternalServerError');
    expect(body.message).toBe('Internal server error');
  });
});
