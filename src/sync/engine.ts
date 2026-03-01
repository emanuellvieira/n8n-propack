import type { Logger } from '../core/logger.js';
import type { N8nClient, N8nWorkflow } from '../n8n/client.js';
import type { GitHubClient, GitHubFile, GitHubCommit } from '../github/client.js';
import type { FileChange } from '../github/client.js';
import type { SyncStateManager } from './state.js';
import {
  normalizeWorkflow,
  hashWorkflow,
  sanitizeFileName,
} from './differ.js';

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface SyncReport {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  errors: SyncError[];
  timestamp: string;
}

export interface SyncError {
  workflowId: string;
  workflowName: string;
  error: string;
}

export interface SyncResult {
  action: 'created' | 'updated' | 'unchanged';
  workflowId: string;
  workflowName: string;
  commitSha?: string;
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WORKFLOWS_DIR = 'workflows';
const ATOMIC_COMMIT_THRESHOLD = 3;

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class SyncEngine {
  private readonly logger: Logger;
  readonly n8n: N8nClient;
  readonly github: GitHubClient;
  private readonly state: SyncStateManager;
  private readonly workflowDir: string;

  constructor(
    logger: Logger,
    n8n: N8nClient,
    github: GitHubClient,
    state: SyncStateManager,
    workflowDir = WORKFLOWS_DIR,
  ) {
    this.logger = logger.child({ component: 'sync-engine' });
    this.n8n = n8n;
    this.github = github;
    this.state = state;
    this.workflowDir = workflowDir;
  }

  // -----------------------------------------------------------------------
  // syncAll — full push sync
  // -----------------------------------------------------------------------

  async syncAll(): Promise<SyncReport> {
    this.logger.info('Starting full sync');

    const report: SyncReport = {
      created: 0,
      updated: 0,
      deleted: 0,
      unchanged: 0,
      errors: [],
      timestamp: new Date().toISOString(),
    };

    // 1. Fetch all workflows from n8n
    let workflows: N8nWorkflow[];
    try {
      workflows = await this.n8n.getWorkflows();
    } catch (err) {
      this.logger.error({ err }, 'Failed to fetch workflows from n8n');
      throw err;
    }

    // 2. Fetch existing files from GitHub
    let remoteFiles: GitHubFile[];
    try {
      remoteFiles = await this.github.listDirectory(this.workflowDir);
    } catch {
      // Directory may not exist on first sync
      this.logger.info('GitHub workflows directory not found, will create on first push');
      remoteFiles = [];
    }

    const remoteFileMap = new Map<string, GitHubFile>();
    for (const file of remoteFiles) {
      if (file.type === 'file' && file.name.endsWith('.json')) {
        remoteFileMap.set(file.name, file);
      }
    }

    // 3. Classify each workflow
    const toCreate: { workflow: N8nWorkflow; path: string; content: string }[] = [];
    const toUpdate: { workflow: N8nWorkflow; path: string; content: string; sha: string }[] = [];
    const processedFileNames = new Set<string>();

    for (const wf of workflows) {
      try {
        const result = this.classifyWorkflow(wf, remoteFileMap);
        processedFileNames.add(result.fileName);

        if (result.action === 'unchanged') {
          report.unchanged++;
          continue;
        }

        const normalized = normalizeWorkflow(wf);
        const content = JSON.stringify(normalized, null, 2);

        if (result.action === 'created') {
          toCreate.push({
            workflow: wf,
            path: `${this.workflowDir}/${result.fileName}`,
            content,
          });
        } else {
          toUpdate.push({
            workflow: wf,
            path: `${this.workflowDir}/${result.fileName}`,
            content,
            sha: result.sha,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error({ workflowId: wf.id, err }, 'Error classifying workflow');
        report.errors.push({ workflowId: wf.id, workflowName: wf.name, error: msg });
      }
    }

    // 4. Detect deleted workflows (present in GitHub but not in n8n)
    const toDelete: { file: GitHubFile }[] = [];
    for (const [fileName, file] of remoteFileMap) {
      if (!processedFileNames.has(fileName)) {
        toDelete.push({ file });
      }
    }

    // 5. Push changes
    const totalChanges = toCreate.length + toUpdate.length + toDelete.length;

    if (totalChanges === 0) {
      this.logger.info(report, 'Sync completed, no changes');
      return report;
    }

    if (totalChanges >= ATOMIC_COMMIT_THRESHOLD) {
      await this.pushBatch(toCreate, toUpdate, toDelete, report);
    } else {
      await this.pushIndividual(toCreate, toUpdate, toDelete, report);
    }

    this.logger.info(report, 'Sync completed');
    return report;
  }

  // -----------------------------------------------------------------------
  // syncOne — single workflow push
  // -----------------------------------------------------------------------

  async syncOne(workflowId: string): Promise<SyncResult> {
    this.logger.info({ workflowId }, 'Syncing single workflow');

    const wf = await this.n8n.getWorkflow(workflowId);
    const fileName = sanitizeFileName(wf.name, wf.id);
    const filePath = `${this.workflowDir}/${fileName}`;
    const normalized = normalizeWorkflow(wf);
    const hash = hashWorkflow(normalized);
    const content = JSON.stringify(normalized, null, 2);

    // Check sync state
    const currentState = this.state.getState(workflowId);
    if (currentState && currentState.lastSyncedHash === hash) {
      return { action: 'unchanged', workflowId: wf.id, workflowName: wf.name };
    }

    // Check if file exists on GitHub for sha
    const existing = await this.github.getFile(filePath);

    let commit: GitHubCommit;
    if (existing) {
      const message = `[sync] Update: ${wf.name} (id: ${wf.id})`;
      commit = await this.github.createOrUpdateFile(filePath, content, message, existing.sha);
    } else {
      const message = `[sync] Create: ${wf.name} (id: ${wf.id})`;
      commit = await this.github.createOrUpdateFile(filePath, content, message);
    }

    this.state.setState(workflowId, {
      lastSyncedHash: hash,
      lastSyncedAt: new Date().toISOString(),
      githubSha: commit.sha,
      githubPath: filePath,
    });

    const action = existing ? 'updated' : 'created';
    this.logger.info({ workflowId, action, commitSha: commit.sha }, 'Workflow synced');
    return { action, workflowId: wf.id, workflowName: wf.name, commitSha: commit.sha };
  }

  // -----------------------------------------------------------------------
  // restoreFromGitHub
  // -----------------------------------------------------------------------

  async restoreFromGitHub(workflowId: string, commitSha?: string): Promise<void> {
    this.logger.info({ workflowId, commitSha }, 'Restoring workflow from GitHub');

    // Resolve file path from sync state
    const syncState = this.state.getState(workflowId);
    let filePath: string;
    if (syncState) {
      filePath = syncState.githubPath;
    } else {
      // Try to find by ID suffix in the workflows directory
      filePath = await this.findGitHubPath(workflowId);
    }

    // Fetch content
    let content: string;
    if (commitSha) {
      content = await this.github.getFileAtCommit(filePath, commitSha);
    } else {
      const file = await this.github.getFile(filePath);
      if (!file) {
        throw new Error(`Workflow file not found on GitHub: ${filePath}`);
      }
      content = file.content;
    }

    const workflowData = JSON.parse(content) as Record<string, unknown>;

    // Check if workflow exists in n8n
    let existingWorkflow: N8nWorkflow | null = null;
    try {
      existingWorkflow = await this.n8n.getWorkflow(workflowId);
    } catch {
      // 404 or other error — workflow doesn't exist
    }

    if (existingWorkflow) {
      await this.n8n.updateWorkflow(workflowId, workflowData as Partial<N8nWorkflow>);
      this.logger.info({ workflowId }, 'Workflow restored (updated existing)');
    } else {
      await this.n8n.createWorkflow(workflowData as Omit<N8nWorkflow, 'id'>);
      this.logger.info({ workflowId }, 'Workflow restored (created new)');
    }
  }

  // -----------------------------------------------------------------------
  // getHistory
  // -----------------------------------------------------------------------

  async getHistory(workflowId: string): Promise<CommitInfo[]> {
    const syncState = this.state.getState(workflowId);
    let filePath: string;
    if (syncState) {
      filePath = syncState.githubPath;
    } else {
      filePath = await this.findGitHubPath(workflowId);
    }

    const commits = await this.github.getCommitHistory(filePath);
    return commits.map((c) => ({
      sha: c.sha,
      message: c.message,
      author: c.author.name,
      date: c.author.date,
    }));
  }

  // -----------------------------------------------------------------------
  // Private — push strategies
  // -----------------------------------------------------------------------

  private async pushBatch(
    toCreate: { workflow: N8nWorkflow; path: string; content: string }[],
    toUpdate: { workflow: N8nWorkflow; path: string; content: string; sha: string }[],
    toDelete: { file: GitHubFile }[],
    report: SyncReport,
  ): Promise<void> {
    const fileChanges: FileChange[] = [];

    for (const item of toCreate) {
      fileChanges.push({ path: item.path, content: item.content, action: 'create' });
    }
    for (const item of toUpdate) {
      fileChanges.push({ path: item.path, content: item.content, action: 'update' });
    }
    for (const item of toDelete) {
      fileChanges.push({ path: item.file.path, content: '', action: 'delete' });
    }

    const message = this.batchCommitMessage(toCreate.length, toUpdate.length, toDelete.length);

    try {
      const commit = await this.github.createAtomicCommit(fileChanges, message);

      // Update state for created/updated workflows
      const now = new Date().toISOString();
      for (const item of toCreate) {
        const normalized = normalizeWorkflow(item.workflow);
        this.state.setState(item.workflow.id, {
          lastSyncedHash: hashWorkflow(normalized),
          lastSyncedAt: now,
          githubSha: commit.sha,
          githubPath: item.path,
        });
        report.created++;
      }
      for (const item of toUpdate) {
        const normalized = normalizeWorkflow(item.workflow);
        this.state.setState(item.workflow.id, {
          lastSyncedHash: hashWorkflow(normalized),
          lastSyncedAt: now,
          githubSha: commit.sha,
          githubPath: item.path,
        });
        report.updated++;
      }
      for (const item of toDelete) {
        const wfId = this.extractWorkflowId(item.file.name);
        if (wfId) this.state.deleteState(wfId);
        report.deleted++;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error({ err }, 'Batch commit failed');
      // Record errors for each workflow in the batch
      for (const item of [...toCreate, ...toUpdate]) {
        report.errors.push({
          workflowId: item.workflow.id,
          workflowName: item.workflow.name,
          error: msg,
        });
      }
    }
  }

  private async pushIndividual(
    toCreate: { workflow: N8nWorkflow; path: string; content: string }[],
    toUpdate: { workflow: N8nWorkflow; path: string; content: string; sha: string }[],
    toDelete: { file: GitHubFile }[],
    report: SyncReport,
  ): Promise<void> {
    const now = new Date().toISOString();

    for (const item of toCreate) {
      try {
        const message = `[sync] Create: ${item.workflow.name} (id: ${item.workflow.id})`;
        const commit = await this.github.createOrUpdateFile(item.path, item.content, message);
        const normalized = normalizeWorkflow(item.workflow);
        this.state.setState(item.workflow.id, {
          lastSyncedHash: hashWorkflow(normalized),
          lastSyncedAt: now,
          githubSha: commit.sha,
          githubPath: item.path,
        });
        report.created++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error({ workflowId: item.workflow.id, err }, 'Failed to create workflow on GitHub');
        report.errors.push({ workflowId: item.workflow.id, workflowName: item.workflow.name, error: msg });
      }
    }

    for (const item of toUpdate) {
      try {
        const message = `[sync] Update: ${item.workflow.name} (id: ${item.workflow.id})`;
        const commit = await this.github.createOrUpdateFile(
          item.path, item.content, message, item.sha,
        );
        const normalized = normalizeWorkflow(item.workflow);
        this.state.setState(item.workflow.id, {
          lastSyncedHash: hashWorkflow(normalized),
          lastSyncedAt: now,
          githubSha: commit.sha,
          githubPath: item.path,
        });
        report.updated++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error({ workflowId: item.workflow.id, err }, 'Failed to update workflow on GitHub');
        report.errors.push({ workflowId: item.workflow.id, workflowName: item.workflow.name, error: msg });
      }
    }

    for (const item of toDelete) {
      try {
        const message = `[sync] Delete: ${item.file.name}`;
        await this.github.deleteFile(item.file.path, message, item.file.sha);
        const wfId = this.extractWorkflowId(item.file.name);
        if (wfId) this.state.deleteState(wfId);
        report.deleted++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error({ file: item.file.name, err }, 'Failed to delete workflow from GitHub');
        report.errors.push({ workflowId: '', workflowName: item.file.name, error: msg });
      }
    }
  }

  // -----------------------------------------------------------------------
  // Private — classification
  // -----------------------------------------------------------------------

  private classifyWorkflow(
    wf: N8nWorkflow,
    remoteFileMap: Map<string, GitHubFile>,
  ): { action: 'created' | 'updated' | 'unchanged'; fileName: string; sha: string } {
    const fileName = sanitizeFileName(wf.name, wf.id);
    const normalized = normalizeWorkflow(wf);
    const hash = hashWorkflow(normalized);

    // Check sync state from DB
    const syncState = this.state.getState(wf.id);
    if (syncState && syncState.lastSyncedHash === hash) {
      return { action: 'unchanged', fileName, sha: '' };
    }

    // Check if the file exists on GitHub
    const remote = remoteFileMap.get(fileName);
    if (remote) {
      return { action: 'updated', fileName, sha: remote.sha };
    }

    return { action: 'created', fileName, sha: '' };
  }

  // -----------------------------------------------------------------------
  // Private — helpers
  // -----------------------------------------------------------------------

  private async findGitHubPath(workflowId: string): Promise<string> {
    let files: GitHubFile[];
    try {
      files = await this.github.listDirectory(this.workflowDir);
    } catch {
      throw new Error(`Cannot list GitHub directory: ${this.workflowDir}`);
    }

    const suffix = `-${workflowId}.json`;
    const match = files.find((f) => f.name.endsWith(suffix));
    if (!match) {
      throw new Error(`No GitHub file found for workflow ${workflowId}`);
    }
    return match.path;
  }

  private extractWorkflowId(fileName: string): string | null {
    // Pattern: "some-name-<id>.json"
    const match = fileName.match(/-(\d+)\.json$/);
    return match ? match[1] : null;
  }

  private batchCommitMessage(created: number, updated: number, deleted: number): string {
    const parts: string[] = [];
    if (created > 0) parts.push(`${created} created`);
    if (updated > 0) parts.push(`${updated} updated`);
    if (deleted > 0) parts.push(`${deleted} deleted`);
    return `[sync] Batch sync: ${parts.join(', ')}`;
  }
}
