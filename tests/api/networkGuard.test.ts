import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response, NextFunction } from 'express';
import { isPrivateIP, createNetworkGuard } from '../../src/api/middleware/networkGuard.js';

// ---------------------------------------------------------------------------
// isPrivateIP unit tests
// ---------------------------------------------------------------------------

describe('isPrivateIP', () => {
  it('returns true for 127.0.0.1', () => {
    expect(isPrivateIP('127.0.0.1')).toBe(true);
  });

  it('returns true for 127.x.x.x range', () => {
    expect(isPrivateIP('127.0.0.2')).toBe(true);
    expect(isPrivateIP('127.255.255.255')).toBe(true);
  });

  it('returns true for 10.x.x.x range', () => {
    expect(isPrivateIP('10.0.0.1')).toBe(true);
    expect(isPrivateIP('10.255.255.255')).toBe(true);
  });

  it('returns true for 192.168.x.x range', () => {
    expect(isPrivateIP('192.168.0.1')).toBe(true);
    expect(isPrivateIP('192.168.255.255')).toBe(true);
  });

  it('returns true for 172.16-31.x.x range', () => {
    expect(isPrivateIP('172.16.0.1')).toBe(true);
    expect(isPrivateIP('172.20.0.1')).toBe(true);
    expect(isPrivateIP('172.31.255.255')).toBe(true);
  });

  it('returns false for 172 outside private range', () => {
    expect(isPrivateIP('172.15.0.1')).toBe(false);
    expect(isPrivateIP('172.32.0.1')).toBe(false);
  });

  it('returns true for IPv6 loopback ::1', () => {
    expect(isPrivateIP('::1')).toBe(true);
  });

  it('returns true for IPv4-mapped IPv6', () => {
    expect(isPrivateIP('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIP('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateIP('::ffff:192.168.1.1')).toBe(true);
    expect(isPrivateIP('::ffff:172.16.0.1')).toBe(true);
  });

  it('returns false for public IPs', () => {
    expect(isPrivateIP('8.8.8.8')).toBe(false);
    expect(isPrivateIP('203.0.113.1')).toBe(false);
    expect(isPrivateIP('1.1.1.1')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isPrivateIP('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// createNetworkGuard middleware tests
// ---------------------------------------------------------------------------

describe('createNetworkGuard', () => {
  let mockReq: Partial<Request>;
  let mockRes: Partial<Response>;
  let next: NextFunction;
  let jsonFn: ReturnType<typeof vi.fn>;
  let statusFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    jsonFn = vi.fn();
    statusFn = vi.fn().mockReturnValue({ json: jsonFn });
    mockRes = { status: statusFn } as Partial<Response>;
    next = vi.fn();
  });

  it('allows request from private IP', () => {
    mockReq = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } } as Partial<Request>;
    const guard = createNetworkGuard(false);
    guard(mockReq as Request, mockRes as Response, next);
    expect(next).toHaveBeenCalled();
  });

  it('blocks request from public IP', () => {
    mockReq = { ip: '203.0.113.1', socket: { remoteAddress: '203.0.113.1' } } as Partial<Request>;
    const guard = createNetworkGuard(false);
    guard(mockReq as Request, mockRes as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(statusFn).toHaveBeenCalledWith(403);
  });

  it('allows all requests when allowExternal is true', () => {
    mockReq = { ip: '203.0.113.1', socket: { remoteAddress: '203.0.113.1' } } as Partial<Request>;
    const guard = createNetworkGuard(true);
    guard(mockReq as Request, mockRes as Response, next);
    expect(next).toHaveBeenCalled();
  });

  it('falls back to socket.remoteAddress when ip is undefined', () => {
    mockReq = { ip: undefined, socket: { remoteAddress: '10.0.0.5' } } as Partial<Request>;
    const guard = createNetworkGuard(false);
    guard(mockReq as Request, mockRes as Response, next);
    expect(next).toHaveBeenCalled();
  });

  it('blocks when both ip and remoteAddress are undefined', () => {
    mockReq = { ip: undefined, socket: { remoteAddress: undefined } } as Partial<Request>;
    const guard = createNetworkGuard(false);
    guard(mockReq as Request, mockRes as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(statusFn).toHaveBeenCalledWith(403);
  });
});
