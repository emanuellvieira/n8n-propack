import { Buffer } from 'node:buffer';
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { GitHubClient } from '../../src/github/client.js';
import { GitHubApiError } from '../../src/core/errors.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TOKEN = 'ghp_test-token';
const OWNER = 'test-owner';
const REPO = 'test-repo';
const BRANCH = 'main';

function makeClient() {
  return new GitHubClient(TOKEN, OWNER, REPO, BRANCH, { baseDelayMs: 0 });
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function encode(text: string): string {
  return Buffer.from(text, 'utf-8').toString('base64');
}

function makeFileResponse(overrides: Record<string, unknown> = {}) {
  return {
    name: 'workflow.json',
    path: 'workflows/workflow.json',
    sha: 'abc123',
    content: encode('{"hello":"world"}') + '\n', // GitHub adds newlines in base64
    size: 17,
    type: 'file',
    ...overrides,
  };
}

function makeCommitResponse(overrides: Record<string, unknown> = {}) {
  return {
    sha: 'commit-sha-123',
    message: 'test commit',
    author: { name: 'Test User', email: 'test@example.com', date: '2025-01-01T00:00:00Z' },
    html_url: 'https://github.com/test-owner/test-repo/commit/commit-sha-123',
    ...overrides,
  };
}

let mockFetch: Mock;

beforeEach(() => {
  mockFetch = vi.fn();
  vi.stubGlobal('fetch', mockFetch);
});

function fetchOptions(callIndex = 0): RequestInit {
  return mockFetch.mock.calls[callIndex][1] as RequestInit;
}

function fetchUrl(callIndex = 0): string {
  return String(mockFetch.mock.calls[callIndex][0]);
}

// ---------------------------------------------------------------------------
// Auth header
// ---------------------------------------------------------------------------

describe('auth header', () => {
  it('sends Authorization: Bearer token on every request', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 1 }));

    const client = makeClient();
    await client.healthCheck();

    const headers = fetchOptions().headers as Record<string, string>;
    expect(headers['Authorization']).toBe(`Bearer ${TOKEN}`);
    expect(headers['Accept']).toBe('application/vnd.github.v3+json');
  });
});

// ---------------------------------------------------------------------------
// getFile
// ---------------------------------------------------------------------------

describe('getFile', () => {
  it('returns file with decoded content', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeFileResponse()));

    const client = makeClient();
    const file = await client.getFile('workflows/workflow.json');

    expect(file).not.toBeNull();
    expect(file!.name).toBe('workflow.json');
    expect(file!.content).toBe('{"hello":"world"}');
    expect(file!.sha).toBe('abc123');
    expect(fetchUrl()).toContain('/repos/test-owner/test-repo/contents/workflows/workflow.json');
    expect(fetchUrl()).toContain('ref=main');
  });

  it('returns null on 404', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404));

    const client = makeClient();
    const file = await client.getFile('missing.txt');

    expect(file).toBeNull();
  });

  it('strips leading slashes from path', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeFileResponse()));

    const client = makeClient();
    await client.getFile('/workflows/workflow.json');

    expect(fetchUrl()).toContain('/contents/workflows/workflow.json');
    expect(fetchUrl()).not.toContain('/contents//');
  });
});

// ---------------------------------------------------------------------------
// createOrUpdateFile
// ---------------------------------------------------------------------------

describe('createOrUpdateFile', () => {
  it('creates a new file with base64 content', async () => {
    const commitRes = makeCommitResponse();
    mockFetch.mockResolvedValueOnce(jsonResponse({ commit: commitRes }));

    const client = makeClient();
    const result = await client.createOrUpdateFile(
      'workflows/new.json', '{"new":true}', 'Add new workflow',
    );

    expect(result.sha).toBe('commit-sha-123');
    const opts = fetchOptions();
    expect(opts.method).toBe('PUT');
    const body = JSON.parse(opts.body as string) as Record<string, unknown>;
    expect(body.message).toBe('Add new workflow');
    expect(body.content).toBe(encode('{"new":true}'));
    expect(body.branch).toBe('main');
    expect(body.sha).toBeUndefined();
  });

  it('updates an existing file with sha', async () => {
    const commitRes = makeCommitResponse();
    mockFetch.mockResolvedValueOnce(jsonResponse({ commit: commitRes }));

    const client = makeClient();
    await client.createOrUpdateFile(
      'workflows/existing.json', '{"updated":true}', 'Update workflow', 'old-sha',
    );

    const body = JSON.parse(fetchOptions().body as string) as Record<string, unknown>;
    expect(body.sha).toBe('old-sha');
  });
});

// ---------------------------------------------------------------------------
// deleteFile
// ---------------------------------------------------------------------------

