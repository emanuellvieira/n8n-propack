import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { N8nClient } from '../../src/n8n/client.js';
import { N8nApiError } from '../../src/core/errors.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const BASE_URL = 'http://n8n:5678/api/v1';
const API_KEY = 'test-api-key';

function makeClient() {
  return new N8nClient(BASE_URL, API_KEY, { baseDelayMs: 0 });
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeWorkflow(overrides: Record<string, unknown> = {}) {
  return {
    id: '1',
    name: 'Test Workflow',
    active: false,
    nodes: [],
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

function makeExecution(overrides: Record<string, unknown> = {}) {
  return {
    id: '100',
    finished: true,
    mode: 'manual',
    startedAt: '2025-01-01T00:00:00.000Z',
    stoppedAt: '2025-01-01T00:00:01.000Z',
    workflowId: '1',
    status: 'success',
    ...overrides,
  };
}

function makeTag(overrides: Record<string, unknown> = {}) {
  return {
    id: '10',
    name: 'production',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

let mockFetch: Mock;

beforeEach(() => {
  mockFetch = vi.fn();
  vi.stubGlobal('fetch', mockFetch);
});

/** Extract the RequestInit passed to the nth fetch call. */
function fetchOptions(callIndex = 0): RequestInit {
  return mockFetch.mock.calls[callIndex][1] as RequestInit;
}

// ---------------------------------------------------------------------------
// Constructor
// ---------------------------------------------------------------------------

describe('N8nClient constructor', () => {
  it('strips trailing slashes from baseUrl', () => {
    const client = new N8nClient('http://n8n:5678/api/v1///', API_KEY);
    // Verify by making a call and inspecting the URL fetch was called with
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [] }));
    void client.getTags();
    const calledUrl = mockFetch.mock.calls[0]?.[0] as string;
    expect(calledUrl).toMatch(/^http:\/\/n8n:5678\/api\/v1\/tags/);
    expect(calledUrl).not.toContain('///');
  });
});

// ---------------------------------------------------------------------------
// getWorkflows
// ---------------------------------------------------------------------------

describe('getWorkflows', () => {
  it('returns workflows from a single page', async () => {
    const wf = makeWorkflow();
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [wf], nextCursor: undefined }));

    const client = makeClient();
    const result = await client.getWorkflows();

    expect(result).toEqual([wf]);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const calledUrl = String(mockFetch.mock.calls[0][0]);
    expect(calledUrl).toContain('/workflows');
    expect(calledUrl).toContain('limit=100');
  });

  it('paginates through multiple pages', async () => {
    const wf1 = makeWorkflow({ id: '1' });
    const wf2 = makeWorkflow({ id: '2' });
    const wf3 = makeWorkflow({ id: '3' });

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: [wf1, wf2], nextCursor: 'cursor-abc' }))
      .mockResolvedValueOnce(jsonResponse({ data: [wf3], nextCursor: undefined }));

    const client = makeClient();
    const result = await client.getWorkflows();

    expect(result).toHaveLength(3);
    expect(result.map((w) => w.id)).toEqual(['1', '2', '3']);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const secondUrl = String(mockFetch.mock.calls[1][0]);
    expect(secondUrl).toContain('cursor=cursor-abc');
  });

  it('returns empty array when no workflows exist', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [] }));

    const client = makeClient();
    const result = await client.getWorkflows();

    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// getWorkflow
// ---------------------------------------------------------------------------

describe('getWorkflow', () => {
  it('returns a single workflow by id', async () => {
    const wf = makeWorkflow({ id: '42' });
    mockFetch.mockResolvedValueOnce(jsonResponse(wf));

    const client = makeClient();
    const result = await client.getWorkflow('42');

    expect(result).toEqual(wf);
    const calledUrl = String(mockFetch.mock.calls[0][0]);
    expect(calledUrl).toContain('/workflows/42');
  });

  it('throws N8nApiError on 404', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404));

    const client = makeClient();
    await expect(client.getWorkflow('999')).rejects.toThrow(N8nApiError);
  });
});

// ---------------------------------------------------------------------------
// createWorkflow
// ---------------------------------------------------------------------------

describe('createWorkflow', () => {
  it('sends POST and returns the created workflow', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id: _id, ...withoutId } = makeWorkflow();
    const created = makeWorkflow({ id: '99' });

    mockFetch.mockResolvedValueOnce(jsonResponse(created));

    const client = makeClient();
    const result = await client.createWorkflow(withoutId);

    expect(result).toEqual(created);
    const opts = fetchOptions();
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body as string)).toMatchObject({ name: 'Test Workflow' });
  });
});

// ---------------------------------------------------------------------------
// updateWorkflow
// ---------------------------------------------------------------------------

describe('updateWorkflow', () => {
  it('sends PATCH and returns the updated workflow', async () => {
    const updated = makeWorkflow({ id: '1', name: 'Renamed' });
    mockFetch.mockResolvedValueOnce(jsonResponse(updated));

    const client = makeClient();
    const result = await client.updateWorkflow('1', { name: 'Renamed' });

    expect(result.name).toBe('Renamed');
    const opts = fetchOptions();
    expect(opts.method).toBe('PATCH');
  });
});

// ---------------------------------------------------------------------------
// activateWorkflow / deactivateWorkflow
// ---------------------------------------------------------------------------

