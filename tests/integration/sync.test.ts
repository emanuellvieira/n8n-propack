import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pino from 'pino';
import { createMockN8nServer, makeWorkflow, type MockN8nServer } from '../helpers/mockN8n.js';
import { createMockGitHubServer, type MockGitHubServer } from '../helpers/mockGitHub.js';
import { N8nClient } from '../../src/n8n/client.js';
import { GitHubClient } from '../../src/github/client.js';
import { SyncStateManager } from '../../src/sync/state.js';
import { SyncEngine } from '../../src/sync/engine.js';

const logger = pino({ level: 'silent' });

describe('Integration: Sync', () => {
  let mockN8n: MockN8nServer;
  let mockGitHub: MockGitHubServer;
  let n8nClient: N8nClient;
  let githubClient: GitHubClient;
  let stateManager: SyncStateManager;
  let syncEngine: SyncEngine;
  let tmpDir: string;

  beforeAll(async () => {
    mockN8n = await createMockN8nServer();
    mockGitHub = await createMockGitHubServer();
  });

  afterAll(async () => {
    await mockN8n.close();
    await mockGitHub.close();
  });

  beforeEach(() => {
    mockN8n.reset();
    mockGitHub.reset();

    tmpDir = mkdtempSync(join(tmpdir(), 'propack-sync-'));
    const dbPath = join(tmpDir, 'test.db');

    n8nClient = new N8nClient(mockN8n.url, 'test-key', {
      logger,
      maxAttempts: 1,
      baseDelayMs: 0,
      timeoutMs: 5_000,
    });

    // Override GitHub client base URL by using the mock URL
    githubClient = new GitHubClient(
      'test-token', 'test-owner', 'test-repo', 'main',
      { logger, maxAttempts: 1, baseDelayMs: 0, timeoutMs: 5_000 },
    );
    // Patch the internal base URL to use mock server
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access
    (githubClient as any).buildUrl = (path: string, query?: Record<string, string>) => {
      const full = `${mockGitHub.url}${path}`;
      const parsed = new URL(full);
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          parsed.searchParams.set(k, v);
        }
      }
      return parsed.toString();
    };

    stateManager = new SyncStateManager(dbPath, logger);
    syncEngine = new SyncEngine(logger, n8nClient, githubClient, stateManager, 'workflows');
  });

  afterAll(() => {
    try { rmSync(tmpDir, { recursive: true }); } catch { /* ignore */ }
  });

  // -----------------------------------------------------------------------
  // Tests
  // -----------------------------------------------------------------------

  it('should sync workflows from n8n to GitHub', async () => {
    const wf1 = makeWorkflow('1', 'Hello World');
    const wf2 = makeWorkflow('2', 'Data Pipeline');
    mockN8n.state.workflows.set('1', wf1);
    mockN8n.state.workflows.set('2', wf2);

    const report = await syncEngine.syncAll();

    expect(report.created).toBe(2);
    expect(report.updated).toBe(0);
    expect(report.unchanged).toBe(0);
    expect(report.errors).toHaveLength(0);

    // Files should exist on mock GitHub
    expect(mockGitHub.state.files.has('workflows/hello-world-1.json')).toBe(true);
    expect(mockGitHub.state.files.has('workflows/data-pipeline-2.json')).toBe(true);
  });

  it('should detect changes on second sync', async () => {
    const wf = makeWorkflow('1', 'Test Workflow');
    mockN8n.state.workflows.set('1', wf);

    // First sync
    const report1 = await syncEngine.syncAll();
    expect(report1.created).toBe(1);

    // Second sync without changes
    const report2 = await syncEngine.syncAll();
    expect(report2.unchanged).toBe(1);
    expect(report2.created).toBe(0);
    expect(report2.updated).toBe(0);

    // Modify workflow (keep same name so file path stays the same)
    const modified = { ...wf, nodes: [{ type: 'different-node', position: [100, 200] }] };
    mockN8n.state.workflows.set('1', modified);

    // Third sync should detect change
    const report3 = await syncEngine.syncAll();
    // The file has a new name mapping, so it may be created or updated
    expect(report3.created + report3.updated).toBe(1);
  });

  it('should sync single workflow', async () => {
    const wf = makeWorkflow('42', 'Single Sync Test');
    mockN8n.state.workflows.set('42', wf);

    const result = await syncEngine.syncOne('42');

    expect(result.action).toBe('created');
    expect(result.workflowId).toBe('42');
    expect(result.commitSha).toBeTruthy();
    expect(mockGitHub.state.files.has('workflows/single-sync-test-42.json')).toBe(true);
  });

  it('should skip unchanged single workflow', async () => {
    const wf = makeWorkflow('1', 'No Change');
    mockN8n.state.workflows.set('1', wf);

    await syncEngine.syncOne('1');
    const result = await syncEngine.syncOne('1');

    expect(result.action).toBe('unchanged');
  });

  it('should restore workflow from GitHub', async () => {
    const wf = makeWorkflow('10', 'Restore Me');
    mockN8n.state.workflows.set('10', wf);

    // Sync to GitHub
    await syncEngine.syncOne('10');

    // Delete from n8n (simulate loss)
    mockN8n.state.workflows.delete('10');

    // Restore from GitHub
    await syncEngine.restoreFromGitHub('10');

    // Should be back in n8n (as a new workflow since ID changed)
    expect(mockN8n.state.workflows.size).toBeGreaterThan(0);
  });

  it('should handle empty n8n (no workflows)', async () => {
    const report = await syncEngine.syncAll();

    expect(report.created).toBe(0);
    expect(report.updated).toBe(0);
    expect(report.deleted).toBe(0);
    expect(report.unchanged).toBe(0);
    expect(report.errors).toHaveLength(0);
  });

  it('should produce atomic commit for 3+ changes', async () => {
    // Add 4 workflows to trigger batch commit
    for (let i = 1; i <= 4; i++) {
      mockN8n.state.workflows.set(String(i), makeWorkflow(String(i), `Workflow ${i}`));
    }

    const report = await syncEngine.syncAll();

    expect(report.created).toBe(4);
    expect(report.errors).toHaveLength(0);
    // Should have used atomic commit (Git Data API)
    const blobRequests = mockGitHub.state.requestLog.filter(
      (r) => r.path.includes('/git/blobs'),
    );
    expect(blobRequests.length).toBeGreaterThanOrEqual(4);
  });

  it('should handle individual commits for 1-2 changes', async () => {
    mockN8n.state.workflows.set('1', makeWorkflow('1', 'One'));

    const report = await syncEngine.syncAll();

    expect(report.created).toBe(1);
    // Should have used Contents API (PUT)
    const putRequests = mockGitHub.state.requestLog.filter(
      (r) => r.method === 'PUT' && r.path.includes('/contents/'),
    );
    expect(putRequests.length).toBe(1);
  });

  it('should get commit history for a workflow', async () => {
    const wf = makeWorkflow('5', 'History Test');
    mockN8n.state.workflows.set('5', wf);

    // Sync twice (create, then modify)
    await syncEngine.syncOne('5');

    const modified = { ...wf, name: 'History Test Updated', nodes: [{ type: 'new-node' }] };
    mockN8n.state.workflows.set('5', modified);
    await syncEngine.syncOne('5');

    const history = await syncEngine.getHistory('5');
    expect(history.length).toBeGreaterThanOrEqual(1);
    expect(history[0].sha).toBeTruthy();
  });

  it('should handle large workflow JSON', async () => {
    const largeNodes = Array.from({ length: 500 }, (_, i) => ({
      type: `node-${i}`,
      parameters: { data: 'x'.repeat(2000) },
      position: [i * 10, i * 10],
    }));
    const wf = makeWorkflow('99', 'Large Workflow', { nodes: largeNodes });
    mockN8n.state.workflows.set('99', wf);

    const result = await syncEngine.syncOne('99');
    expect(result.action).toBe('created');

    const file = mockGitHub.state.files.get('workflows/large-workflow-99.json');
    expect(file).toBeDefined();
    expect(file!.size).toBeGreaterThan(100_000);
  });
});
