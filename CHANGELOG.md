# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-03-01

### Added

- **Global Variables Store** — encrypted key-value store that lets n8n CE workflows access shared API keys, tokens, and config values via `GET /api/vars`, replacing the Enterprise-only `$vars` feature
- **AES-256-GCM encryption** — per-variable HKDF key derivation for sensitive values with `enc.v1.` format
- **Network guard middleware** — IP-based access control restricts variable reads to private networks (Docker internal, localhost); writes always require API key
- **Variables REST API** — 7 new endpoints: `GET /api/vars`, `GET /api/vars/:key`, `GET /api/vars/_meta`, `PUT /api/vars/:key`, `DELETE /api/vars/:key`, `POST /api/vars/_bulk`, `POST /api/vars/_export`
- **`propack-vars` CLI** — terminal-based variable management with 8 commands: `set`, `get`, `list`, `delete`, `import`, `export`, `env-sync`, `count`
- **n8n sub-workflow template** — `templates/propack-vars-loader.json` for loading variables in workflows
- **Auth skip for GET requests** — `skipReadPrefixes` parameter in auth middleware allows method-aware auth bypass
- **Database migration 002** — `variables` table with category index
- **80 new tests** — encryption, repository, API routes, network guard (437 total, 84% coverage)

### Changed

- Auth middleware now supports `skipReadPrefixes` for method-aware auth bypass (GET/HEAD skip auth, PUT/POST/DELETE still require key)
- Config schema includes `store` section for encryption key and external reads setting
- Server factory accepts optional `varsRepository` dependency
- Startup banner shows variable store status and count

## [0.1.0] - 2025-03-01

### Added

- **n8n REST API client** — full CRUD for workflows, executions, and tags with retry logic
- **GitHub REST API client** — single-file operations via Contents API, atomic multi-file commits via Git Data API, commit history, and repo management
- **Sync engine** — bidirectional workflow sync between n8n and GitHub with normalization, hashing, and conflict detection
- **Sync state manager** — SQLite-backed tracking of per-workflow sync state (hash, SHA, path)
- **Queue system** — pluggable backend architecture with SQLite (default) and Redis/BullMQ support
- **Queue worker** — polling-based job processor with retry logic and exponential backoff
- **Job scheduler** — cron-based scheduling for recurring workflow executions
- **REST API** — Express server with health checks, sync triggers, queue management, and workflow routes
- **Authentication** — API key validation via `x-propack-api-key` header
- **Database migrations** — versioned SQLite schema management with rollback support
- **Application lifecycle** — ordered initialization and graceful shutdown of all components
- **Central scheduler** — periodic sync, queue cleanup, and health check tasks
- **Docker setup** — multi-stage Dockerfile, add-on compose file, full-stack compose file
- **VPS installer** — interactive `install.sh` with auto-detection of existing n8n instances
- **CI/CD** — GitHub Actions for lint, test, build, Docker image publish, and security audit
