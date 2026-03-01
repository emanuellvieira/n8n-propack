import { Buffer } from 'node:buffer';
import pino from 'pino';
import type { Logger } from '../core/logger.js';
import { GitHubApiError } from '../core/errors.js';

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface GitHubFile {
  name: string;
  path: string;
  sha: string;
  content: string;
  size: number;
  type: 'file' | 'dir';
}

export interface GitHubCommit {
  sha: string;
  message: string;
  author: { name: string; email: string; date: string };
  url: string;
}

export interface GitHubRef {
  ref: string;
  object: { sha: string; type: string; url: string };
}

export interface GitHubTree {
  sha: string;
  tree: { path: string; mode: string; type: string; sha: string }[];
}

export interface GitHubBlob {
  sha: string;
  url: string;
}

export interface FileChange {
  path: string;
  content: string;
  action: 'create' | 'update' | 'delete';
}

export interface GitHubClientOptions {
  logger?: Logger;
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const RATE_LIMIT_WARN_THRESHOLD = 10;

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class GitHubClient {
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly logger: Logger;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly timeoutMs: number;

  constructor(
    token: string,
    owner: string,
    repo: string,
    branch = 'main',
    options: GitHubClientOptions = {},
  ) {
    this.token = token;
    this.owner = owner;
    this.repo = repo;
    this.branch = branch;
    this.logger = (options.logger ?? pino({ level: 'silent' })).child({ component: 'github-client' });
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  // -----------------------------------------------------------------------
  // Single-file operations (Contents API)
  // -----------------------------------------------------------------------

  async getFile(path: string): Promise<GitHubFile | null> {
    try {
      const raw = await this.requestWithRetry<Record<string, unknown>>(
        'GET', this.contentsPath(path), undefined, { ref: this.branch },
      );
      return this.toGitHubFile(raw);
    } catch (err) {
      if (err instanceof GitHubApiError && err.statusCode === 404) return null;
      throw err;
    }
  }

  async createOrUpdateFile(
    path: string,
    content: string,
    message: string,
    sha?: string,
  ): Promise<GitHubCommit> {
    const body: Record<string, unknown> = {
      message,
      content: this.encodeContent(content),
      branch: this.branch,
    };
    if (sha) body.sha = sha;

    const res = await this.requestWithRetry<{ commit: Record<string, unknown> }>(
      'PUT', this.contentsPath(path), body,
    );
    return this.toCommit(res.commit);
  }

  async deleteFile(
    path: string,
    message: string,
    sha: string,
  ): Promise<GitHubCommit> {
    const res = await this.requestWithRetry<{ commit: Record<string, unknown> }>(
      'DELETE', this.contentsPath(path), {
        message,
        sha,
        branch: this.branch,
      },
    );
    return this.toCommit(res.commit);
  }

  async listDirectory(path: string): Promise<GitHubFile[]> {
    const raw = await this.requestWithRetry<Record<string, unknown>[]>(
      'GET', this.contentsPath(path), undefined, { ref: this.branch },
    );

    if (!Array.isArray(raw)) {
      this.logger.warn({ path }, 'Expected directory listing but got single file');
      return [];
    }
    return raw.map((item) => this.toGitHubFile(item));
  }

  // -----------------------------------------------------------------------
  // Multi-file atomic commits (Git Data API)
  // -----------------------------------------------------------------------

  async createAtomicCommit(
    files: FileChange[],
    message: string,
  ): Promise<GitHubCommit> {
    // Step 1: Get latest commit SHA from branch ref
    const ref = await this.requestWithRetry<GitHubRef>(
      'GET', `/repos/${this.owner}/${this.repo}/git/ref/heads/${this.branch}`,
    );
    const latestCommitSha = ref.object.sha;

    // Step 2: Get the tree SHA from that commit
    const commit = await this.requestWithRetry<{ sha: string; tree: { sha: string } }>(
      'GET', `/repos/${this.owner}/${this.repo}/git/commits/${latestCommitSha}`,
    );
    const baseTreeSha = commit.tree.sha;

    // Step 3: Create blobs for each non-delete file
    const treeEntries: { path: string; mode: string; type: string; sha: string | null }[] = [];

    for (const file of files) {
      if (file.action === 'delete') {
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: null,
        });
      } else {
        const blob = await this.requestWithRetry<GitHubBlob>(
          'POST', `/repos/${this.owner}/${this.repo}/git/blobs`, {
            content: this.encodeContent(file.content),
            encoding: 'base64',
          },
        );
        treeEntries.push({
          path: file.path,
          mode: '100644',
          type: 'blob',
          sha: blob.sha,
        });
      }
    }

    // Step 4: Create new tree
    const newTree = await this.requestWithRetry<GitHubTree>(
      'POST', `/repos/${this.owner}/${this.repo}/git/trees`, {
        base_tree: baseTreeSha,
        tree: treeEntries,
      },
    );

    // Step 5: Create commit
    const newCommit = await this.requestWithRetry<{
      sha: string;
      message: string;
      author: Record<string, unknown>;
      html_url?: string;
    }>(
      'POST', `/repos/${this.owner}/${this.repo}/git/commits`, {
        message,
        tree: newTree.sha,
        parents: [latestCommitSha],
      },
    );

    // Step 6: Update branch ref to point to new commit
    await this.requestWithRetry(
      'PATCH', `/repos/${this.owner}/${this.repo}/git/refs/heads/${this.branch}`, {
        sha: newCommit.sha,
      },
    );

    return {
      sha: newCommit.sha,
      message: newCommit.message,
      author: {
        name: this.str(newCommit.author?.name),
        email: this.str(newCommit.author?.email),
        date: this.str(newCommit.author?.date),
      },
      url: this.str(newCommit.html_url),
    };
  }

