# API Reference

Base URL: `http://localhost:3500`

## Authentication

All `/api/*` endpoints require the `x-propack-api-key` header when `PROPACK_API_KEY` is configured.

```bash
curl http://localhost:3500/api/sync/status \
  -H 'x-propack-api-key: your-api-key'
```

The `/health` endpoint is always public.

### Authentication Errors

```json
// 401 — Missing header
{ "error": "Unauthorized", "message": "Missing x-propack-api-key header", "statusCode": 401 }

// 401 — Invalid key
{ "error": "Unauthorized", "message": "Invalid API key", "statusCode": 401 }
```

---

## Health

### GET /health

Check the health of all components. No authentication required.

**Response (200 — all healthy):**

```json
{
  "status": "ok",
  "checks": {
    "n8n": true,
    "github": true,
    "database": true
  },
  "uptime": 3600,
  "version": "0.1.0",
  "timestamp": "2025-03-01T12:00:00.000Z"
}
```

**Response (503 — degraded):**

```json
{
  "status": "degraded",
  "checks": {
    "n8n": false,
    "github": true,
    "database": true
  },
  "uptime": 3600,
  "version": "0.1.0",
  "timestamp": "2025-03-01T12:00:00.000Z"
}
```

| Status | Condition |
|--------|-----------|
| `ok` (200) | All checks pass |
| `degraded` (503) | At least one check fails |
| `error` (503) | All checks fail |

---

## Sync

### POST /api/sync

Trigger a full sync of all n8n workflows to GitHub.

**Response (200):**

```json
{
  "created": 2,
  "updated": 1,
  "deleted": 0,
  "unchanged": 15,
  "errors": [],
  "timestamp": "2025-03-01T12:00:00.000Z"
}
```

**Response (409 — sync already running):**

```json
{ "error": "Conflict", "message": "Sync already in progress", "statusCode": 409 }
```

### POST /api/sync/:id

Sync a single workflow by its n8n ID.

**Example:** `POST /api/sync/42`

**Response (200):**

```json
{
  "action": "updated",
  "workflowId": "42",
  "workflowName": "My Workflow",
  "commitSha": "abc123def456"
}
```

| action | Meaning |
|--------|---------|
| `created` | New workflow pushed to GitHub |
| `updated` | Existing workflow updated on GitHub |
| `unchanged` | Workflow matches GitHub — no changes |

### POST /api/restore/:id

Restore a workflow from the latest version on GitHub (HEAD).

**Example:** `POST /api/restore/42`

**Response (200):**

```json
{
  "message": "Workflow restored",
  "workflowId": "42"
}
```

### POST /api/restore/:id/:sha

Restore a workflow from a specific Git commit.

**Example:** `POST /api/restore/42/abc123def456`

**Response (200):**

```json
{
  "message": "Workflow restored from commit",
  "workflowId": "42",
  "commitSha": "abc123def456"
}
```

### GET /api/sync/status

Get the current sync status.

**Response (200):**

```json
{
  "inProgress": false,
  "lastSync": {
    "created": 2,
    "updated": 1,
    "deleted": 0,
    "unchanged": 15,
    "errors": [],
    "timestamp": "2025-03-01T12:00:00.000Z"
  }
}
```

`lastSync` is `null` if no sync has been performed yet.

---

## Queue

### POST /api/queue/enqueue

Add a job to the queue.

**Request body:**

