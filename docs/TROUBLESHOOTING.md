# Troubleshooting

## Startup Issues

### "Cannot reach n8n API"

```
Fatal startup error: n8n initialization failed: Cannot reach n8n API.
```

**Causes:**
- n8n is not running
- Wrong `N8N_API_URL`
- Invalid `N8N_API_KEY`
- Network issue between propack and n8n

**Fixes:**
1. Verify n8n is running: `curl http://localhost:5678/healthz`
2. Check the URL format includes `/api/v1`: `http://localhost:5678/api/v1`
3. If using Docker, use the container name: `http://n8n:5678/api/v1`
4. If n8n runs on the host: `http://host.docker.internal:5678/api/v1`
5. Regenerate the API key in n8n: Settings > API > Create API Key

### "Cannot reach GitHub API"

```
Fatal startup error: github initialization failed: Cannot reach GitHub API.
```

**Causes:**
- Invalid or expired `GITHUB_TOKEN`
- Token doesn't have `repo` scope
- No internet access from the container

**Fixes:**
1. Verify the token: `curl -H "Authorization: Bearer YOUR_TOKEN" https://api.github.com/user`
2. Create a new token with `repo` scope: https://github.com/settings/tokens/new?scopes=repo
3. Check internet access: `docker exec n8n-propack curl -s https://api.github.com`

### "Invalid configuration"

```
ConfigError: Invalid configuration
  - n8n.apiKey: String must contain at least 1 character(s)
```

**Fix:** Check that all required environment variables are set in your `.env` file or Docker environment.

### Port already in use

```
Error: listen EADDRINUSE: address already in use :::3500
```

**Fix:** Change `PROPACK_PORT` to an available port, or stop the process using port 3500:
```bash
lsof -i :3500
kill <PID>
```

## Sync Issues

### Sync returns "unchanged" for everything

**Causes:**
- Workflows haven't been modified in n8n since the last sync
- Sync state is stale

**Debug:**
```bash
# Check sync status
curl http://localhost:3500/api/sync/status -H 'x-propack-api-key: YOUR_KEY'

# Force a full sync
curl -X POST http://localhost:3500/api/sync -H 'x-propack-api-key: YOUR_KEY'
```

### "Sync already in progress" (409)

A previous sync is still running.

**Fix:** Wait for it to complete. Check status with `GET /api/sync/status`.

### Workflows appear on GitHub but with empty content

**Cause:** n8n API returned workflows without node data.

**Fix:** Ensure your n8n API key has full access. Some restricted keys may not return complete workflow data.

## Queue Issues

### Jobs stuck in "running" state

**Cause:** The worker crashed or was restarted while processing jobs.

**Fix:** Restart the service. Running jobs from a previous session won't be automatically retried. You can manually retry them:
```bash
# List running jobs
curl 'http://localhost:3500/api/queue/jobs?status=running' -H 'x-propack-api-key: YOUR_KEY'
```

### Jobs fail immediately

**Cause:** n8n workflow doesn't exist, is inactive, or has errors.

**Debug:**
1. Check the job error: `GET /api/queue/jobs/:id`
2. Verify the workflow exists in n8n
3. Try activating the workflow manually in n8n

### Queue cleanup not running

The cleanup scheduler runs at midnight daily by default. You can trigger it manually:

```bash
curl -X DELETE http://localhost:3500/api/queue/completed \
  -H 'x-propack-api-key: YOUR_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"olderThanDays": 7}'
```

## Variables Store Issues

### "Cannot create sensitive variable: PROPACK_ENCRYPTION_KEY is not configured"

**Cause:** You tried to create a sensitive (encrypted) variable but `PROPACK_ENCRYPTION_KEY` is not set.

**Fix:**
```bash
# Generate a key
openssl rand -hex 32

# Add to .env
PROPACK_ENCRYPTION_KEY=your-generated-key-here

# Restart propack
docker compose restart propack
```

### GET /api/vars returns 403 Forbidden

```json
{ "error": "Forbidden", "message": "Variable reads restricted to internal network..." }
```

**Cause:** The request came from a public IP. Variable reads are restricted to private networks by default.

**Fixes:**
1. Ensure the request comes from within the Docker network (n8n to propack)
2. If n8n and propack are on different networks, add them to a shared Docker network
3. For testing, set `VARS_ALLOW_EXTERNAL=true` (not recommended for production)

### Variables show as [ENCRYPTED] or [DECRYPT_ERROR]

**Cause:** `PROPACK_ENCRYPTION_KEY` is missing or was changed after variables were encrypted.

**Fix:** Ensure the key matches the one used when variables were created. If the key was lost, encrypted variables cannot be recovered — delete and recreate them.

### PUT /api/vars returns 400 for key format

Variable keys must be `UPPER_SNAKE_CASE` (e.g., `MY_API_KEY`), 2-50 characters, start with a letter, and not start with `N8N_` or `PROPACK_`.

### propack-vars CLI can't find database

```
Error: Database not found: ./data/propack.db
```

**Fix:** Point the CLI to the correct database path:
```bash
propack-vars list --db /path/to/your/propack.db
```

## Docker Issues

### Container keeps restarting

```bash
# Check logs
docker logs n8n-propack --tail 100

# Common causes:
# - Missing environment variables
# - n8n not reachable at startup
# - Invalid GitHub token
```

### Permission denied on /data volume

```
Error: SQLITE_CANTOPEN: unable to open database file
```

**Fix:**
```bash
# Fix volume permissions
docker exec -u root n8n-propack chown -R propack:propack /data

# Or recreate the volume
docker compose down
docker volume rm propack-data
docker compose up -d
```

### Cannot connect to n8n on the same host

If n8n runs on the host (not Docker), use `host.docker.internal`:

```env
N8N_API_URL=http://host.docker.internal:5678/api/v1
```

On Linux, you may also need `--add-host=host.docker.internal:host-gateway` in the compose file.

## Health Check Issues

### Health endpoint returns "degraded"

Check which component is failing:

```bash
curl http://localhost:3500/health | jq
```

```json
{
  "status": "degraded",
  "checks": {
    "n8n": false,
    "github": true,
    "database": true
  }
}
```

Then fix the failing component (n8n connection in this example).

## Logging

### Enable debug logging

```env
# In .env
LOGGING_LEVEL=debug
```

Or in `config.yaml`:
```yaml
logging:
  level: debug
  pretty: true
```

### View Docker logs

```bash
# Follow logs
docker logs -f n8n-propack

# Last 100 lines
docker logs --tail 100 n8n-propack

# With timestamps
docker logs -t n8n-propack
```

## Getting Help

1. Check this troubleshooting guide
2. Search [existing issues](https://github.com/emanuellvieira/n8n-propack/issues)
3. Open a [bug report](https://github.com/emanuellvieira/n8n-propack/issues/new?template=bug_report.md) with:
   - n8n-propack version
   - n8n version
   - Deployment method (Docker / bare metal)
   - Relevant logs
