# Queue System

The queue system provides reliable background job processing for n8n workflow executions.

## Overview

```
User/API → enqueue job → [SQLite/Redis Queue] → Worker picks it up → triggers n8n workflow → tracks result
```

Jobs go through these states:

```
pending → running → completed
                  → failed → (retry) → pending
```

## Enqueuing Jobs

### Via API

```bash
# Simple job
curl -X POST http://localhost:3500/api/queue/enqueue \
  -H 'Content-Type: application/json' \
  -H 'x-propack-api-key: your-key' \
  -d '{"workflowId": "42"}'

# Job with options
curl -X POST http://localhost:3500/api/queue/enqueue \
  -H 'Content-Type: application/json' \
  -H 'x-propack-api-key: your-key' \
  -d '{
    "workflowId": "42",
    "priority": 10,
    "maxAttempts": 5,
    "tags": ["production", "urgent"],
    "payload": {"customer_id": "123"}
  }'

# Bulk enqueue (up to 100 jobs)
curl -X POST http://localhost:3500/api/queue/bulk-enqueue \
  -H 'Content-Type: application/json' \
  -H 'x-propack-api-key: your-key' \
  -d '{
    "jobs": [
      {"workflowId": "42"},
      {"workflowId": "43", "priority": 5}
    ]
  }'
```

### Via Cron Scheduler

The `JobScheduler` (`src/queue/scheduler.ts`) supports cron-based recurring jobs. Schedules are stored in SQLite and survive restarts.

## Job Lifecycle

### States

| State | Description |
|-------|-------------|
| `pending` | Waiting to be processed |
| `running` | Currently being executed |
| `completed` | Finished successfully |
| `failed` | Failed after exhausting all retries |
| `retrying` | Transitional — about to be retried (becomes `pending` with a `scheduledFor` delay) |

### Priority

Jobs with higher `priority` values are dequeued first. Jobs with equal priority are processed in FIFO order (oldest first).

```
priority: 10  ← processed first
priority: 5
priority: 0   ← processed last (default)
```

### Scheduled Jobs

Set `scheduledFor` to a future ISO 8601 datetime. The job remains `pending` but won't be dequeued until that time.

### Retry Logic

When a job fails:

1. If `attempts < maxAttempts`: schedule retry with exponential backoff
2. If `attempts >= maxAttempts`: mark as `failed`

Backoff formula: `baseDelay * 2^(attempt - 1)`

| Attempt | Delay (default 5s base) |
|---------|------------------------|
| 1 | 5s |
| 2 | 10s |
| 3 | 20s |

## Worker

The `QueueWorker` polls the queue backend for pending jobs.

### Configuration

| Option | Default | Description |
|--------|---------|-------------|
| `pollIntervalMs` | 5000 | How often to check for new jobs |
| `concurrency` | 3 | Max jobs processed simultaneously |
| `retryBaseDelayMs` | 5000 | Base delay for exponential backoff |
| `executionPollMs` | 3000 | How often to poll n8n for execution status |

### Processing Flow

1. Dequeue a pending job (highest priority, oldest first)
2. Activate the n8n workflow via API
3. Poll n8n for execution completion (up to 5 minutes)
4. On success: mark `completed` with execution result
5. On failure: schedule retry or mark `failed`

## Backends

### SQLite (Default)

- Zero configuration — just set `QUEUE_BACKEND=sqlite`
- Data stored in a single file (default: `./data/queue.sqlite`)
- WAL journal mode for concurrent reads
- Ideal for single-instance deployments

### Redis (BullMQ)

- Set `QUEUE_BACKEND=redis` and `REDIS_URL=redis://your-redis:6379`
- Uses [BullMQ](https://docs.bullmq.io/) under the hood
- Dynamically imported — Redis dependencies not loaded when using SQLite
- Ideal for multi-instance or high-throughput setups

## Monitoring

### Queue Stats

```bash
curl http://localhost:3500/api/queue/stats \
  -H 'x-propack-api-key: your-key'
```

```json
{
  "pending": 12,
  "running": 3,
  "completed": 150,
  "failed": 2,
  "total": 167
}
```

### List Failed Jobs

```bash
curl 'http://localhost:3500/api/queue/jobs?status=failed' \
  -H 'x-propack-api-key: your-key'
```

### Retry All Failed

```bash
curl -X POST http://localhost:3500/api/queue/retry-all \
  -H 'x-propack-api-key: your-key'
```

### Cleanup Old Jobs

Completed jobs are automatically cleaned up daily (jobs older than 7 days). You can also trigger cleanup manually:

```bash
curl -X DELETE http://localhost:3500/api/queue/completed \
  -H 'Content-Type: application/json' \
  -H 'x-propack-api-key: your-key' \
  -d '{"olderThanDays": 3}'
```
