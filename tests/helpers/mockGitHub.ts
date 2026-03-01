/**
 * Express-based mock GitHub API server for integration tests.
 * Implements Contents API + Git Data API with in-memory state.
 */
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call */
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import express, { type Express } from 'express';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface StoredFile {
  name: string;
  path: string;
  sha: string;
  content: string; // raw text (not base64)
  size: number;
}

interface StoredCommit {
  sha: string;
  message: string;
  author: { name: string; email: string; date: string };
  treeSha: string;
  parentSha: string | null;
  files: string[]; // paths touched
}

export interface MockGitHubState {
  files: Map<string, StoredFile>;
  commits: StoredCommit[];
  headSha: string;
  treeSha: string;
  /** Inject error responses */
  errors: Map<string, { status: number; body: unknown }>;
  delays: Map<string, number>;
  requestLog: { method: string; path: string; body?: unknown }[];
}

export interface MockGitHubServer {
  app: Express;
  server: http.Server;
  url: string;
  state: MockGitHubState;
  close: () => Promise<void>;
  reset: () => void;
}

// ---------------------------------------------------------------------------
// Body interfaces
// ---------------------------------------------------------------------------

interface ContentsBody {
  content: string;
  message: string;
  sha?: string;
  branch?: string;
}

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string | null;
}

interface TreeBody {
  base_tree: string;
  tree: TreeEntry[];
}

interface CommitBody {
  message: string;
  tree: string;
  parents: string[];
}

interface RefBody {
  sha: string;
}

