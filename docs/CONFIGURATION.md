# Configuration

n8n-propack loads configuration from two sources (in order of precedence):

1. **Environment variables** (highest priority)
2. **`config.yaml`** file

Environment variables always override values from the YAML file.

## Environment Variables

### n8n Connection

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `N8N_API_URL` | No | `http://localhost:5678/api/v1` | n8n REST API endpoint |
| `N8N_API_KEY` | **Yes** | — | n8n API key ([how to generate](INSTALL.md#n8n-api-key)) |

### GitHub

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `GITHUB_TOKEN` | **Yes** | — | Personal access token with `repo` scope |
| `GITHUB_REPO` | **Yes** | — | Target repository in `owner/repo` format |

### Server

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PROPACK_PORT` | No | `3100` | HTTP server port |
| `PROPACK_API_KEY` | No | — | API key for endpoint protection. If empty, no auth is required. |

### Queue

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `QUEUE_BACKEND` | No | `sqlite` | Backend engine: `sqlite` or `redis` |
| `QUEUE_SQLITE_PATH` | No | `./data/queue.sqlite` | Path to the SQLite database file |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis connection URL (only when `QUEUE_BACKEND=redis`) |

### Variables Store

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PROPACK_ENCRYPTION_KEY` | No | — | Master key for encrypting sensitive variables (min 32 chars). Without this, sensitive variables cannot be created. |
| `VARS_ALLOW_EXTERNAL` | No | `false` | Set to `true` to allow variable reads from public IPs. By default, only private network IPs can read variables. |

## YAML Configuration

The `config.yaml` file supports all settings. Here's a complete reference:

```yaml
# n8n instance connection
n8n:
  apiUrl: "http://localhost:5678/api/v1"
  apiKey: "your-n8n-api-key"

# GitHub repository for workflow sync
github:
  token: "ghp_your-github-token"
  repo: "owner/repo"
  branch: "main"               # Git branch to sync with
  workflowPath: "workflows"    # Directory in the repo for workflow files

# API server settings
server:
  port: 3100
  apiKey: "your-propack-api-key"  # Optional

# Job queue configuration
queue:
  backend: "sqlite"                # "sqlite" or "redis"
  sqlitePath: "./data/queue.sqlite"
  # redis:
  #   url: "redis://localhost:6379"

# Workflow sync settings
sync:
  enabled: false                  # Enable automatic periodic sync
  cron: "*/5 * * * *"            # Cron schedule (default: every 5 minutes)
  direction: "bidirectional"      # "push", "pull", or "bidirectional"

# Logging
logging:
  level: "info"                   # trace, debug, info, warn, error, fatal
  pretty: false                   # Pretty-print logs (disable in production)

# Variables store
store:
  encryptionKey: "your-32-character-minimum-key-here!"  # Optional
  allowExternalReads: false       # Allow variable reads from public IPs
```

## Docker Configuration

In Docker, all configuration is done via environment variables in `docker/.env`. The YAML file is not used.

The Dockerfile sets these defaults:

| Variable | Docker Default | Reason |
|----------|---------------|--------|
| `NODE_ENV` | `production` | Optimized runtime |
| `QUEUE_BACKEND` | `sqlite` | Zero-config default |
| `PROPACK_PORT` | `3500` | Avoids port conflicts with n8n |
| `QUEUE_SQLITE_PATH` | `/data/queue.sqlite` | Points to the persistent volume |

## Sync Configuration

### Sync Direction

| Direction | Behavior |
|-----------|----------|
| `push` | n8n workflows are pushed to GitHub. No pull from GitHub. |
| `pull` | Workflows are pulled from GitHub to n8n. No push. |
| `bidirectional` | Two-way sync. n8n changes are pushed; GitHub changes are pulled. |

### Cron Schedule

The `sync.cron` field uses standard cron syntax (5 fields):

```
┌──── minute (0-59)
│ ┌──── hour (0-23)
│ │ ┌──── day of month (1-31)
│ │ │ ┌──── month (1-12)
│ │ │ │ ┌──── day of week (0-7, 0 and 7 = Sunday)
│ │ │ │ │
* * * * *
```

Examples:
- `*/5 * * * *` — every 5 minutes
- `*/30 * * * *` — every 30 minutes
- `0 * * * *` — every hour
- `0 0 * * *` — daily at midnight
- `0 2 * * 1` — every Monday at 2:00 AM

## Variables Store Configuration

The variables store is always enabled. Encryption for sensitive variables requires `PROPACK_ENCRYPTION_KEY` (min 32 characters).

### Network Guard

By default, `GET /api/vars/*` endpoints only accept requests from private IPs:
- `127.0.0.0/8` (loopback)
- `10.0.0.0/8` (private)
- `172.16.0.0/12` (private)
- `192.168.0.0/16` (private)
- `::1` (IPv6 loopback)
- IPv4-mapped IPv6 (e.g., `::ffff:10.0.0.1`)

In Docker Compose, n8n and propack share an internal network (typically `172.x.x.x`), so reads work automatically without configuration.

Set `VARS_ALLOW_EXTERNAL=true` to allow reads from any IP (not recommended for production).

Write operations (`PUT`, `DELETE`, `POST`) always require the `x-propack-api-key` header, regardless of the network guard setting.

### Generating an Encryption Key

```bash
openssl rand -hex 32
```

This produces a 64-character hex string (256 bits). Set it as `PROPACK_ENCRYPTION_KEY`.

## Validation

All configuration is validated at startup using [Zod](https://zod.dev/). If validation fails, propack exits with a clear error message showing exactly which field is invalid and why.

Example error:

```
ConfigError: Invalid configuration
  - n8n.apiKey: String must contain at least 1 character(s)
  - github.repo: Must be in owner/repo format
```
