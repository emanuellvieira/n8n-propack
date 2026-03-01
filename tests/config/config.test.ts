import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig, resetConfig } from '../../src/config/index.js';

describe('config', () => {
  beforeEach(() => {
    resetConfig();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
  });

  it('should load config from environment variables', () => {
    vi.stubEnv('N8N_API_URL', 'http://localhost:5678/api/v1');
    vi.stubEnv('N8N_API_KEY', 'test-n8n-key');
    vi.stubEnv('GITHUB_TOKEN', 'ghp_test');
    vi.stubEnv('GITHUB_REPO', 'owner/repo');
    vi.stubEnv('PROPACK_PORT', '4000');
    vi.stubEnv('PROPACK_API_KEY', 'api-key');

    const config = loadConfig();

    expect(config.n8n.apiUrl).toBe('http://localhost:5678/api/v1');
    expect(config.n8n.apiKey).toBe('test-n8n-key');
    expect(config.github.token).toBe('ghp_test');
    expect(config.github.repo).toBe('owner/repo');
    expect(config.server.port).toBe(4000);
    expect(config.server.apiKey).toBe('api-key');
  });

  it('should use defaults for optional fields', () => {
    vi.stubEnv('N8N_API_KEY', 'test-key');
    vi.stubEnv('GITHUB_TOKEN', 'ghp_test');
    vi.stubEnv('GITHUB_REPO', 'owner/repo');

    const config = loadConfig();

    expect(config.n8n.apiUrl).toBe('http://localhost:5678/api/v1');
    expect(config.github.branch).toBe('main');
    expect(config.github.workflowPath).toBe('workflows');
    expect(config.queue.backend).toBe('sqlite');
    expect(config.sync.enabled).toBe(false);
    expect(config.logging.level).toBe('info');
  });

  it('should cache config on subsequent calls', () => {
    vi.stubEnv('N8N_API_KEY', 'key1');
    vi.stubEnv('GITHUB_TOKEN', 'tok');
    vi.stubEnv('GITHUB_REPO', 'o/r');

    const config1 = loadConfig();
    const config2 = loadConfig();

    expect(config1).toBe(config2); // same reference
  });

  it('should return fresh config after resetConfig', () => {
    vi.stubEnv('N8N_API_KEY', 'key1');
    vi.stubEnv('GITHUB_TOKEN', 'tok');
    vi.stubEnv('GITHUB_REPO', 'o/r');

    const config1 = loadConfig();
    resetConfig();
    const config2 = loadConfig();

    expect(config1).not.toBe(config2);
  });

  it('should apply queue env overrides', () => {
    vi.stubEnv('N8N_API_KEY', 'k');
    vi.stubEnv('GITHUB_TOKEN', 'tok');
    vi.stubEnv('GITHUB_REPO', 'o/r');
    vi.stubEnv('QUEUE_BACKEND', 'redis');
    vi.stubEnv('QUEUE_SQLITE_PATH', '/tmp/q.db');
    vi.stubEnv('REDIS_URL', 'redis://myhost:6379');

    const config = loadConfig();

    expect(config.queue.backend).toBe('redis');
    expect(config.queue.sqlitePath).toBe('/tmp/q.db');
    expect(config.queue.redis?.url).toBe('redis://myhost:6379');
  });

  it('should throw on invalid config (missing required fields)', () => {
    // No env vars set — N8N_API_KEY is required
    vi.stubEnv('N8N_API_KEY', '');

    expect(() => loadConfig()).toThrow();
  });
});
