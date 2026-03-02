<p align="center">
  <h1 align="center">n8n-propack</h1>
  <p align="center">
    <strong>GitHub sync, job queue & variables store for n8n Community Edition</strong>
  </p>
  <p align="center">
    <a href="https://github.com/emanuellvieira/n8n-propack/actions/workflows/ci.yml"><img src="https://github.com/emanuellvieira/n8n-propack/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
    <a href="https://github.com/emanuellvieira/n8n-propack/releases"><img src="https://img.shields.io/github/v/release/emanuellvieira/n8n-propack?color=blue" alt="Release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT"></a>
    <a href="https://github.com/emanuellvieira/n8n-propack/pkgs/container/n8n-propack"><img src="https://img.shields.io/badge/docker-ghcr.io-blue?logo=docker" alt="Docker"></a>
  </p>
</p>

---

n8n-propack is a companion service that adds version control, job queue, and a global variables store to your self-hosted n8n instance. It runs as a lightweight Docker sidecar and connects to n8n via its REST API.

## Why n8n-propack?

If you self-host n8n Community Edition, you've probably run into these problems:

| Problem | n8n-propack solution |
|---------|---------------------|
| No version control for workflows | Every workflow is automatically synced to a GitHub repo with full commit history |
| Can't roll back a broken workflow | Restore any workflow to any previous version with a single API call |
| No reliable way to trigger workflows externally | Job queue with priority, retry logic, and scheduled execution |
| Workflows are only in n8n's database | GitHub becomes your backup — recoverable even if n8n's DB is lost |
| No audit trail of changes | Git history shows who changed what and when |
| `$vars` requires Enterprise license | Global variables store with AES-256 encryption — accessible from any workflow via HTTP |
| API keys hardcoded in workflows | Encrypted variable store keeps secrets out of workflow JSON (and out of GitHub) |

## Features

- **GitHub Sync** — Push workflows to GitHub automatically. Restore from any commit. Full diff tracking.
- **Job Queue** — Enqueue workflow executions with priority, retry, and scheduling. SQLite or Redis backends.
- **Variables Store** — Encrypted key-value store accessible from any workflow via `GET /api/vars`. Replaces the Enterprise-only `$vars` feature.
- **REST API** — 20+ endpoints for sync control, queue management, variables, and health monitoring.
- **CLI Tools** — `propack-vars` CLI for managing variables directly from the terminal.
- **Docker Ready** — Multi-stage image, add-on compose for existing n8n, full-stack compose for fresh setups.
- **One-Line Install** — Interactive VPS installer that auto-detects your existing n8n instance.
- **Zero Config Default** — SQLite backend, sensible defaults. Just add your API keys and go.

## Quick Start

### Docker (recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/emanuellvieira/n8n-propack/main/scripts/install.sh | bash
```

Or manually:

```bash
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack
cp docker/.env.example docker/.env    # fill in your keys
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env up -d
```

### Development

```bash
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack
npm install
cp .env.example .env                  # fill in your keys
npm run dev
```

### Verify

```bash
curl http://localhost:3500/health
# {"status":"ok","checks":{"n8n":true,"github":true,"database":true},...}
```

## Architecture

```mermaid
graph LR
    subgraph Your Server
        N8N[n8n CE]
        PP[n8n-propack]
        DB[(SQLite)]
    end
    GH[GitHub]
    U[You]

    U -- REST API --> PP
    PP -- n8n API --> N8N
    PP -- GitHub API --> GH
    PP -- read/write --> DB
```

n8n-propack is a standalone Node.js service. It talks to n8n through its REST API (no database sharing, no plugins) and to GitHub through the GitHub API. All state is stored in a single SQLite file.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for component diagrams, data flows, and design decisions.

## API Quick Reference

All `/api/*` endpoints require `x-propack-api-key` header (if configured). Variable read endpoints are network-guarded instead (no API key needed from internal networks).

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Health check (public) |
| `POST` | `/api/sync` | Sync all workflows to GitHub |
| `POST` | `/api/sync/:id` | Sync one workflow |
| `POST` | `/api/restore/:id` | Restore workflow from GitHub |
| `POST` | `/api/restore/:id/:sha` | Restore from specific commit |
| `GET` | `/api/sync/status` | Sync status |
| `GET` | `/api/workflows` | List n8n workflows |
| `GET` | `/api/workflows/:id/history` | Git history for a workflow |
| `POST` | `/api/queue/enqueue` | Add job to queue |
| `GET` | `/api/queue/jobs` | List jobs (filterable) |
| `GET` | `/api/queue/stats` | Queue statistics |
| `POST` | `/api/queue/jobs/:id/retry` | Retry a failed job |
| `DELETE` | `/api/queue/jobs/:id` | Cancel a job |
| `GET` | `/api/vars` | Get all variables as flat object (network-guarded) |
| `GET` | `/api/vars/:key` | Get single variable value (network-guarded) |
| `PUT` | `/api/vars/:key` | Create/update a variable (API key required) |
| `DELETE` | `/api/vars/:key` | Delete a variable (API key required) |
| `POST` | `/api/vars/_bulk` | Bulk import variables (API key required) |

Full reference with request/response examples: [docs/API.md](docs/API.md)

## Configuration

Configuration is loaded from environment variables (highest priority) and `config.yaml`.

| Variable | Required | Description |
|----------|----------|-------------|
| `N8N_API_KEY` | Yes | n8n API key |
| `GITHUB_TOKEN` | Yes | GitHub token with `repo` scope |
| `GITHUB_REPO` | Yes | Target repo (`owner/repo`) |
| `PROPACK_API_KEY` | Recommended | Protects propack API endpoints |
| `QUEUE_BACKEND` | No | `sqlite` (default) or `redis` |
| `PROPACK_ENCRYPTION_KEY` | No | Master key for encrypting sensitive variables (min 32 chars) |

Full reference: [docs/CONFIGURATION.md](docs/CONFIGURATION.md)

## Documentation

| Document | Description |
|----------|-------------|
| [Installation Guide](docs/INSTALL.md) | Docker, bare metal, and full-stack setup |
| [API Reference](docs/API.md) | Complete endpoint documentation |
| [Architecture](docs/ARCHITECTURE.md) | Component diagrams, data flows, design rationale |
| [Configuration](docs/CONFIGURATION.md) | All environment variables and YAML options |
| [Sync System](docs/SYNC.md) | How workflow sync works |
| [Queue System](docs/QUEUE.md) | Job queue, workers, and scheduling |
| [Variables Store](docs/VARS.md) | Global variables with encryption, API, and CLI |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Common issues and solutions |
| [Contributing](CONTRIBUTING.md) | Development setup, code style, PR process |
| [Changelog](CHANGELOG.md) | Release history |

## Project Structure

```
src/
├── api/           Express server, routes, middleware
│   ├── middleware/ Auth, error handler, network guard, rate limit
│   └── routes/    health, sync, queue, workflows, vars
├── cli/           CLI tools (propack-vars)
├── config/        Config loader + Zod validation
├── core/          Logger, errors, scheduler, lifecycle
├── db/            SQLite migrator + migrations
├── github/        GitHub REST API client
├── n8n/           n8n REST API client
├── queue/         Job queue system
│   └── backends/  SQLite and Redis/BullMQ backends
├── store/         Variables store (encryption, repository)
├── sync/          Sync engine, differ, state manager
└── index.ts       Entry point
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code style, and the PR process.

## License

[MIT](LICENSE)