  // -----------------------------------------------------------------------
  // History
  // -----------------------------------------------------------------------

  async getCommitHistory(path?: string, page = 1): Promise<GitHubCommit[]> {
    const query: Record<string, string> = {
      sha: this.branch,
      per_page: '30',
      page: String(page),
    };
    if (path) query.path = path;

    const raw = await this.requestWithRetry<Record<string, unknown>[]>(
      'GET', `/repos/${this.owner}/${this.repo}/commits`, undefined, query,
    );

    if (!Array.isArray(raw)) {
      this.logger.warn('Expected commit array from history');
      return [];
    }
    return raw.map((item) => {
      const c = item.commit as Record<string, unknown> | undefined;
      const author = c?.author as Record<string, unknown> | undefined;
      return {
        sha: this.str(item.sha),
        message: this.str(c?.message),
        author: {
          name: this.str(author?.name),
          email: this.str(author?.email),
          date: this.str(author?.date),
        },
        url: this.str(item.html_url),
      };
    });
  }

  async getFileAtCommit(path: string, commitSha: string): Promise<string> {
    const raw = await this.requestWithRetry<Record<string, unknown>>(
      'GET', this.contentsPath(path), undefined, { ref: commitSha },
    );
    const encoded = this.str(raw.content).replace(/\n/g, '');
    return this.decodeContent(encoded);
  }

  // -----------------------------------------------------------------------
  // Repo management
  // -----------------------------------------------------------------------

  async ensureRepoExists(): Promise<boolean> {
    try {
      await this.request('GET', `/repos/${this.owner}/${this.repo}`);
      return true;
    } catch (err) {
      if (err instanceof GitHubApiError && err.statusCode === 404) {
        this.logger.info({ owner: this.owner, repo: this.repo }, 'Repo not found, creating');
        await this.requestWithRetry('POST', '/user/repos', {
          name: this.repo,
          private: true,
          auto_init: true,
        });
        return true;
      }
      throw err;
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.request('GET', `/repos/${this.owner}/${this.repo}`);
      return true;
    } catch {
      return false;
    }
  }

