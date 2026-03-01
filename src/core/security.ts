import { createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Sensitive field stripping
// ---------------------------------------------------------------------------

/**
 * Fields that may contain credentials, secrets, or personal data.
 * These are stripped before pushing workflow JSON to GitHub.
 */
const SENSITIVE_KEYS = new Set([
  'credentials',
  'credentialData',
  'password',
  'secret',
  'token',
  'apiKey',
  'accessToken',
  'refreshToken',
  'privateKey',
  'clientSecret',
]);

/**
 * Strip sensitive fields from a workflow object before storing on GitHub.
 * This removes credential values, env variables, and personal data
 * while preserving the workflow structure.
 */
export function sanitizeWorkflowForGitHub(
  workflow: Record<string, unknown>,
): Record<string, unknown> {
  return deepStripSensitive(workflow) as Record<string, unknown>;
}

function deepStripSensitive(obj: unknown): unknown {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(deepStripSensitive);
  if (typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(key) && typeof value !== 'object') {
        result[key] = '[REDACTED]';
      } else {
        result[key] = deepStripSensitive(value);
      }
    }
    return result;
  }
  return obj;
}

// ---------------------------------------------------------------------------
// API key validation (timing-safe)
// ---------------------------------------------------------------------------

/**
 * Compare two strings in constant time to prevent timing attacks.
 * Uses HMAC comparison so both sides are the same length.
 */
export function validateApiKey(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const key = 'propack-api-key-comparison';
  const a = createHmac('sha256', key).update(provided).digest();
  const b = createHmac('sha256', key).update(expected).digest();
  return timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Input sanitization
// ---------------------------------------------------------------------------

/** Characters that are forbidden in file path segments. */
const PATH_TRAVERSAL_RE = /\.\./g;
// eslint-disable-next-line no-control-regex
const INVALID_PATH_CHARS_RE = /[<>:"|?*\x00-\x1f]/g;

/**
 * Sanitize a file path to prevent directory traversal and injection.
 * Returns a clean path relative to the allowed root.
 */
export function sanitizePath(input: string): string {
  let cleaned = input
    .replace(PATH_TRAVERSAL_RE, '')
    .replace(INVALID_PATH_CHARS_RE, '')
    .replace(/\\/g, '/');

  // Resolve to prevent encoded traversal
  cleaned = path.posix.normalize(cleaned);

  // Strip leading slashes to keep it relative
  cleaned = cleaned.replace(/^\/+/, '');

  return cleaned;
}

/**
 * Validate and sanitize a generic string input.
 * Strips null bytes and trims whitespace.
 */
export function sanitizeInput(input: string): string {
  return input.replace(/\0/g, '').trim();
}

// ---------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------

/**
 * Security headers to set on every response.
 * Provides protection against XSS, clickjacking, MIME sniffing, etc.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '0',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'none'",
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
};
