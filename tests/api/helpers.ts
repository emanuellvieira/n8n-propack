import http from 'node:http';
import type { Express } from 'express';
import { vi } from 'vitest';
import pino from 'pino';
import type { Config } from '../../src/config/schema.js';
import type { N8nWorkflow } from '../../src/n8n/client.js';
import type { SyncReport, SyncResult, CommitInfo } from '../../src/sync/engine.js';
import type { Job, QueueStats, JobFilter } from '../../src/queue/types.js';
import { createServer, type ServerDeps } from '../../src/api/server.js';

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------

export const logger = pino({ level: 'silent' });

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export function makeConfig(overrides?: Partial<Config>): Config {
  return {
    n8n: { apiUrl: 'http://localhost:5678/api/v1', apiKey: 'key' },
    github: { token: 'tok', repo: 'owner/repo', branch: 'main', workflowPath: 'workflows' },
    server: { port: 0, apiKey: 'test-api-key' },
    queue: { backend: 'sqlite', sqlitePath: ':memory:' },
    sync: { enabled: false, cron: '*/5 * * * *', direction: 'bidirectional' },
    logging: { level: 'info', pretty: false },
    store: { allowExternalReads: false },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mock service factories
// ---------------------------------------------------------------------------

export function mockN8n() {
  return {
    healthCheck: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    getWorkflows: vi.fn<() => Promise<N8nWorkflow[]>>().mockResolvedValue([]),
    getWorkflow: vi.fn(),
    createWorkflow: vi.fn(),
    updateWorkflow: vi.fn(),
    activateWorkflow: vi.fn(),
    deactivateWorkflow: vi.fn(),
    getExecutions: vi.fn(),
    getTags: vi.fn(),
  };
}

export function mockGitHub() {
  return {
    healthCheck: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    getFile: vi.fn(),
    createOrUpdateFile: vi.fn(),
    deleteFile: vi.fn(),
    listDirectory: vi.fn(),
    createAtomicCommit: vi.fn(),
    getCommitHistory: vi.fn(),
    getFileAtCommit: vi.fn(),
    ensureRepoExists: vi.fn(),
  };
}

export function mockSyncEngine() {
  return {
    syncAll: vi.fn<() => Promise<SyncReport>>().mockResolvedValue({
      created: 1, updated: 0, deleted: 0, unchanged: 2, errors: [],
      timestamp: '2025-01-01T00:00:00Z',
    }),
    syncOne: vi.fn<(id: string) => Promise<SyncResult>>().mockResolvedValue({
      action: 'updated', workflowId: '1', workflowName: 'Test', commitSha: 'abc',
    }),
    restoreFromGitHub: vi.fn().mockResolvedValue(undefined),
    getHistory: vi.fn<(id: string) => Promise<CommitInfo[]>>().mockResolvedValue([
      { sha: 'aaa', message: 'msg', author: 'Alice', date: '2025-01-01' },
    ]),
    n8n: null as never,
    github: null as never,
  };
}

export function mockQueueManager() {
  return {
    initialize: vi.fn(),
    shutdown: vi.fn(),
    enqueue: vi.fn<(wfId: string) => Job>().mockReturnValue(makeFakeJob()),
    bulkEnqueue: vi.fn().mockReturnValue([makeFakeJob()]),
    retry: vi.fn<(id: string) => Job>().mockReturnValue(makeFakeJob({ status: 'pending' })),
    retryAllFailed: vi.fn<() => number>().mockReturnValue(3),
    cancel: vi.fn(),
    getJob: vi.fn<(id: string) => Job | null>().mockReturnValue(makeFakeJob()),
    listJobs: vi.fn<(filter?: JobFilter) => Job[]>().mockReturnValue([makeFakeJob()]),
    getStats: vi.fn<() => QueueStats>().mockReturnValue({
      pending: 1, running: 0, completed: 2, failed: 0, total: 3,
    }),
    clearCompleted: vi.fn<() => number>().mockReturnValue(2),
    getBackendOrThrow: vi.fn(),
  };
}

function makeFakeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    workflowId: 'wf-1',
    payload: {},
    status: 'pending',
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: '2025-01-01T00:00:00Z',
    startedAt: null,
    completedAt: null,
    scheduledFor: null,
    error: null,
    result: null,
    tags: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// App + test server helper
// ---------------------------------------------------------------------------

export interface TestServer {
  app: Express;
  baseUrl: string;
  close: () => Promise<void>;
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
}

export async function createTestServer(depsOverrides?: Partial<ServerDeps>): Promise<TestServer> {
  const deps: ServerDeps = {
    config: makeConfig(),
    logger,
    n8n: mockN8n() as never,
    github: mockGitHub() as never,
    syncEngine: mockSyncEngine() as never,
    queueManager: mockQueueManager() as never,
    dbHealthy: () => true,
    ...depsOverrides,
  };

  const { app } = createServer(deps);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    app,
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
    fetch: (path: string, init?: RequestInit) =>
      fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          'x-propack-api-key': 'test-api-key',
          ...init?.headers,
        },
      }),
  };
}
