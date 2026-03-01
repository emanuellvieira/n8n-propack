# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