interface RepoBody {
  name: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function computeSha(content: string): string {
  return createHash('sha1').update(content).digest('hex').slice(0, 7);
}

function toBase64(text: string): string {
  return Buffer.from(text, 'utf-8').toString('base64');
}

function fromBase64(encoded: string): string {
  return Buffer.from(encoded, 'base64').toString('utf-8');
}

function commitAuthor() {
  return { name: 'n8n-propack', email: 'propack@test.com', date: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export async function createMockGitHubServer(
  owner = 'test-owner',
  repo = 'test-repo',
): Promise<MockGitHubServer> {
  const initialCommitSha = randomUUID().replace(/-/g, '').slice(0, 40);
  const initialTreeSha = randomUUID().replace(/-/g, '').slice(0, 40);

  const state: MockGitHubState = {
    files: new Map(),
    commits: [{
      sha: initialCommitSha,
      message: 'Initial commit',
      author: { name: 'test', email: 'test@example.com', date: new Date().toISOString() },
      treeSha: initialTreeSha,
      parentSha: null,
      files: [],
    }],
    headSha: initialCommitSha,
    treeSha: initialTreeSha,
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

  const repoBase = `/repos/${owner}/${repo}`;

  // --- Repo info ---
  app.get(repoBase, (_req, res) => {
    res.json({ full_name: `${owner}/${repo}`, default_branch: 'main' });
  });

  // --- Contents API ---
  app.get(`${repoBase}/contents/:path(*)`, (req, res) => {
    const filePath = req.params.path;

    // Check for directory listing
    const dirFiles: StoredFile[] = [];
    for (const [p, f] of state.files) {
      const dir = p.substring(0, p.lastIndexOf('/'));
      if (dir === filePath || p.startsWith(filePath + '/')) {
        const remaining = p.slice(filePath.length + 1);
        if (!remaining.includes('/')) {
          dirFiles.push(f);
        }
      }
    }

    if (dirFiles.length > 0) {
      res.json(dirFiles.map((f) => ({
        name: f.name,
        path: f.path,
        sha: f.sha,
        size: f.size,
        type: 'file',
      })));
      return;
    }

    // Single file
    const file = state.files.get(filePath);
    if (!file) {
      res.status(404).json({ message: 'Not Found' });
      return;
    }

    res.json({
      name: file.name,
      path: file.path,
      sha: file.sha,
      content: toBase64(file.content),
      size: file.size,
      type: 'file',
      encoding: 'base64',
    });
  });

  app.put(`${repoBase}/contents/:path(*)`, (req, res) => {
    const filePath = req.params.path;
    const body = req.body as ContentsBody;
    const content = fromBase64(body.content);
    const parts = filePath.split('/');
    const name = parts[parts.length - 1] ?? filePath;
    const sha = computeSha(content + String(Date.now()));

    state.files.set(filePath, {
      name,
      path: filePath,
      sha,
      content,
      size: Buffer.byteLength(content),
    });

    const commitSha = randomUUID().replace(/-/g, '').slice(0, 40);
    const author = commitAuthor();
    state.commits.push({
      sha: commitSha,
      message: body.message,
      author,
      treeSha: state.treeSha,
      parentSha: state.headSha,
      files: [filePath],
    });
    state.headSha = commitSha;

    res.status(200).json({
      content: { name, path: filePath, sha },
      commit: {
        sha: commitSha,
        message: body.message,
        author,
        html_url: `https://github.com/${owner}/${repo}/commit/${commitSha}`,
      },
    });
  });

  app.delete(`${repoBase}/contents/:path(*)`, (req, res) => {
    const filePath = req.params.path;
    const body = req.body as ContentsBody;
    state.files.delete(filePath);

    const commitSha = randomUUID().replace(/-/g, '').slice(0, 40);
    const author = commitAuthor();
    state.commits.push({
      sha: commitSha,
      message: body.message,
      author,
      treeSha: state.treeSha,
      parentSha: state.headSha,
      files: [filePath],
    });
    state.headSha = commitSha;

    res.json({
      commit: {
        sha: commitSha,
        message: body.message,
        author,
      },
    });
  });

  // --- Git Data API ---
  app.get(`${repoBase}/git/ref/heads/:branch`, (_req, res) => {
    res.json({
      ref: 'refs/heads/main',
      object: { sha: state.headSha, type: 'commit', url: '' },
    });
  });

  app.get(`${repoBase}/git/commits/:sha`, (req, res) => {
    const commit = state.commits.find((c) => c.sha === req.params.sha);
    if (!commit) {
      res.status(404).json({ message: 'Not Found' });
      return;
    }
    res.json({
      sha: commit.sha,
      tree: { sha: commit.treeSha },
      message: commit.message,
      author: commit.author,
    });
  });

  app.post(`${repoBase}/git/blobs`, (req, res) => {
    const body = req.body as { content: string; encoding: string };
    const sha = computeSha(body.content);
    res.status(201).json({ sha, url: '' });
  });

  app.post(`${repoBase}/git/trees`, (req, res) => {
    const newTreeSha = randomUUID().replace(/-/g, '').slice(0, 40);
    const body = req.body as TreeBody;
    const entries: TreeEntry[] = body.tree ?? [];

    // Apply tree entries to state
    for (const entry of entries) {
      if (entry.sha === null) {
        state.files.delete(entry.path);
      }
    }

    state.treeSha = newTreeSha;
    res.status(201).json({
      sha: newTreeSha,
      tree: entries,
    });
  });

  app.post(`${repoBase}/git/commits`, (req, res) => {
    const body = req.body as CommitBody;
    const newCommitSha = randomUUID().replace(/-/g, '').slice(0, 40);
    const author = commitAuthor();

    state.commits.push({
      sha: newCommitSha,
      message: body.message,
      author,
      treeSha: body.tree,
      parentSha: body.parents?.[0] ?? null,
      files: [],
    });

    res.status(201).json({
      sha: newCommitSha,
      message: body.message,
      author,
      html_url: `https://github.com/${owner}/${repo}/commit/${newCommitSha}`,
    });
  });

  app.patch(`${repoBase}/git/refs/heads/:branch`, (req, res) => {
    const body = req.body as RefBody;
    state.headSha = body.sha;
    res.json({
      ref: 'refs/heads/main',
      object: { sha: state.headSha, type: 'commit', url: '' },
    });
  });

  // --- Commit history ---
  app.get(`${repoBase}/commits`, (req, res) => {
    const filePath = req.query.path as string | undefined;
    let commits = [...state.commits].reverse();
    if (filePath) {
      commits = commits.filter((c) => c.files.includes(filePath));
    }
    res.json(commits.map((c) => ({
      sha: c.sha,
      commit: {
        message: c.message,
        author: c.author,
      },
      html_url: `https://github.com/${owner}/${repo}/commit/${c.sha}`,
    })));
  });

  // --- Create repo ---
  app.post('/user/repos', (req, res) => {
    const body = req.body as RepoBody;
    res.status(201).json({
      full_name: `${owner}/${body.name}`,
      default_branch: 'main',
    });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;

  return {
    app,
    server,
    url,
    state,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
    reset: () => {
      state.files.clear();
      state.commits.length = 1; // keep initial commit
      state.headSha = initialCommitSha;
      state.treeSha = initialTreeSha;
      state.errors.clear();
      state.delays.clear();
      state.requestLog.length = 0;
    },
  };
}
