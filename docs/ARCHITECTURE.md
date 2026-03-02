# Architecture

## System Overview

n8n-propack is a standalone companion service that sits alongside an n8n Community Edition instance. It communicates with n8n via its REST API and with GitHub via the GitHub API.

```mermaid
graph TB
    subgraph "Your Server"
        N8N["n8n CE<br/>(port 5678)"]
        PP["n8n-propack<br/>(port 3500)"]
        DB[("SQLite<br/>/data/*.db")]
    end

    GH["GitHub<br/>Repository"]
    USER["User / CI"]

    USER -->|REST API| PP
    PP -->|n8n REST API| N8N
    PP -->|GitHub API| GH
    PP -->|Read/Write| DB
```

## Component Architecture

```mermaid
graph TD
    subgraph "Entry Point"
        IDX[index.ts]
        LC[AppLifecycle]
    end

    subgraph "API Layer"
        SRV[Express Server]
        AUTH[Auth Middleware]
        NG[Network Guard]
        ERR[Error Handler]
        HR[Health Routes]
        SR[Sync Routes]
        QR[Queue Routes]
        WR[Workflow Routes]
        VR[Vars Routes]
    end

    subgraph "Core"
        SCH[AppScheduler]
        LOG[Logger - Pino]
        ERRS[Error Classes]
    end

    subgraph "Sync Engine"
        SE[SyncEngine]
        DIFF[Differ]
        SM[SyncStateManager]
    end

    subgraph "Queue System"
        QM[QueueManager]
        QW[QueueWorker]
        JS[JobScheduler]
        SB[SQLite Backend]
        RB[Redis Backend]
    end

    subgraph "Variables Store"
        VS[VariableRepository]
        ENC[Encryption - AES-256-GCM]
    end

    subgraph "External Clients"
        N8N[N8nClient]
        GH[GitHubClient]
    end

    subgraph "Database"
        MIG[Migrator]
        SQDB[("SQLite DB")]
    end

    IDX --> LC
    LC --> MIG --> SQDB
    LC --> N8N
    LC --> GH
    LC --> SE
    LC --> QM
    LC --> QW
    LC --> SCH
    LC --> SRV

    SRV --> AUTH --> HR & SR & QR & WR
    SRV --> NG --> VR
    SRV --> ERR

    SR --> SE
    QR --> QM
    WR --> N8N & SE
    HR --> N8N & GH

    SE --> DIFF
    SE --> SM --> SQDB
    SE --> N8N
    SE --> GH

    QM --> SB --> SQDB
    QM --> RB
    QW --> QM
    QW --> N8N

    VR --> VS
    VS --> ENC
    VS --> SQDB

    SCH --> SE
    SCH --> QM
    SCH --> N8N & GH
```

## Data Flow: Workflow Sync

```mermaid
sequenceDiagram
    participant U as User/Scheduler
    participant API as Propack API
    participant SE as SyncEngine
    participant N8N as n8n API
    participant GH as GitHub API
    participant DB as SQLite

    U->>API: POST /api/sync
    API->>SE: syncAll()

    SE->>N8N: getWorkflows()
    N8N-->>SE: [workflows]

    SE->>GH: listDirectory("workflows/")
    GH-->>SE: [existing files]

    loop For each workflow
        SE->>SE: normalize + hash workflow
        SE->>DB: getState(workflowId)
        DB-->>SE: lastSyncedHash

        alt Hash changed
            SE->>GH: createOrUpdateFile(path, content)
            GH-->>SE: { sha, commitSha }
            SE->>DB: setState(workflowId, newHash, sha)
        else Hash unchanged
            SE->>SE: skip (unchanged)
        end
    end

    SE-->>API: SyncReport
    API-->>U: { created, updated, unchanged, errors }
```

## Data Flow: Job Queue

```mermaid
sequenceDiagram
    participant U as User
    participant API as Propack API
    participant QM as QueueManager
    participant DB as SQLite
    participant QW as QueueWorker
    participant N8N as n8n API

    U->>API: POST /api/queue/enqueue
    API->>QM: enqueue("wf-42")
    QM->>DB: INSERT job (status=pending)
    DB-->>QM: job
    QM-->>API: job
    API-->>U: 201 { id, status: "pending" }

    loop Poll every 5s
        QW->>DB: dequeue()
        DB-->>QW: job (status → running)

        QW->>N8N: activateWorkflow(wf-42)
        QW->>N8N: getExecutions(wf-42)
        N8N-->>QW: [execution]

        loop Poll execution status
            QW->>N8N: getExecutions(wf-42)
            N8N-->>QW: execution (finished: true)
        end

        alt Success
            QW->>DB: UPDATE job (status=completed)
        else Failure + retries left
            QW->>DB: UPDATE job (status=pending, scheduledFor=backoff)
        else Failure + exhausted
            QW->>DB: UPDATE job (status=failed)
        end
    end
```

## Database Schema

All tables live in a single SQLite file (default: `./data/queue.sqlite`).

### `_migrations`

