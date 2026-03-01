/**
 * Express-based mock n8n API server for integration tests.
 * Stores state in memory for assertions.
 */
import http from 'node:http';
import express, { type Express } from 'express';
import type { N8nWorkflow, N8nExecution } from '../../src/n8n/client.js';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface MockN8nState {
  workflows: Map<string, N8nWorkflow>;
  executions: Map<string, N8nExecution>;
  /** Inject error responses for specific paths. */
  errors: Map<string, { status: number; body: unknown }>;
  /** Inject delays (ms) for specific paths. */
  delays: Map<string, number>;
  requestLog: { method: string; path: string; body?: unknown }[];
}

export interface MockN8nServer {
  app: Express;
  server: http.Server;
  url: string;
  state: MockN8nState;
  close: () => Promise<void>;
  reset: () => void;
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export async function createMockN8nServer(): Promise<MockN8nServer> {
  const state: MockN8nState = {
    workflows: new Map(),
    executions: new Map(),
    errors: new Map(),
    delays: new Map(),
    requestLog: [],
  };

  const app = express();
  app.use(express.json({ limit: '5mb' }));

  // Request logging
  app.use((req, _res, next) => {
    state.requestLog.push({
      method: req.method,
      path: req.path,
      body: req.body as unknown,
    });
    next();
  });

  // Injected errors + delays
  app.use(async (req, res, next) => {
    const delay = state.delays.get(req.path);
    if (delay) {
      await new Promise((r) => setTimeout(r, delay));
    }
    const error = state.errors.get(req.path);
    if (error) {
      res.status(error.status).json(error.body);
      return;
    }
    next();
  });

  // --- Health ---
  app.get('/api/v1/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // --- Workflows ---
  app.get('/api/v1/workflows', (_req, res) => {
    const data = Array.from(state.workflows.values());
    res.json({ data, nextCursor: undefined });
  });

  app.get('/api/v1/workflows/:id', (req, res) => {
    const wf = state.workflows.get(req.params.id);
    if (!wf) {
      res.status(404).json({ message: 'Not Found' });
      return;
    }
    res.json(wf);
  });

  app.post('/api/v1/workflows', (req, res) => {
    const id = String(state.workflows.size + 1);
    const wf: N8nWorkflow = {
      id,
      name: (req.body as Record<string, unknown>).name as string ?? 'Untitled',
      active: false,
      nodes: (req.body as Record<string, unknown>).nodes as unknown[] ?? [],
      connections: (req.body as Record<string, unknown>).connections as Record<string, unknown> ?? {},
      settings: (req.body as Record<string, unknown>).settings as Record<string, unknown> ?? {},
      tags: [],
      staticData: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      versionId: '1',
    };
    state.workflows.set(id, wf);
    res.status(201).json(wf);
  });

  app.patch('/api/v1/workflows/:id', (req, res) => {
    const wf = state.workflows.get(req.params.id);
    if (!wf) {
      res.status(404).json({ message: 'Not Found' });
      return;
    }
    const body = req.body as Record<string, unknown>;
    const updated = {
      ...wf,
      ...body,
      id: wf.id,
      updatedAt: new Date().toISOString(),
    } as N8nWorkflow;
    state.workflows.set(req.params.id, updated);
    res.json(updated);
  });

  // --- Executions ---
  app.get('/api/v1/executions', (req, res) => {
    let execs = Array.from(state.executions.values());
    const wfId = req.query.workflowId as string;
    if (wfId) {
      execs = execs.filter((e) => e.workflowId === wfId);
    }
    const limit = Number(req.query.limit ?? 100);
    res.json({ data: execs.slice(0, limit), nextCursor: undefined });
  });

  // --- Tags ---
  app.get('/api/v1/tags', (_req, res) => {
    res.json({ data: [] });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/api/v1`;

  return {
    app,
    server,
    url,
    state,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
    reset: () => {
      state.workflows.clear();
      state.executions.clear();
      state.errors.clear();
      state.delays.clear();
      state.requestLog.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers to seed test data
// ---------------------------------------------------------------------------

export function makeWorkflow(
  id: string,
  name: string,
  overrides: Partial<N8nWorkflow> = {},
): N8nWorkflow {
  return {
    id,
    name,
    active: false,
    nodes: [{ type: 'n8n-nodes-base.start', position: [250, 300] }],
    connections: {},
    settings: {},
    tags: [],
    staticData: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    versionId: '1',
    ...overrides,
  };
}

export function makeExecution(
  id: string,
  workflowId: string,
  overrides: Partial<N8nExecution> = {},
): N8nExecution {
  return {
    id,
    finished: true,
    mode: 'trigger',
    startedAt: new Date().toISOString(),
    stoppedAt: new Date().toISOString(),
    workflowId,
    status: 'success',
    ...overrides,
  };
}