describe('deleteFile', () => {
  it('sends DELETE with sha and message', async () => {
    const commitRes = makeCommitResponse();
    mockFetch.mockResolvedValueOnce(jsonResponse({ commit: commitRes }));

    const client = makeClient();
    const result = await client.deleteFile(
      'workflows/old.json', 'Remove old workflow', 'del-sha',
    );

    expect(result.sha).toBe('commit-sha-123');
    const opts = fetchOptions();
    expect(opts.method).toBe('DELETE');
    const body = JSON.parse(opts.body as string) as Record<string, unknown>;
    expect(body.sha).toBe('del-sha');
    expect(body.message).toBe('Remove old workflow');
  });
});

// ---------------------------------------------------------------------------
// listDirectory
// ---------------------------------------------------------------------------

describe('listDirectory', () => {
  it('returns array of files', async () => {
    const files = [
      makeFileResponse({ name: 'a.json', path: 'workflows/a.json' }),
      makeFileResponse({ name: 'b.json', path: 'workflows/b.json' }),
    ];
    mockFetch.mockResolvedValueOnce(jsonResponse(files));

    const client = makeClient();
    const result = await client.listDirectory('workflows');

    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('a.json');
    expect(result[1].name).toBe('b.json');
  });
});

// ---------------------------------------------------------------------------
// createAtomicCommit
// ---------------------------------------------------------------------------

describe('createAtomicCommit', () => {
  it('performs all 6 steps for a create + delete commit', async () => {
    // Step 1: GET ref
    mockFetch.mockResolvedValueOnce(jsonResponse({
      ref: 'refs/heads/main',
      object: { sha: 'ref-commit-sha', type: 'commit', url: '' },
    }));

    // Step 2: GET commit → tree
    mockFetch.mockResolvedValueOnce(jsonResponse({
      sha: 'ref-commit-sha',
      tree: { sha: 'base-tree-sha' },
    }));

    // Step 3: POST blob (only for the "create" file, not the "delete")
    mockFetch.mockResolvedValueOnce(jsonResponse({
      sha: 'new-blob-sha',
      url: 'https://api.github.com/repos/test-owner/test-repo/git/blobs/new-blob-sha',
    }));

    // Step 4: POST tree
    mockFetch.mockResolvedValueOnce(jsonResponse({
      sha: 'new-tree-sha',
      tree: [],
    }));

    // Step 5: POST commit
    mockFetch.mockResolvedValueOnce(jsonResponse({
      sha: 'new-commit-sha',
      message: 'Sync workflows',
      author: { name: 'Bot', email: 'bot@test.com', date: '2025-01-01T00:00:00Z' },
      html_url: 'https://github.com/test-owner/test-repo/commit/new-commit-sha',
    }));

    // Step 6: PATCH ref
    mockFetch.mockResolvedValueOnce(jsonResponse({
      ref: 'refs/heads/main',
      object: { sha: 'new-commit-sha' },
    }));

    const client = makeClient();
    const result = await client.createAtomicCommit([
      { path: 'workflows/new.json', content: '{}', action: 'create' },
      { path: 'workflows/old.json', content: '', action: 'delete' },
    ], 'Sync workflows');

    expect(result.sha).toBe('new-commit-sha');
    expect(result.message).toBe('Sync workflows');
    expect(mockFetch).toHaveBeenCalledTimes(6);

    // Verify step 1: GET ref
    expect(fetchUrl(0)).toContain('/git/ref/heads/main');

    // Verify step 2: GET commit
    expect(fetchUrl(1)).toContain('/git/commits/ref-commit-sha');

    // Verify step 3: POST blob (only for create, not delete)
    expect(fetchOptions(2).method).toBe('POST');
    expect(fetchUrl(2)).toContain('/git/blobs');
    const blobBody = JSON.parse(fetchOptions(2).body as string) as Record<string, unknown>;
    expect(blobBody.encoding).toBe('base64');

    // Verify step 4: POST tree
    expect(fetchOptions(3).method).toBe('POST');
    expect(fetchUrl(3)).toContain('/git/trees');
    const treeBody = JSON.parse(fetchOptions(3).body as string) as Record<string, unknown>;
    expect(treeBody.base_tree).toBe('base-tree-sha');
    const treeEntries = treeBody.tree as { path: string; sha: string | null }[];
    expect(treeEntries).toHaveLength(2);
    expect(treeEntries[0].sha).toBe('new-blob-sha'); // create
    expect(treeEntries[1].sha).toBeNull(); // delete

    // Verify step 5: POST commit
    expect(fetchOptions(4).method).toBe('POST');
    const commitBody = JSON.parse(fetchOptions(4).body as string) as Record<string, unknown>;
    expect(commitBody.tree).toBe('new-tree-sha');
    expect(commitBody.parents).toEqual(['ref-commit-sha']);

    // Verify step 6: PATCH ref
    expect(fetchOptions(5).method).toBe('PATCH');
    const refBody = JSON.parse(fetchOptions(5).body as string) as Record<string, unknown>;
    expect(refBody.sha).toBe('new-commit-sha');
  });
});