  // -----------------------------------------------------------------------
  // HTTP internals
  // -----------------------------------------------------------------------

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ): Promise<T> {
    const url = this.buildUrl(path, query);
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${this.token}`,
      'Accept': 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const start = performance.now();
    this.logger.debug({ method, path }, 'GitHub API request');

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const elapsed = (performance.now() - start).toFixed(0);
      this.logger.debug({ method, path, elapsed_ms: elapsed }, 'GitHub API network error');
      throw err;
    }

    const elapsed = (performance.now() - start).toFixed(0);
    this.logger.debug({ method, path, status: res.status, elapsed_ms: elapsed }, 'GitHub API response');

    this.checkRateLimit(res);

    if (!res.ok) {
      let responseBody: unknown;
      try {
        responseBody = await res.json();
      } catch {
        responseBody = await res.text().catch(() => undefined);
      }

      throw new GitHubApiError(
        `GitHub API ${method} ${path} returned ${res.status}`,
        res.status,
        responseBody,
      );
    }

    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  private async requestWithRetry<T>(
    method: string,
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        return await this.request<T>(method, path, body, query);
      } catch (err) {
        lastError = err;

        if (!this.isRetryable(err) || attempt === this.maxAttempts) {
          throw err;
        }

        const delay = this.getRetryDelay(err, attempt);
        this.logger.warn(
          { method, path, attempt, maxAttempts: this.maxAttempts, delay_ms: delay },
          'Retrying GitHub API request',
        );
        await this.sleep(delay);
      }
    }

    throw lastError;
  }

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  private contentsPath(filePath: string): string {
    const clean = filePath.replace(/^\/+/, '');
    return `/repos/${this.owner}/${this.repo}/contents/${clean}`;
  }

  private buildUrl(path: string, query?: Record<string, string>): string {
    const full = `${GITHUB_API_BASE}${path}`;
    const parsed = new URL(full);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        parsed.searchParams.set(k, v);
      }
    }
    return parsed.toString();
  }

  private checkRateLimit(res: Response): void {
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining !== null) {
      const value = parseInt(remaining, 10);
      if (!isNaN(value) && value < RATE_LIMIT_WARN_THRESHOLD) {
        const reset = res.headers.get('x-ratelimit-reset');
        this.logger.warn(
          { remaining: value, reset },
          'GitHub API rate limit running low',
        );
      }
    }
  }

  private isRetryable(err: unknown): boolean {
    if (err instanceof TypeError) return true;
    if (err instanceof DOMException && err.name === 'TimeoutError') return true;
    if (err instanceof GitHubApiError && RETRYABLE_STATUS.has(err.statusCode)) return true;
    return false;
  }

  private getRetryDelay(err: unknown, attempt: number): number {
    if (err instanceof GitHubApiError && err.statusCode === 429) {
      const body = err.responseBody as Record<string, unknown> | undefined;
      const retryAfter = body?.retryAfter;
      if (typeof retryAfter === 'number' && retryAfter > 0) {
        return retryAfter * 1_000;
      }
    }
    return this.baseDelayMs * Math.pow(2, attempt - 1);
  }

  /** Safely coerce an unknown API field to string. */
  private str(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  private encodeContent(text: string): string {
    return Buffer.from(text, 'utf-8').toString('base64');
  }

  private decodeContent(base64: string): string {
    return Buffer.from(base64, 'base64').toString('utf-8');
  }

  private toGitHubFile(raw: Record<string, unknown>): GitHubFile {
    const encoded = this.str(raw.content).replace(/\n/g, '');
    return {
      name: this.str(raw.name),
      path: this.str(raw.path),
      sha: this.str(raw.sha),
      content: raw.content ? this.decodeContent(encoded) : '',
      size: Number(raw.size ?? 0),
      type: raw.type === 'dir' ? 'dir' : 'file',
    };
  }

  private toCommit(raw: Record<string, unknown>): GitHubCommit {
    const author = raw.author as Record<string, unknown> | undefined;
    return {
      sha: this.str(raw.sha),
      message: this.str(raw.message),
      author: {
        name: this.str(author?.name),
        email: this.str(author?.email),
        date: this.str(author?.date),
      },
      url: this.str(raw.html_url ?? raw.url),
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
