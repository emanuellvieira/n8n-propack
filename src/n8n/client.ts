import pino from 'pino';
import type { Logger } from '../core/logger.js';
import { N8nApiError } from '../core/errors.js';

// ---------------------------------------------------------------------------
// Interfaces
// ---------------------------------------------------------------------------

export interface N8nWorkflow {
  id: string;
  name: string;
  active: boolean;
  nodes: unknown[];
  connections: Record<string, unknown>;
  settings: Record<string, unknown>;
  tags: N8nTag[];
  staticData: unknown;
  createdAt: string;
  updatedAt: string;
  versionId: string;
}

export interface N8nExecution {
  id: string;
  finished: boolean;
  mode: string;
  startedAt: string;
  stoppedAt: string;
  workflowId: string;
  status: string;
  data?: unknown;
}

export interface N8nTag {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionFilters {
  workflowId?: string;
  status?: string;
  limit?: number;
  cursor?: string;
}

interface PaginatedResponse<T> {
  data: T[];
  nextCursor?: string;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export interface N8nClientOptions {
  logger?: Logger;
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class N8nClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly logger: Logger;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, apiKey: string, options: N8nClientOptions = {}) {
    // Strip trailing slashes so path concatenation is predictable
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.logger = (options.logger ?? pino({ level: 'silent' })).child({ component: 'n8n-client' });
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  // -----------------------------------------------------------------------
  // Public API
  // -----------------------------------------------------------------------

  async getWorkflows(): Promise<N8nWorkflow[]> {
    const all: N8nWorkflow[] = [];
    let cursor: string | undefined;

    do {
      const query: Record<string, string> = { limit: '100' };
      if (cursor) query.cursor = cursor;

      const page = await this.requestWithRetry<PaginatedResponse<N8nWorkflow>>(
        'GET', '/workflows', undefined, query,
      );

      this.validateArray(page.data, 'workflows');
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);

    return all;
  }

  async getWorkflow(id: string): Promise<N8nWorkflow> {
    return this.requestWithRetry<N8nWorkflow>('GET', `/workflows/${encodeURIComponent(id)}`);
  }

  async createWorkflow(workflow: Omit<N8nWorkflow, 'id'>): Promise<N8nWorkflow> {
    return this.requestWithRetry<N8nWorkflow>('POST', '/workflows', workflow);
  }

  async updateWorkflow(id: string, workflow: Partial<N8nWorkflow>): Promise<N8nWorkflow> {
    return this.requestWithRetry<N8nWorkflow>(
      'PATCH', `/workflows/${encodeURIComponent(id)}`, workflow,
    );
  }

  async activateWorkflow(id: string): Promise<void> {
    await this.requestWithRetry('PATCH', `/workflows/${encodeURIComponent(id)}`, { active: true });
  }

  async deactivateWorkflow(id: string): Promise<void> {
    await this.requestWithRetry('PATCH', `/workflows/${encodeURIComponent(id)}`, { active: false });
  }

  async getExecutions(filters?: ExecutionFilters): Promise<N8nExecution[]> {
    const all: N8nExecution[] = [];
    let cursor = filters?.cursor;

    do {
      const query: Record<string, string> = {};
      if (filters?.workflowId) query.workflowId = filters.workflowId;
      if (filters?.status) query.status = filters.status;
      query.limit = String(filters?.limit ?? 100);
      if (cursor) query.cursor = cursor;

      const page = await this.requestWithRetry<PaginatedResponse<N8nExecution>>(
        'GET', '/executions', undefined, query,
      );

      this.validateArray(page.data, 'executions');
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);

    return all;
  }

  async getTags(): Promise<N8nTag[]> {
    const res = await this.requestWithRetry<PaginatedResponse<N8nTag>>(
      'GET', '/tags', undefined, { limit: '100' },
    );
    this.validateArray(res.data, 'tags');
    return res.data;
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.request('GET', '/healthz');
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
      'X-N8N-API-KEY': this.apiKey,
      'Accept': 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const start = performance.now();
    this.logger.debug({ method, path }, 'n8n API request');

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
      this.logger.debug({ method, path, elapsed_ms: elapsed }, 'n8n API network error');
      throw err; // propagate TypeError / AbortError for retry layer
    }

    const elapsed = (performance.now() - start).toFixed(0);
    this.logger.debug({ method, path, status: res.status, elapsed_ms: elapsed }, 'n8n API response');

    if (!res.ok) {
      let responseBody: unknown;
      try {
        responseBody = await res.json();
      } catch {
        responseBody = await res.text().catch(() => undefined);
      }

      throw new N8nApiError(
        `n8n API ${method} ${path} returned ${res.status}`,
        res.status,
        responseBody,
      );
    }

    // Some endpoints (PATCH activate/deactivate) may return 200 with a body
    // while healthz returns 200 with potentially no JSON — handle gracefully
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
          'Retrying n8n API request',
        );
        await this.sleep(delay);
      }
    }

    // Unreachable, but satisfies the type system
    throw lastError;
  }

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  private buildUrl(path: string, query?: Record<string, string>): string {
    const full = `${this.baseUrl}${path}`;
    const parsed = new URL(full);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        parsed.searchParams.set(k, v);
      }
    }
    return parsed.toString();
  }

  private isRetryable(err: unknown): boolean {
    // Network / timeout errors thrown by fetch
    if (err instanceof TypeError) return true;
    if (err instanceof DOMException && err.name === 'TimeoutError') return true;
    // HTTP errors with retryable status codes
    if (err instanceof N8nApiError && RETRYABLE_STATUS.has(err.statusCode)) return true;
    return false;
  }

  private getRetryDelay(err: unknown, attempt: number): number {
    // Honour Retry-After header for 429
    if (err instanceof N8nApiError && err.statusCode === 429) {
      const body = err.responseBody as Record<string, unknown> | undefined;
      const retryAfter = body?.retryAfter;
      if (typeof retryAfter === 'number' && retryAfter > 0) {
        return retryAfter * 1_000;
      }
    }
    // Exponential backoff: 1s, 2s
    return this.baseDelayMs * Math.pow(2, attempt - 1);
  }

  private validateArray(data: unknown, label: string): void {
    if (!Array.isArray(data)) {
      this.logger.warn({ label, type: typeof data }, 'Unexpected response shape: expected array');
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
