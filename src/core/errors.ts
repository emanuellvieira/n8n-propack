export class PropackError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 500) {
    super(message);
    this.name = 'PropackError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class ConfigError extends PropackError {
  constructor(message: string) {
    super(message, 'CONFIG_ERROR', 500);
    this.name = 'ConfigError';
  }
}

export class N8nApiError extends PropackError {
  public readonly responseBody?: unknown;

  constructor(message: string, statusCode = 502, responseBody?: unknown) {
    super(message, 'N8N_API_ERROR', statusCode);
    this.name = 'N8nApiError';
    this.responseBody = responseBody;
  }
}

export class GitHubApiError extends PropackError {
  public readonly responseBody?: unknown;

  constructor(message: string, statusCode = 502, responseBody?: unknown) {
    super(message, 'GITHUB_API_ERROR', statusCode);
    this.name = 'GitHubApiError';
    this.responseBody = responseBody;
  }
}

export class QueueError extends PropackError {
  constructor(message: string) {
    super(message, 'QUEUE_ERROR', 500);
    this.name = 'QueueError';
  }
}

export class AuthError extends PropackError {
  constructor(message = 'Unauthorized') {
    super(message, 'AUTH_ERROR', 401);
    this.name = 'AuthError';
  }
}

export class StoreError extends PropackError {
  constructor(message: string, statusCode = 500) {
    super(message, 'STORE_ERROR', statusCode);
    this.name = 'StoreError';
  }
}
