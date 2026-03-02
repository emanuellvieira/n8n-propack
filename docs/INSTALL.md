# Installation Guide

n8n-propack is a companion app for n8n Community Edition that adds GitHub workflow sync and a job queue system. It runs alongside your existing n8n instance as a separate Docker container.

## Prerequisites

| Requirement | Minimum | Check |
|-------------|---------|-------|
| Docker | 20.10+ | `docker --version` |
| Docker Compose | v2+ | `docker compose version` |
| n8n | 1.0+ | Running and accessible |
| GitHub token | repo scope | [Create one](https://github.com/settings/tokens/new?scopes=repo) |
| n8n API key | — | Settings > API > Create API Key |

## Quick Install (One-Liner)

```bash
curl -fsSL https://raw.githubusercontent.com/emanuellvieira/n8n-propack/main/scripts/install.sh | bash
```

The interactive installer will:
1. Check prerequisites
2. Detect your running n8n instance
3. Ask for your configuration (n8n URL, API keys, GitHub token, etc.)
4. Build and start the Docker container
5. Verify everything is running

## Manual Install

### Option A: Add-on to Existing n8n (Docker)

If n8n is already running in Docker:

```bash
# 1. Clone the repo
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack

# 2. Copy and edit the environment file
cp docker/.env.example docker/.env
nano docker/.env   # Fill in your values

# 3. Find your n8n Docker network
docker network ls | grep n8n
# Set N8N_DOCKER_NETWORK in docker/.env to the network name

# 4. Build and start
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env up -d

# 5. Check health
curl http://localhost:3500/health
```

### Option B: Add-on to Existing n8n (Bare Metal)

If n8n runs directly on the host (not in Docker):

```bash
# 1. Clone the repo
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack

# 2. Copy and edit the environment file
cp docker/.env.example docker/.env
nano docker/.env

# 3. Set n8n URL to use the host network
#    In docker/.env:
#    N8N_API_URL=http://host.docker.internal:5678/api/v1

# 4. Comment out the external network in docker-compose.propack.yml
#    and add network_mode: host (or use --network host)

# 5. Build and start
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env up -d
```

### Option C: Full Stack (n8n + PostgreSQL + propack)

Start everything from scratch:

```bash
# 1. Clone the repo
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack

# 2. Copy and edit the environment file
cp docker/.env.example docker/.env
nano docker/.env   # Fill in GitHub token, repo, etc.

# 3. Start the full stack
docker compose -f docker/docker-compose.full.yml --env-file docker/.env up -d

# 4. Complete n8n setup at http://localhost:5678
#    Then: Settings > API > Create API Key

# 5. Add the n8n API key to docker/.env
#    N8N_API_KEY=your-key-here

# 6. Restart propack to pick up the key
docker compose -f docker/docker-compose.full.yml --env-file docker/.env up -d propack
```

### Option D: Development (No Docker)

```bash
# 1. Clone and setup
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack
bash scripts/setup-dev.sh

# 2. Edit configuration
nano .env
nano config.yaml

# 3. Run in dev mode
npm run dev
```

## Configuration Reference

All configuration is done through environment variables. These can be set in `docker/.env` (Docker) or `.env` (development).

### Required

| Variable | Description | Example |
|----------|-------------|---------|
| `N8N_API_KEY` | n8n API key | `n8n_api_abc123...` |
| `GITHUB_TOKEN` | GitHub personal access token (repo scope) | `ghp_abc123...` |
| `GITHUB_REPO` | GitHub repo in owner/name format | `john/n8n-workflows` |

### Optional

| Variable | Description | Default |
|----------|-------------|---------|
| `N8N_API_URL` | n8n API endpoint | `http://localhost:5678/api/v1` |
| `PROPACK_PORT` | Port for propack API | `3500` |
| `PROPACK_API_KEY` | API key to protect propack endpoints | _(empty = no auth)_ |
| `QUEUE_BACKEND` | Queue backend: `sqlite` or `redis` | `sqlite` |
| `REDIS_URL` | Redis connection URL (if using redis backend) | `redis://localhost:6379` |
| `PROPACK_ENCRYPTION_KEY` | Master key for encrypting sensitive variables (min 32 chars) | _(empty = sensitive vars disabled)_ |
| `VARS_ALLOW_EXTERNAL` | Allow variable reads from public IPs | `false` |
| `N8N_DOCKER_NETWORK` | Docker network name for n8n (add-on mode) | `n8n_default` |

### Full Stack Only

| Variable | Description | Default |
|----------|-------------|---------|
| `POSTGRES_USER` | PostgreSQL username | `n8n` |
| `POSTGRES_PASSWORD` | PostgreSQL password | `n8n_password` |
| `POSTGRES_DB` | PostgreSQL database name | `n8n` |
| `N8N_PORT` | n8n host port | `5678` |
| `GENERIC_TIMEZONE` | Timezone for n8n | `UTC` |

## Generating Credentials

### n8n API Key

1. Open your n8n instance
2. Navigate to **Settings** > **API**
3. Click **Create API Key**
4. Copy the key and set it as `N8N_API_KEY`

### GitHub Personal Access Token

1. Go to [github.com/settings/tokens/new](https://github.com/settings/tokens/new?scopes=repo)
2. Name it something like `n8n-propack`
3. Select the **repo** scope (full control of private repositories)
4. Click **Generate token**
5. Copy and set it as `GITHUB_TOKEN`

### Propack API Key

Generate a random key:

```bash
openssl rand -hex 16
```

Set it as `PROPACK_API_KEY`. Include it in API requests as the `x-propack-api-key` header.

## API Endpoints

Once running, the following endpoints are available:

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Health check (no auth required) |
| POST | `/api/sync` | Trigger full sync |
| POST | `/api/sync/:id` | Sync a single workflow |
| GET | `/api/sync/status` | Get sync status |
| POST | `/api/restore/:id` | Restore workflow from GitHub |
| POST | `/api/restore/:id/:sha` | Restore from specific commit |
| GET | `/api/workflows` | List n8n workflows |
| GET | `/api/workflows/:id/history` | Get workflow git history |
| POST | `/api/queue/enqueue` | Enqueue a job |
| GET | `/api/queue/jobs` | List queue jobs |
| GET | `/api/queue/stats` | Queue statistics |
| GET | `/api/vars` | Get all variables (network-guarded) |
| PUT | `/api/vars/:key` | Set a variable (API key required) |
| DELETE | `/api/vars/:key` | Delete a variable (API key required) |

All `/api/*` endpoints require the `x-propack-api-key` header (if `PROPACK_API_KEY` is set), except variable read endpoints which use network-based access control instead.

## Troubleshooting

### propack can't reach n8n

**Symptoms:** Health check shows `n8n: false`, sync fails.

**Fixes:**
- Verify `N8N_API_URL` is correct and accessible from the propack container
- If n8n is in Docker: ensure both are on the same Docker network
- If n8n is on the host: use `http://host.docker.internal:5678/api/v1`
- Test connectivity: `docker exec n8n-propack curl -s http://n8n:5678/healthz`

### propack can't reach GitHub

**Symptoms:** Health check shows `github: false`, sync fails.

**Fixes:**
- Verify `GITHUB_TOKEN` is correct and has the `repo` scope
- Check if the token has expired
- Ensure the container has internet access: `docker exec n8n-propack curl -s https://api.github.com`

### Port already in use

**Symptoms:** Container fails to start with "address already in use."

**Fix:** Change `PROPACK_PORT` in `.env` to an available port.

### Database errors

**Symptoms:** Startup fails with SQLite errors.

**Fixes:**
- Ensure the `/data` volume is writable: `docker exec n8n-propack ls -la /data`
- Remove and recreate the volume: `docker volume rm propack-data`

### Container keeps restarting

Check logs:
```bash
docker logs n8n-propack --tail 50
```

Common causes:
- Missing required environment variables (`N8N_API_KEY`, `GITHUB_TOKEN`, `GITHUB_REPO`)
- n8n not reachable at startup (check `N8N_API_URL`)
- Invalid GitHub token

## Updating

```bash
bash /opt/n8n-propack/scripts/update.sh
```

Or manually:

```bash
cd /opt/n8n-propack
git pull origin main
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env build --no-cache
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env up -d
```

## Uninstalling

```bash
bash /opt/n8n-propack/scripts/uninstall.sh
```

The script will ask before removing data volumes or the installation directory.

Manual removal:

```bash
cd /opt/n8n-propack
docker compose -f docker/docker-compose.propack.yml --env-file docker/.env down
docker volume rm propack-data   # Optional: removes all data
rm -rf /opt/n8n-propack
```

## Security Notes

- The `.env` file contains secrets (API keys, tokens). It is created with `chmod 600` (owner-only read/write)
- The Docker container runs as a non-root user (`propack`)
- Set `PROPACK_API_KEY` in production to protect all API endpoints
- Variable reads are restricted to private IPs by default (Docker internal networks pass automatically)
- Sensitive variables are encrypted with AES-256-GCM; set `PROPACK_ENCRYPTION_KEY` to enable
- The Docker socket is not exposed to the container
- propack only needs outbound access to n8n (internal network) and GitHub (HTTPS)
- SQLite data is stored in a named Docker volume (`propack-data`)