// ---------------------------------------------------------------------------
// getCommitHistory
// ---------------------------------------------------------------------------

describe('getCommitHistory', () => {
  it('returns commits with path filter', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse([
      {
        sha: 'c1',
        commit: {
          message: 'First commit',
          author: { name: 'A', email: 'a@test.com', date: '2025-01-01T00:00:00Z' },
        },
        html_url: 'https://github.com/test/repo/commit/c1',
      },
    ]));

    const client = makeClient();
    const commits = await client.getCommitHistory('workflows/', 2);

    expect(commits).toHaveLength(1);
    expect(commits[0].sha).toBe('c1');
    expect(commits[0].message).toBe('First commit');
    expect(fetchUrl()).toContain('path=workflows');
    expect(fetchUrl()).toContain('page=2');
  });
});

// ---------------------------------------------------------------------------
// getFileAtCommit
// ---------------------------------------------------------------------------

describe('getFileAtCommit', () => {
  it('fetches file content at a specific commit', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(
      makeFileResponse({ content: encode('old content') }),
    ));

    const client = makeClient();
    const content = await client.getFileAtCommit('workflows/wf.json', 'abc123');

    expect(content).toBe('old content');
    expect(fetchUrl()).toContain('ref=abc123');
  });
});

// ---------------------------------------------------------------------------
// ensureRepoExists
// ---------------------------------------------------------------------------

describe('ensureRepoExists', () => {
  it('returns true when repo already exists', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 1, full_name: 'test-owner/test-repo' }));

    const client = makeClient();
    expect(await client.ensureRepoExists()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('creates repo when missing and returns true', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ id: 2, full_name: 'test-owner/test-repo' }));

    const client = makeClient();
    expect(await client.ensureRepoExists()).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Second call creates the repo
    expect(fetchOptions(1).method).toBe('POST');
    expect(fetchUrl(1)).toContain('/user/repos');
    const body = JSON.parse(fetchOptions(1).body as string) as Record<string, unknown>;
    expect(body.name).toBe('test-repo');
    expect(body.private).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// healthCheck
// ---------------------------------------------------------------------------

describe('healthCheck', () => {
  it('returns true when GitHub is accessible', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ id: 1 }));

    const client = makeClient();
    expect(await client.healthCheck()).toBe(true);
  });

  it('returns false on error', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'error' }, 500));

    const client = makeClient();
    expect(await client.healthCheck()).toBe(false);
  });

  it('returns false on network error', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'));

    const client = makeClient();
    expect(await client.healthCheck()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Rate limit
// ---------------------------------------------------------------------------

describe('rate limit', () => {
  it('does not throw when rate limit is high', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(
      makeFileResponse(),
      200,
      { 'x-ratelimit-remaining': '4999' },
    ));

    const client = makeClient();
    const file = await client.getFile('test.json');
    expect(file).not.toBeNull();
  });

  it('continues working when rate limit is low (warns but does not block)', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(
      makeFileResponse(),
      200,
      { 'x-ratelimit-remaining': '5', 'x-ratelimit-reset': '1700000000' },
    ));

    const client = makeClient();
    const file = await client.getFile('test.json');
    expect(file).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('throws GitHubApiError with status and body on 401', async () => {
    const body = { message: 'Bad credentials' };
    mockFetch.mockResolvedValueOnce(jsonResponse(body, 401));

    const client = makeClient();
    try {
      await client.listDirectory('workflows');
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(GitHubApiError);
      const apiErr = err as GitHubApiError;
      expect(apiErr.statusCode).toBe(401);
      expect(apiErr.responseBody).toEqual(body);
    }
  });

  it('throws GitHubApiError on 500', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Server error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Server error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Server error' }, 500));

    const client = makeClient();
    await expect(client.listDirectory('workflows')).rejects.toThrow(GitHubApiError);
  });
});

// ---------------------------------------------------------------------------
// Retry behavior
// ---------------------------------------------------------------------------

describe('retry behavior', () => {
  it('retries on 500 and succeeds on second attempt', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'error' }, 500))
      .mockResolvedValueOnce(jsonResponse(makeFileResponse()));

    const client = makeClient();
    const file = await client.getFile('test.json');

    expect(file).not.toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on 401', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401));

    const client = makeClient();
    await expect(client.listDirectory('workflows')).rejects.toThrow(GitHubApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on 404 (except in getFile which catches it)', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404));

    const client = makeClient();
    await expect(client.listDirectory('missing')).rejects.toThrow(GitHubApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('retries on 429 (rate limit)', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Rate limited' }, 429))
      .mockResolvedValueOnce(jsonResponse(makeFileResponse()));

    const client = makeClient();
    const file = await client.getFile('test.json');

    expect(file).not.toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('exhausts retries and throws', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500));

    const client = makeClient();
    await expect(client.listDirectory('workflows')).rejects.toThrow(GitHubApiError);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
