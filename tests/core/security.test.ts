import { describe, it, expect } from 'vitest';
import {
  sanitizeWorkflowForGitHub,
  validateApiKey,
  sanitizePath,
  sanitizeInput,
  SECURITY_HEADERS,
} from '../../src/core/security.js';

describe('security utilities', () => {
  // -------------------------------------------------------------------------
  // sanitizeWorkflowForGitHub
  // -------------------------------------------------------------------------

  describe('sanitizeWorkflowForGitHub', () => {
    it('should redact top-level sensitive fields', () => {
      const wf = {
        id: '1',
        name: 'Test',
        credentials: 'my-secret',
        password: 'p@ss',
      };

      const result = sanitizeWorkflowForGitHub(wf);
      expect(result.id).toBe('1');
      expect(result.name).toBe('Test');
      expect(result.credentials).toBe('[REDACTED]');
      expect(result.password).toBe('[REDACTED]');
    });

    it('should redact nested sensitive fields', () => {
      const wf = {
        nodes: [
          {
            type: 'http',
            parameters: {
              apiKey: 'secret-key',
              url: 'https://example.com',
            },
          },
        ],
      };

      const result = sanitizeWorkflowForGitHub(wf);
      const nodes = result.nodes as Array<Record<string, unknown>>;
      const params = nodes[0].parameters as Record<string, unknown>;
      expect(params.apiKey).toBe('[REDACTED]');
      expect(params.url).toBe('https://example.com');
    });

    it('should preserve object-typed sensitive keys (credential references)', () => {
      const wf = {
        credentials: { myService: { id: '123', name: 'My Cred' } },
      };

      const result = sanitizeWorkflowForGitHub(wf);
      // Object values should NOT be redacted — only primitive values
      expect(result.credentials).toEqual({ myService: { id: '123', name: 'My Cred' } });
    });

    it('should handle null and undefined values', () => {
      const wf = {
        name: 'Test',
        password: null,
        extra: undefined,
      };

      const result = sanitizeWorkflowForGitHub(wf);
      expect(result.name).toBe('Test');
      expect(result.password).toBeNull();
      expect(result.extra).toBeUndefined();
    });

    it('should handle arrays', () => {
      const wf = {
        nodes: [
          { type: 'a', secret: 'x' },
          { type: 'b', token: 'y' },
        ],
      };

      const result = sanitizeWorkflowForGitHub(wf);
      const nodes = result.nodes as Array<Record<string, unknown>>;
      expect(nodes[0].secret).toBe('[REDACTED]');
      expect(nodes[1].token).toBe('[REDACTED]');
      expect(nodes[0].type).toBe('a');
    });

    it('should redact all known sensitive keys', () => {
      const sensitiveKeys = [
        'credentials', 'credentialData', 'password', 'secret',
        'token', 'apiKey', 'accessToken', 'refreshToken',
        'privateKey', 'clientSecret',
      ];

      const wf: Record<string, unknown> = {};
      for (const key of sensitiveKeys) {
        wf[key] = 'sensitive-value';
      }

      const result = sanitizeWorkflowForGitHub(wf);
      for (const key of sensitiveKeys) {
        expect(result[key]).toBe('[REDACTED]');
      }
    });
  });

  // -------------------------------------------------------------------------
  // validateApiKey
  // -------------------------------------------------------------------------

  describe('validateApiKey', () => {
    it('should return true for matching keys', () => {
      expect(validateApiKey('my-key', 'my-key')).toBe(true);
    });

    it('should return false for non-matching keys', () => {
      expect(validateApiKey('my-key', 'wrong-key')).toBe(false);
    });

    it('should return false for empty provided key', () => {
      expect(validateApiKey('', 'expected')).toBe(false);
    });

    it('should return false for empty expected key', () => {
      expect(validateApiKey('provided', '')).toBe(false);
    });

    it('should return false for both empty', () => {
      expect(validateApiKey('', '')).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // sanitizePath
  // -------------------------------------------------------------------------

  describe('sanitizePath', () => {
    it('should pass through clean paths', () => {
      expect(sanitizePath('workflows/my-workflow.json')).toBe('workflows/my-workflow.json');
    });

    it('should strip directory traversal sequences', () => {
      expect(sanitizePath('../../etc/passwd')).not.toContain('..');
    });

    it('should strip invalid characters', () => {
      const result = sanitizePath('work<flow>s/test|file?.json');
      expect(result).not.toContain('<');
      expect(result).not.toContain('>');
      expect(result).not.toContain('|');
      expect(result).not.toContain('?');
    });

    it('should convert backslashes to forward slashes', () => {
      expect(sanitizePath('workflows\\test.json')).toBe('workflows/test.json');
    });

    it('should strip leading slashes', () => {
      expect(sanitizePath('/workflows/test.json')).toBe('workflows/test.json');
    });

    it('should strip null bytes', () => {
      const result = sanitizePath('work\x00flows/test.json');
      expect(result).not.toContain('\x00');
    });
  });

  // -------------------------------------------------------------------------
  // sanitizeInput
  // -------------------------------------------------------------------------

  describe('sanitizeInput', () => {
    it('should trim whitespace', () => {
      expect(sanitizeInput('  hello  ')).toBe('hello');
    });

    it('should strip null bytes', () => {
      expect(sanitizeInput('hel\x00lo')).toBe('hello');
    });

    it('should handle empty string', () => {
      expect(sanitizeInput('')).toBe('');
    });
  });

  // -------------------------------------------------------------------------
  // SECURITY_HEADERS
  // -------------------------------------------------------------------------

  describe('SECURITY_HEADERS', () => {
    it('should include X-Content-Type-Options', () => {
      expect(SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    });

    it('should include X-Frame-Options', () => {
      expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    });

    it('should include CSP', () => {
      expect(SECURITY_HEADERS['Content-Security-Policy']).toBe("default-src 'none'");
    });

    it('should include HSTS', () => {
      expect(SECURITY_HEADERS['Strict-Transport-Security']).toContain('max-age=');
    });

    it('should include Referrer-Policy', () => {
      expect(SECURITY_HEADERS['Referrer-Policy']).toBe('no-referrer');
    });

    it('should include Cache-Control', () => {
      expect(SECURITY_HEADERS['Cache-Control']).toBe('no-store');
    });
  });
});
