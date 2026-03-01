/* eslint-disable @typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';
import type { N8nWorkflow } from '../../src/n8n/client.js';
import type { GitHubFile, GitHubCommit } from '../../src/github/client.js';
import type { SyncStateManager, SyncState } from '../../src/sync/state.js';
import { SyncEngine } from '../../src/sync/engine.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const logger = pino({ level: 'silent' });

function makeWorkflow(overrides: Partial<N8nWorkflow> = {}): N8nWorkflow {
  return {
    id: '1',
    name: 'Test Workflow',
    active: false,
    nodes: [{ type: 'n8n-nodes-base.start', position: [250, 300] }],
    connections: {},
    settings: {},
    tags: [],
    staticData: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    versionId: 'v1',
    ...overrides,
  };
}

function makeGitHubFile(overrides: Partial<GitHubFile> = {}): GitHubFile {
  return {
    name: 'test-workflow-1.json',
    path: 'workflows/test-workflow-1.json',
    sha: 'file-sha-abc',
    content: '',
    size: 100,
    type: 'file',
    ...overrides,
  };
}

function makeCommit(overrides: Partial<GitHubCommit> = {}): GitHubCommit {
  return {
    sha: 'commit-sha-123',
    message: '[sync] Update: Test Workflow (id: 1)',
    author: { name: 'Bot', email: 'bot@test.com', date: '2025-01-01T00:00:00Z' },
    url: 'https://github.com/test/test/commit/abc',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function mockN8nClient() {
  return {
    getWorkflows: vi.fn<() => Promise<N8nWorkflow[]>>().mockResolvedValue([]),
    getWorkflow: vi.fn<(id: string) => Promise<N8nWorkflow>>(),
    createWorkflow: vi.fn<(wf: Omit<N8nWorkflow, 'id'>) => Promise<N8nWorkflow>>(),
    updateWorkflow: vi.fn<(id: string, wf: Partial<N8nWorkflow>) => Promise<N8nWorkflow>>(),
    activateWorkflow: vi.fn(),
    deactivateWorkflow: vi.fn(),
    getExecutions: vi.fn(),
    getTags: vi.fn(),
    healthCheck: vi.fn(),
  };
}

function mockGitHubClient() {
  return {
    getFile: vi.fn<(path: string) => Promise<GitHubFile | null>>().mockResolvedValue(null),
    createOrUpdateFile: vi.fn<(path: string, content: string, message: string, sha?: string) => Promise<GitHubCommit>>()
      .mockResolvedValue(makeCommit()),
    deleteFile: vi.fn<(path: string, message: string, sha: string) => Promise<GitHubCommit>>()
      .mockResolvedValue(makeCommit()),
    listDirectory: vi.fn<(path: string) => Promise<GitHubFile[]>>().mockResolvedValue([]),
    createAtomicCommit: vi.fn().mockResolvedValue(makeCommit()),
    getCommitHistory: vi.fn().mockResolvedValue([]),
    getFileAtCommit: vi.fn<(path: string, sha: string) => Promise<string>>().mockResolvedValue('{}'),
    ensureRepoExists: vi.fn(),
    healthCheck: vi.fn(),
  };
}

function mockStateManager(): SyncStateManager {
  const store = new Map<string, SyncState>();
  return {
    getState: vi.fn((id: string) => store.get(id) ?? null),
    setState: vi.fn((id: string, state: Omit<SyncState, 'workflowId'>) => {
      store.set(id, { workflowId: id, ...state });
    }),
    getAllStates: vi.fn(() => [...store.values()]),
    deleteState: vi.fn((id: string) => { store.delete(id); }),
    close: vi.fn(),
  } as unknown as SyncStateManager;
}

type MockN8n = ReturnType<typeof mockN8nClient>;
type MockGitHub = ReturnType<typeof mockGitHubClient>;

let n8n: MockN8n;
let github: MockGitHub;
let state: SyncStateManager;

beforeEach(() => {
  n8n = mockN8nClient();
  github = mockGitHubClient();
  state = mockStateManager();
});

// ---------------------------------------------------------------------------
// syncAll — basic flow
// ---------------------------------------------------------------------------

describe('syncAll', () => {
  it('returns zeros when no workflows exist', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(0);
    expect(report.updated).toBe(0);
    expect(report.deleted).toBe(0);
    expect(report.unchanged).toBe(0);
    expect(report.errors).toEqual([]);
    expect(report.timestamp).toBeTruthy();
  });

  it('creates new workflow on GitHub when not synced before', async () => {
    const wf = makeWorkflow({ id: '5', name: 'New Flow' });
    n8n.getWorkflows.mockResolvedValueOnce([wf]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(1);
    expect(github.createOrUpdateFile).toHaveBeenCalledTimes(1);

    const [path, , message] = github.createOrUpdateFile.mock.calls[0];
    expect(path).toBe('workflows/new-flow-5.json');
    expect(message).toContain('[sync] Create:');
    expect(message).toContain('New Flow');
  });

  it('updates workflow on GitHub when hash changed', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test Workflow' });

    // Pre-seed state with old hash so the workflow appears changed
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: 'old-hash-that-wont-match',
      lastSyncedAt: '2025-01-01T00:00:00Z',
      githubSha: 'old-sha',
      githubPath: 'workflows/test-workflow-1.json',
    });

    n8n.getWorkflows.mockResolvedValueOnce([wf]);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({ name: 'test-workflow-1.json', path: 'workflows/test-workflow-1.json' }),
    ]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.updated).toBe(1);
    const [, , message, sha] = github.createOrUpdateFile.mock.calls[0];
    expect(message).toContain('[sync] Update:');
    expect(sha).toBe('file-sha-abc');
  });

  it('marks unchanged when hash matches sync state', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test Workflow' });

    // We need the real hash to match — compute it
    const { normalizeWorkflow, hashWorkflow } = await import('../../src/sync/differ.js');
    const normalized = normalizeWorkflow(wf);
    const currentHash = hashWorkflow(normalized);

    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: currentHash,
      lastSyncedAt: '2025-01-01T00:00:00Z',
      githubSha: 'sha',
      githubPath: 'workflows/test-workflow-1.json',
    });

    n8n.getWorkflows.mockResolvedValueOnce([wf]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.unchanged).toBe(1);
    expect(report.created).toBe(0);
    expect(report.updated).toBe(0);
    expect(github.createOrUpdateFile).not.toHaveBeenCalled();
  });

  it('handles GitHub directory not found (first sync)', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([makeWorkflow()]);
    github.listDirectory.mockRejectedValueOnce(new Error('404'));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// syncAll — deleted workflow detection
// ---------------------------------------------------------------------------

describe('syncAll — deleted workflow detection', () => {
  it('detects workflows in GitHub but not in n8n and deletes them', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([]);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({
        name: 'orphaned-workflow-99.json',
        path: 'workflows/orphaned-workflow-99.json',
        sha: 'orphan-sha',
      }),
    ]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.deleted).toBe(1);
    expect(github.deleteFile).toHaveBeenCalledTimes(1);
    const [path, message, sha] = github.deleteFile.mock.calls[0];
    expect(path).toBe('workflows/orphaned-workflow-99.json');
    expect(message).toContain('[sync] Delete:');
    expect(sha).toBe('orphan-sha');
  });

  it('cleans up sync state for deleted workflows', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([]);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({ name: 'old-workflow-7.json', path: 'workflows/old-workflow-7.json' }),
    ]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncAll();

    expect(state.deleteState).toHaveBeenCalledWith('7');
  });
});

// ---------------------------------------------------------------------------
// syncAll — atomic commit threshold
// ---------------------------------------------------------------------------

describe('syncAll — batch vs individual', () => {
  it('uses atomic commit when 3+ files change', async () => {
    const wf1 = makeWorkflow({ id: '1', name: 'WF One' });
    const wf2 = makeWorkflow({ id: '2', name: 'WF Two' });
    const wf3 = makeWorkflow({ id: '3', name: 'WF Three' });

    n8n.getWorkflows.mockResolvedValueOnce([wf1, wf2, wf3]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(3);
    // Should use atomic commit, not individual calls
    expect(github.createAtomicCommit).toHaveBeenCalledTimes(1);
    expect(github.createOrUpdateFile).not.toHaveBeenCalled();

    const [fileChanges, message] = github.createAtomicCommit.mock.calls[0] as [
      { path: string; content: string; action: string }[],
      string,
    ];
    expect(fileChanges).toHaveLength(3);
    expect(message).toContain('[sync] Batch sync:');
    expect(message).toContain('3 created');
  });

  it('uses individual commits for 1-2 files', async () => {
    const wf1 = makeWorkflow({ id: '1', name: 'WF One' });
    const wf2 = makeWorkflow({ id: '2', name: 'WF Two' });

    n8n.getWorkflows.mockResolvedValueOnce([wf1, wf2]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(2);
    expect(github.createOrUpdateFile).toHaveBeenCalledTimes(2);
    expect(github.createAtomicCommit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// syncAll — error handling
// ---------------------------------------------------------------------------

describe('syncAll — error handling', () => {
  it('records errors for individual workflows without aborting sync', async () => {
    const wf1 = makeWorkflow({ id: '1', name: 'Good WF' });
    const wf2 = makeWorkflow({ id: '2', name: 'Bad WF' });

    n8n.getWorkflows.mockResolvedValueOnce([wf1, wf2]);
    github.listDirectory.mockResolvedValueOnce([]);

    github.createOrUpdateFile
      .mockResolvedValueOnce(makeCommit())
      .mockRejectedValueOnce(new Error('API error'));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const report = await engine.syncAll();

    expect(report.created).toBe(1);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0].workflowId).toBe('2');
    expect(report.errors[0].error).toContain('API error');
  });

  it('propagates n8n fetch errors', async () => {
    n8n.getWorkflows.mockRejectedValueOnce(new Error('n8n offline'));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await expect(engine.syncAll()).rejects.toThrow('n8n offline');
  });
});

// ---------------------------------------------------------------------------
// syncOne
// ---------------------------------------------------------------------------

describe('syncOne', () => {
  it('pushes a single workflow to GitHub', async () => {
    const wf = makeWorkflow({ id: '5', name: 'My Flow' });
    n8n.getWorkflow.mockResolvedValueOnce(wf);
    github.getFile.mockResolvedValueOnce(null);
    github.createOrUpdateFile.mockResolvedValueOnce(makeCommit({ sha: 'new-commit-sha' }));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const result = await engine.syncOne('5');

    expect(result.action).toBe('created');
    expect(result.workflowId).toBe('5');
    expect(result.commitSha).toBe('new-commit-sha');

    const [path, , message] = github.createOrUpdateFile.mock.calls[0];
    expect(path).toBe('workflows/my-flow-5.json');
    expect(message).toContain('[sync] Create:');
  });

  it('updates existing file on GitHub with sha', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test' });
    n8n.getWorkflow.mockResolvedValueOnce(wf);
    github.getFile.mockResolvedValueOnce(makeGitHubFile({ sha: 'existing-sha' }));
    github.createOrUpdateFile.mockResolvedValueOnce(makeCommit());

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const result = await engine.syncOne('1');

    expect(result.action).toBe('updated');
    const [, , message, sha] = github.createOrUpdateFile.mock.calls[0];
    expect(message).toContain('[sync] Update:');
    expect(sha).toBe('existing-sha');
  });

  it('returns unchanged when hash matches state', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test' });
    n8n.getWorkflow.mockResolvedValueOnce(wf);

    const { normalizeWorkflow, hashWorkflow } = await import('../../src/sync/differ.js');
    const hash = hashWorkflow(normalizeWorkflow(wf));

    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: hash,
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/test-1.json',
    });

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const result = await engine.syncOne('1');

    expect(result.action).toBe('unchanged');
    expect(github.createOrUpdateFile).not.toHaveBeenCalled();
  });

  it('updates sync state after push', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test' });
    n8n.getWorkflow.mockResolvedValueOnce(wf);
    github.getFile.mockResolvedValueOnce(null);
    github.createOrUpdateFile.mockResolvedValueOnce(makeCommit({ sha: 'c-sha' }));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncOne('1');

    expect(state.setState).toHaveBeenCalledWith('1', expect.objectContaining({
      githubSha: 'c-sha',
      githubPath: 'workflows/test-1.json',
    }));
  });
});

// ---------------------------------------------------------------------------
// restoreFromGitHub
// ---------------------------------------------------------------------------

describe('restoreFromGitHub', () => {
  it('restores workflow from GitHub HEAD to existing n8n workflow', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: 'h',
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/test-workflow-1.json',
    });

    const wfData = makeWorkflow({ id: '1', name: 'Restored' });
    github.getFile.mockResolvedValueOnce(
      makeGitHubFile({ content: JSON.stringify(wfData) }),
    );
    n8n.getWorkflow.mockResolvedValueOnce(wfData);
    n8n.updateWorkflow.mockResolvedValueOnce(wfData);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.restoreFromGitHub('1');

    expect(n8n.updateWorkflow).toHaveBeenCalledWith('1', expect.any(Object));
    expect(n8n.createWorkflow).not.toHaveBeenCalled();
  });

  it('creates new workflow when it does not exist in n8n', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '99',
      lastSyncedHash: 'h',
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/gone-99.json',
    });

    const wfData = makeWorkflow({ id: '99', name: 'Gone' });
    github.getFile.mockResolvedValueOnce(
      makeGitHubFile({ content: JSON.stringify(wfData) }),
    );
    n8n.getWorkflow.mockRejectedValueOnce(new Error('404'));
    n8n.createWorkflow.mockResolvedValueOnce(wfData);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.restoreFromGitHub('99');

    expect(n8n.createWorkflow).toHaveBeenCalled();
    expect(n8n.updateWorkflow).not.toHaveBeenCalled();
  });

  it('restores from a specific commit SHA', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: 'h',
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/test-1.json',
    });

    const wfData = makeWorkflow({ id: '1' });
    github.getFileAtCommit.mockResolvedValueOnce(JSON.stringify(wfData));
    n8n.getWorkflow.mockResolvedValueOnce(wfData);
    n8n.updateWorkflow.mockResolvedValueOnce(wfData);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.restoreFromGitHub('1', 'old-commit-sha');

    expect(github.getFileAtCommit).toHaveBeenCalledWith('workflows/test-1.json', 'old-commit-sha');
    expect(github.getFile).not.toHaveBeenCalled();
  });

  it('finds file by ID suffix when no sync state exists', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue(null);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({ name: 'some-name-42.json', path: 'workflows/some-name-42.json' }),
    ]);

    const wfData = makeWorkflow({ id: '42' });
    github.getFile.mockResolvedValueOnce(
      makeGitHubFile({ content: JSON.stringify(wfData) }),
    );
    n8n.getWorkflow.mockRejectedValueOnce(new Error('404'));
    n8n.createWorkflow.mockResolvedValueOnce(wfData);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.restoreFromGitHub('42');

    expect(github.listDirectory).toHaveBeenCalled();
    expect(n8n.createWorkflow).toHaveBeenCalled();
  });

  it('throws when file not found on GitHub', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: 'h',
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/test-1.json',
    });
    github.getFile.mockResolvedValueOnce(null);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await expect(engine.restoreFromGitHub('1')).rejects.toThrow('not found');
  });
});

// ---------------------------------------------------------------------------
// getHistory
// ---------------------------------------------------------------------------

describe('getHistory', () => {
  it('returns formatted commit history', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue({
      workflowId: '1',
      lastSyncedHash: 'h',
      lastSyncedAt: '2025-01-01',
      githubSha: 'sha',
      githubPath: 'workflows/test-1.json',
    });

    github.getCommitHistory.mockResolvedValueOnce([
      makeCommit({ sha: 'aaa', message: 'msg1', author: { name: 'Alice', email: '', date: '2025-01-01' } }),
      makeCommit({ sha: 'bbb', message: 'msg2', author: { name: 'Bob', email: '', date: '2025-01-02' } }),
    ]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const history = await engine.getHistory('1');

    expect(history).toHaveLength(2);
    expect(history[0]).toEqual({ sha: 'aaa', message: 'msg1', author: 'Alice', date: '2025-01-01' });
    expect(history[1]).toEqual({ sha: 'bbb', message: 'msg2', author: 'Bob', date: '2025-01-02' });
    expect(github.getCommitHistory).toHaveBeenCalledWith('workflows/test-1.json');
  });

  it('finds path by ID suffix when no sync state', async () => {
    (state.getState as ReturnType<typeof vi.fn>).mockReturnValue(null);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({ name: 'my-wf-5.json', path: 'workflows/my-wf-5.json' }),
    ]);
    github.getCommitHistory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    const history = await engine.getHistory('5');

    expect(history).toEqual([]);
    expect(github.getCommitHistory).toHaveBeenCalledWith('workflows/my-wf-5.json');
  });
});

// ---------------------------------------------------------------------------
// Commit message format
// ---------------------------------------------------------------------------

describe('commit message format', () => {
  it('uses [sync] Create: format for new workflows', async () => {
    const wf = makeWorkflow({ id: '12', name: 'New Workflow' });
    n8n.getWorkflows.mockResolvedValueOnce([wf]);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncAll();

    const message = github.createOrUpdateFile.mock.calls[0][2];
    expect(message).toBe('[sync] Create: New Workflow (id: 12)');
  });

  it('uses [sync] Batch sync: format for batch commits', async () => {
    const wfs = [
      makeWorkflow({ id: '1', name: 'A' }),
      makeWorkflow({ id: '2', name: 'B' }),
      makeWorkflow({ id: '3', name: 'C' }),
    ];
    n8n.getWorkflows.mockResolvedValueOnce(wfs);
    github.listDirectory.mockResolvedValueOnce([]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncAll();

    const message = github.createAtomicCommit.mock.calls[0][1] as string;
    expect(message).toBe('[sync] Batch sync: 3 created');
  });
});

// ---------------------------------------------------------------------------
// State management
// ---------------------------------------------------------------------------

describe('state management', () => {
  it('updates sync state after successful push', async () => {
    const wf = makeWorkflow({ id: '1', name: 'Test' });
    n8n.getWorkflows.mockResolvedValueOnce([wf]);
    github.listDirectory.mockResolvedValueOnce([]);
    github.createOrUpdateFile.mockResolvedValueOnce(makeCommit({ sha: 'commit-sha' }));

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncAll();

    expect(state.setState).toHaveBeenCalledWith('1', expect.objectContaining({
      githubSha: 'commit-sha',
      githubPath: 'workflows/test-1.json',
      lastSyncedHash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      lastSyncedAt: expect.any(String) as unknown,
    }));
  });

  it('deletes sync state for removed workflows', async () => {
    n8n.getWorkflows.mockResolvedValueOnce([]);
    github.listDirectory.mockResolvedValueOnce([
      makeGitHubFile({ name: 'dead-wf-55.json', path: 'workflows/dead-wf-55.json' }),
    ]);

    const engine = new SyncEngine(logger, n8n as never, github as never, state);
    await engine.syncAll();

    expect(state.deleteState).toHaveBeenCalledWith('55');
  });
});
