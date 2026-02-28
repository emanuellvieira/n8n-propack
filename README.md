# n8n-propack

Companion app for n8n Community Edition — GitHub workflow sync & job queue system.

[![CI](https://github.com/<owner>/n8n-propack/actions/workflows/ci.yml/badge.svg)](https://github.com/<owner>/n8n-propack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Features

- **GitHub Workflow Sync** — Push/pull n8n workflows to a GitHub repository for version control
- **Job Queue** — SQLite (default) or Redis/BullMQ backend for background job processing
- **REST API** — Health checks, sync triggers, and queue management endpoints
- **Docker Ready** — Multi-stage Dockerfile and add-on compose for existing n8n setups
- **Config Flexibility** — YAML config file + environment variable overrides with Zod validation
- **One-Line Installer** — VPS setup script for quick deployments

## Quick Start

```bash
# Clone
git clone https://github.com/<owner>/n8n-propack.git
cd n8n-propack

# Setup
cp .env.example .env        # edit with your credentials
cp config.example.yaml config.yaml  # edit with your settings

# Install & run
npm install
npm run build
npm start
```

### Development

```bash
npm install
npm run dev     # starts with hot-reload via tsx
npm test        # run tests with vitest
npm run lint    # eslint
```

### Docker

```bash
# Standalone
npm run docker:build
docker run -p 3100:3100 --env-file .env n8n-propack

# Add-on to existing n8n docker-compose
docker compose -f docker-compose.yml -f docker/docker-compose.propack.yml up -d
```

## Architecture

```mermaid
graph TD
    subgraph VPS
        N8N[n8n CE]
        PP[n8n-propack]
        DB[(SQLite / Redis)]
    end

    GH[GitHub Repo]

    PP -->|REST API| N8N
    PP -->|Sync Engine| GH
    PP -->|Queue| DB
    PP -->|:3100| API[REST API]

    API --> Health[GET /health]
    API --> Sync[POST /sync/trigger]
    API --> Queue[GET/POST /queue/jobs]
```

## Configuration

Configuration is loaded from `config.yaml` with environment variable overrides. See [config.example.yaml](config.example.yaml) and [.env.example](.env.example) for all options.

| Env Variable | Description | Default |
|---|---|---|
| `N8N_API_URL` | n8n instance API URL | `http://localhost:5678/api/v1` |
| `N8N_API_KEY` | n8n API key | — |
| `GITHUB_TOKEN` | GitHub personal access token | — |
| `GITHUB_REPO` | Target repo (`owner/repo`) | — |
| `PROPACK_PORT` | API server port | `3100` |
| `PROPACK_API_KEY` | API authentication key | — |
| `QUEUE_BACKEND` | `sqlite` or `redis` | `sqlite` |
| `REDIS_URL` | Redis connection URL | `redis://localhost:6379` |

## Project Structure

```
src/
├── config/      # Config loader + Zod schema
├── core/        # Logger, error classes
├── n8n/         # n8n REST API client
├── github/      # GitHub API client
├── sync/        # Sync engine
├── queue/       # Job queue manager
├── api/         # Express server + routes
└── index.ts     # Entry point
```

## License

[MIT](LICENSE)