Tracks applied database migrations.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT PK | Migration identifier (e.g., "001") |
| `name` | TEXT | Human-readable name |
| `applied_at` | TEXT | ISO 8601 timestamp |

### `sync_state`

Tracks the last synced state of each workflow.

| Column | Type | Description |
|--------|------|-------------|
| `workflow_id` | TEXT PK | n8n workflow ID |
| `last_synced_hash` | TEXT | SHA-256 of normalized workflow JSON |
| `last_synced_at` | TEXT | ISO 8601 timestamp |
| `github_sha` | TEXT | Git blob SHA on GitHub |
| `github_path` | TEXT | File path in the repo |

### `jobs`

The job queue.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT PK | UUID |
| `workflow_id` | TEXT | n8n workflow to execute |
| `payload` | TEXT | JSON — arbitrary job data |
| `status` | TEXT | `pending` / `running` / `completed` / `failed` / `retrying` |
| `priority` | INTEGER | Higher = dequeued first (default: 0) |
| `attempts` | INTEGER | Number of execution attempts |
| `max_attempts` | INTEGER | Max retries (default: 3) |
| `created_at` | TEXT | ISO 8601 |
| `started_at` | TEXT | When job began processing |
| `completed_at` | TEXT | When job finished |
| `scheduled_for` | TEXT | Don't process before this time |
| `error` | TEXT | Last error message |
| `result` | TEXT | JSON — execution result |
| `tags` | TEXT | JSON array of string labels |

**Indexes:** `idx_jobs_status`, `idx_jobs_workflow_id`, `idx_jobs_scheduled_for`

### `schedules`

Cron-based job schedules.

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT PK | Schedule identifier |
| `workflow_id` | TEXT | Workflow to enqueue on tick |
| `cron_expression` | TEXT | Cron expression (node-cron format) |
| `enabled` | INTEGER | 1 = active, 0 = paused |
| `enqueue_options` | TEXT | JSON — priority, tags, etc. |
| `created_at` | TEXT | ISO 8601 |
| `last_run_at` | TEXT | Last successful tick |

### `variables`

The global variables store.

| Column | Type | Description |
|--------|------|-------------|
| `key` | TEXT PK | Variable name (UPPER_SNAKE_CASE, 2-50 chars) |
| `value` | TEXT | Plain text or encrypted (`enc.v1.<base64>`) |
| `sensitive` | INTEGER | 1 = encrypted, 0 = plain |
| `description` | TEXT | Human-readable description |
| `category` | TEXT | Grouping category |
| `created_at` | TEXT | ISO 8601 |
| `updated_at` | TEXT | ISO 8601 |

**Indexes:** `idx_vars_category`

## Key Design Decisions

### Why SQLite (not PostgreSQL)?

- **Zero dependencies** — no external database to install or manage
- **Single file** — easy backup, easy migration between servers
- **WAL mode** — concurrent reads with single writer is fine for our throughput
- **Embedded** — no network hop, sub-millisecond reads
- PostgreSQL would be overkill; n8n-propack manages hundreds of workflows, not millions

### Why Not Use n8n's Built-in Git Feature?

n8n's built-in source control (available in some editions) has limitations:
- Only available in certain editions
- Limited to push only (no restore from GitHub)
- No commit history browsing via API
- No selective per-workflow sync
- No job queue integration

### Why Factory Pattern for Routes?

```typescript
export function createSyncRouter(deps: SyncDeps): Router
```

- **Testability** — inject mocks without monkey-patching
- **Explicitness** — dependencies are visible in the function signature
- **No singletons** — multiple server instances (e.g., in tests) don't share state

### Atomic Commits vs Individual Commits

When syncing 3+ changed workflows, propack uses GitHub's Git Data API to create a single atomic commit. For 1–2 changes, it uses the simpler Contents API with individual commits. This avoids flooding the commit history during large syncs while keeping simple operations lightweight.

### Why Per-Variable Key Derivation?

Sensitive variables are encrypted with AES-256-GCM using a unique derived key per variable. The master key is never used directly — HKDF-SHA256 derives a separate 256-bit key for each variable using the variable name as the `info` parameter. This means:

- Compromising one variable's ciphertext doesn't help decrypt others
- Rotating a single variable doesn't require re-encrypting all variables
- The auth tag catches any tampering with the ciphertext

### Why Network Guard Instead of Auth for Variable Reads?

n8n workflows need to read variables via a simple HTTP Request node. Requiring an API key would mean either:
1. Hardcoding the key in workflows (defeats the purpose), or
2. Using n8n's credential store (complex setup, still ties to n8n internals)

Instead, read endpoints use IP-based access control. In a typical Docker Compose setup, propack and n8n share an internal network. Requests from n8n use Docker bridge IPs (172.x.x.x), which pass the network guard automatically. Write operations still require the `x-propack-api-key` header.

### Workflow Normalization

Before comparing workflows, propack strips volatile fields (`updatedAt`, `createdAt`, `versionId`, `staticData`, `statistics`) and produces a deterministic hash using sorted-key JSON serialization. This prevents false "changed" detections from timestamp updates.