describe('activateWorkflow', () => {
  it('sends PATCH with { active: true }', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeWorkflow({ active: true })));

    const client = makeClient();
    await client.activateWorkflow('1');

    const opts = fetchOptions();
    expect(opts.method).toBe('PATCH');
    expect(JSON.parse(opts.body as string)).toEqual({ active: true });
  });
});

describe('deactivateWorkflow', () => {
  it('sends PATCH with { active: false }', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeWorkflow({ active: false })));

    const client = makeClient();
    await client.deactivateWorkflow('1');

    const opts = fetchOptions();
    expect(JSON.parse(opts.body as string)).toEqual({ active: false });
  });
});

// ---------------------------------------------------------------------------
// getExecutions
// ---------------------------------------------------------------------------

describe('getExecutions', () => {
  it('returns executions with filters', async () => {
    const exec = makeExecution();
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [exec] }));

    const client = makeClient();
    const result = await client.getExecutions({ workflowId: '1', status: 'success' });

    expect(result).toEqual([exec]);
    const calledUrl = String(mockFetch.mock.calls[0][0]);
    expect(calledUrl).toContain('workflowId=1');
    expect(calledUrl).toContain('status=success');
  });

  it('paginates executions', async () => {
    const e1 = makeExecution({ id: '100' });
    const e2 = makeExecution({ id: '101' });

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: [e1], nextCursor: 'next' }))
      .mockResolvedValueOnce(jsonResponse({ data: [e2] }));

    const client = makeClient();
    const result = await client.getExecutions();

    expect(result).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// getTags
// ---------------------------------------------------------------------------

describe('getTags', () => {
  it('returns tags', async () => {
    const tag = makeTag();
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: [tag] }));

    const client = makeClient();
    const result = await client.getTags();

    expect(result).toEqual([tag]);
  });
});

// ---------------------------------------------------------------------------
// healthCheck
// ---------------------------------------------------------------------------

describe('healthCheck', () => {
  it('returns true when n8n is healthy', async () => {
    mockFetch.mockResolvedValueOnce(new Response('', { status: 200 }));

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
// Error handling
// ---------------------------------------------------------------------------

describe('error handling', () => {
  it('throws N8nApiError with status and body on 401', async () => {
    const body = { message: 'Invalid API key' };
    mockFetch.mockResolvedValueOnce(jsonResponse(body, 401));

    const client = makeClient();
    try {
      await client.getWorkflow('1');
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(N8nApiError);
      const apiErr = err as N8nApiError;
      expect(apiErr.statusCode).toBe(401);
      expect(apiErr.responseBody).toEqual(body);
    }
  });

  it('throws N8nApiError on 404', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404));

    const client = makeClient();
    try {
      await client.getWorkflow('missing');
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(N8nApiError);
      expect((err as N8nApiError).statusCode).toBe(404);
    }
  });

  it('throws on network error after retries exhausted', async () => {
    mockFetch
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(new TypeError('fetch failed'));

    const client = makeClient();
    await expect(client.getWorkflow('1')).rejects.toThrow(TypeError);
  });

  it('sets X-N8N-API-KEY header on all requests', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeWorkflow()));

    const client = makeClient();
    await client.getWorkflow('1');

    const opts = fetchOptions();
    const headers = opts.headers as Record<string, string>;
    expect(headers['X-N8N-API-KEY']).toBe(API_KEY);
  });

  it('uses AbortSignal.timeout for request timeout', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(makeWorkflow()));

    const client = makeClient();
    await client.getWorkflow('1');

    const opts = fetchOptions();
    expect(opts.signal).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Retry behavior
// ---------------------------------------------------------------------------

describe('retry behavior', () => {
  it('retries on 500 and succeeds on second attempt', async () => {
    const wf = makeWorkflow();

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Internal error' }, 500))
      .mockResolvedValueOnce(jsonResponse(wf));

    const client = makeClient();
    const result = await client.getWorkflow('1');

    expect(result).toEqual(wf);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('retries on 503 and succeeds on third attempt', async () => {
    const wf = makeWorkflow();

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Unavailable' }, 503))
      .mockResolvedValueOnce(jsonResponse({ message: 'Unavailable' }, 503))
      .mockResolvedValueOnce(jsonResponse(wf));

    const client = makeClient();
    const result = await client.getWorkflow('1');

    expect(result).toEqual(wf);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('retries on network error (TypeError)', async () => {
    const wf = makeWorkflow();

    mockFetch
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse(wf));

    const client = makeClient();
    const result = await client.getWorkflow('1');

    expect(result).toEqual(wf);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on 400 (client error)', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Bad request' }, 400));

    const client = makeClient();
    await expect(client.getWorkflow('1')).rejects.toThrow(N8nApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on 401', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401));

    const client = makeClient();
    await expect(client.getWorkflow('1')).rejects.toThrow(N8nApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry on 404', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ message: 'Not found' }, 404));

    const client = makeClient();
    await expect(client.getWorkflow('1')).rejects.toThrow(N8nApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('retries on 429 (rate limit)', async () => {
    const wf = makeWorkflow();

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Rate limited' }, 429))
      .mockResolvedValueOnce(jsonResponse(wf));

    const client = makeClient();
    const result = await client.getWorkflow('1');

    expect(result).toEqual(wf);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('exhausts retries and throws the last error', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500))
      .mockResolvedValueOnce(jsonResponse({ message: 'Error' }, 500));

    const client = makeClient();
    try {
      await client.getWorkflow('1');
      expect.fail('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(N8nApiError);
      expect((err as N8nApiError).statusCode).toBe(500);
    }
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