```json
{
  "workflowId": "42",
  "payload": { "key": "value" },
  "priority": 5,
  "maxAttempts": 3,
  "tags": ["production"],
  "scheduledFor": "2025-03-02T00:00:00.000Z"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `workflowId` | string | Yes | n8n workflow ID |
| `payload` | object | No | Arbitrary data attached to the job |
| `priority` | integer | No | 0–100, higher = processed first. Default: 0 |
| `maxAttempts` | integer | No | 1–10. Default: 3 |
| `tags` | string[] | No | Labels for filtering |
| `scheduledFor` | string | No | ISO 8601 datetime — job won't run before this time |

**Response (201):**

```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "workflowId": "42",
  "payload": { "key": "value" },
  "status": "pending",
  "priority": 5,
  "attempts": 0,
  "maxAttempts": 3,
  "createdAt": "2025-03-01T12:00:00.000Z",
  "startedAt": null,
  "completedAt": null,
  "scheduledFor": "2025-03-02T00:00:00.000Z",
  "error": null,
  "result": null,
  "tags": ["production"]
}
```

### POST /api/queue/bulk-enqueue

Add multiple jobs at once (max 100).

**Request body:**

```json
{
  "jobs": [
    { "workflowId": "42" },
    { "workflowId": "43", "priority": 10 }
  ]
}
```

**Response (201):**

```json
{
  "count": 2,
  "jobs": [ /* array of Job objects */ ]
}
```

### GET /api/queue/jobs

List jobs with optional filters.

**Query parameters:**

| Param | Type | Description |
|-------|------|-------------|
| `status` | string | Filter by status: `pending`, `running`, `completed`, `failed`, `retrying` |
| `workflowId` | string | Filter by workflow ID |
| `limit` | integer | Max results (1–500). Default: 50 |
| `offset` | integer | Skip N results. Default: 0 |

**Example:** `GET /api/queue/jobs?status=failed&limit=10`

**Response (200):**

```json
{
  "count": 2,
  "jobs": [ /* array of Job objects */ ]
}
```

### GET /api/queue/jobs/:id

Get a single job by ID.

**Response (200):** Job object

**Response (404):**

```json
{ "error": "NotFound", "message": "Job not found", "statusCode": 404 }
```

### POST /api/queue/jobs/:id/retry

Retry a failed job.

**Response (200):** Updated Job object (status reset to `pending`)

### POST /api/queue/retry-all

Retry all failed jobs that haven't exhausted their max attempts.

**Response (200):**

```json
{ "retriedCount": 5 }
```

### DELETE /api/queue/jobs/:id

Cancel a pending or retrying job.

**Response (200):**

```json
{ "message": "Job cancelled", "jobId": "550e8400-..." }
```

### GET /api/queue/stats

Get queue statistics.

**Response (200):**

```json
{
  "pending": 12,
  "running": 3,
  "completed": 150,
  "failed": 2,
  "total": 167
}
```

### DELETE /api/queue/completed

Clear completed jobs.

**Request body (optional):**

```json
{ "olderThanDays": 7 }
```

**Response (200):**

```json
{ "clearedCount": 42 }
```

---

## Workflows

### GET /api/workflows

List all workflows from the connected n8n instance.

**Response (200):**

```json
{
  "count": 15,
  "workflows": [
    { "id": "1", "name": "My Workflow", "active": true },
    { "id": "2", "name": "Another Workflow", "active": false }
  ]
}
```

### GET /api/workflows/:id/history

Get the Git commit history for a specific workflow.

**Response (200):**

```json
{
  "workflowId": "1",
  "count": 5,
  "commits": [
    {
      "sha": "abc123",
      "message": "[sync] Update: My Workflow",
      "author": "n8n-propack",
      "date": "2025-03-01T12:00:00.000Z"
    }
  ]
}
```

---

## Variables

The Variables Store provides shared configuration for n8n workflows. Read endpoints are network-guarded (private IPs only, no API key needed). Write endpoints require the `x-propack-api-key` header.

Full documentation: [VARS.md](VARS.md)

### GET /api/vars

Get all variables as a flat key-value object. Supports filtering.

**Query parameters:**

| Param | Type | Description |
|-------|------|-------------|
| `category` | string | Filter by category |
| `keys` | string | Comma-separated list of keys to return |

**Example:** `GET /api/vars?category=api-keys`

**Response (200):**

```json
{
  "OPENAI_API_KEY": "sk-abc123",
  "WEBHOOK_URL": "https://example.com/hook",
  "DB_HOST": "postgres.internal"
}
```

### GET /api/vars/:key

Get a single variable value as plain text.

**Example:** `GET /api/vars/OPENAI_API_KEY`

**Response (200):** `text/plain`

```
sk-abc123
```

**Response (404):**

```json
{ "error": "NotFound", "message": "Variable 'UNKNOWN_KEY' not found", "statusCode": 404 }
```

### GET /api/vars/_meta

Get metadata for all variables (values are masked for sensitive variables).

**Response (200):**

```json
[
  {
    "key": "OPENAI_API_KEY",
    "value": "[ENCRYPTED]",
    "sensitive": true,
    "description": "OpenAI API key",
    "category": "api-keys",
    "createdAt": "2025-03-01T12:00:00.000Z",
    "updatedAt": "2025-03-01T12:00:00.000Z"
  },
  {
    "key": "DB_HOST",
    "value": "post****",
    "sensitive": false,
    "category": "database",
    "createdAt": "2025-03-01T12:00:00.000Z",
    "updatedAt": "2025-03-01T12:00:00.000Z"
  }
]
```

### PUT /api/vars/:key

Create or update a variable. Requires `x-propack-api-key`.

**Request body:**

```json
{
  "value": "sk-abc123",
  "sensitive": true,
  "description": "OpenAI API key",
  "category": "api-keys"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `value` | string | Yes | Variable value (max 10,000 chars) |
| `sensitive` | boolean | No | Encrypt this value. Default: false |
| `description` | string | No | Human-readable description (max 500 chars) |
| `category` | string | No | Category for grouping (max 100 chars) |

**Key format:** `UPPER_SNAKE_CASE`, 2-50 characters, must start with a letter. Keys starting with `N8N_` or `PROPACK_` are reserved.

**Response (200):**

```json
{
  "key": "OPENAI_API_KEY",
  "value": "[ENCRYPTED]",
  "sensitive": true,
  "description": "OpenAI API key",
  "category": "api-keys",
  "createdAt": "2025-03-01T12:00:00.000Z",
  "updatedAt": "2025-03-01T12:00:00.000Z"
}
```

### DELETE /api/vars/:key

Delete a variable. Requires `x-propack-api-key`.

**Response (200):**

```json
{ "deleted": true, "key": "OPENAI_API_KEY" }
```

### POST /api/vars/_bulk

Bulk import variables. Requires `x-propack-api-key`.

**Request body:**

```json
{
  "variables": [
    { "key": "DB_HOST", "value": "postgres.internal", "category": "database" },
    { "key": "DB_PASSWORD", "value": "secret", "sensitive": true, "category": "database" }
  ],
  "overwrite": false
}
```

**Response (200):**

```json
{ "created": 2, "updated": 0, "skipped": 0 }
```

### POST /api/vars/_export

Export all variables. Requires `x-propack-api-key`.

**Request body:**

```json
{ "includeSensitive": false }
```

**Response (200):**

```json
{
  "count": 5,
  "variables": [
    { "key": "DB_HOST", "value": "postgres.internal", "sensitive": false, "category": "database", "createdAt": "...", "updatedAt": "..." },
    { "key": "SECRET_KEY", "value": "[ENCRYPTED]", "sensitive": true, "category": "api-keys", "createdAt": "...", "updatedAt": "..." }
  ]
}
```

---

## Error Responses

All errors follow a consistent format:

```json
{
  "error": "ErrorType",
  "message": "Human-readable description",
  "statusCode": 400
}
```

### Error Types

| Error | Status | Description |
|-------|--------|-------------|
| `Unauthorized` | 401 | Missing or invalid API key |
| `ValidationError` | 400 | Request body/params failed Zod validation |
| `BadRequest` | 400 | Malformed JSON body |
| `NotFound` | 404 | Resource or route not found |
| `Conflict` | 409 | Operation already in progress |
| `QueueError` | 500 | Queue operation failed |
| `N8nApiError` | 502 | n8n API returned an error |
| `GitHubApiError` | 502 | GitHub API returned an error |
| `StoreError` | 400/500 | Variable store operation failed (e.g., missing encryption key) |
| `Forbidden` | 403 | Network guard blocked external IP for variable reads |
| `InternalServerError` | 500 | Unexpected error |

### Validation Error Detail

When a Zod validation fails, the response includes details:

```json
{
  "error": "ValidationError",
  "message": "Invalid request body",
  "statusCode": 400,
  "details": [
    {
      "code": "too_small",
      "minimum": 1,
      "path": ["workflowId"],
      "message": "String must contain at least 1 character(s)"
    }
  ]
}
```
