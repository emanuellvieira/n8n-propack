# Sync System

The sync system keeps your n8n workflows version-controlled in a GitHub repository.

## Overview

```
n8n workflows ←→ SyncEngine ←→ GitHub repository
                     ↕
              SyncStateManager (SQLite)
```

Every workflow gets its own JSON file on GitHub:

```
workflows/
  my-cool-workflow-42.json
  data-pipeline-15.json
  slack-notifier-7.json
```

## How Sync Works

### Push (n8n → GitHub)

1. Fetch all workflows from n8n API
2. For each workflow:
   - Strip volatile fields (`updatedAt`, `createdAt`, `versionId`, `staticData`, `statistics`)
   - Compute SHA-256 hash of the normalized, deterministically-serialized JSON
   - Compare hash with the last synced hash (stored in SQLite)
   - If changed: push to GitHub
3. For 1–2 changes: create individual commits via the Contents API
4. For 3+ changes: create a single atomic commit via the Git Data API
5. Update sync state in SQLite

### File Naming

Workflow files use a sanitized name with the n8n ID as suffix:

```
"My Cool Workflow!" (id: 42) → my-cool-workflow-42.json
```

This ensures:
- Human-readable file names
- No collisions (the ID suffix is unique)
- Valid file system characters only

### Commit Messages

| Scenario | Message |
|----------|---------|
| New workflow | `[sync] Create: My Cool Workflow` |
| Updated workflow | `[sync] Update: My Cool Workflow` |
| Deleted workflow | `[sync] Delete: My Cool Workflow` |
| Batch (3+ changes) | `[sync] Batch sync: 2 created, 1 updated` |

## Triggering Sync

### Manual (API)

```bash
# Full sync — all workflows
curl -X POST http://localhost:3500/api/sync \
  -H 'x-propack-api-key: your-key'

# Single workflow
curl -X POST http://localhost:3500/api/sync/42 \
  -H 'x-propack-api-key: your-key'
```

### Automatic (Scheduled)

Enable in configuration:

```yaml
sync:
  enabled: true
  cron: "*/30 * * * *"   # Every 30 minutes
```

Or via environment variables:
- The `AppScheduler` handles periodic sync using the configured cron

### Check Status

```bash
curl http://localhost:3500/api/sync/status \
  -H 'x-propack-api-key: your-key'
```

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

## Restore from GitHub

Roll back a workflow to any previous version:

```bash
# Restore from latest (HEAD)
curl -X POST http://localhost:3500/api/restore/42 \
  -H 'x-propack-api-key: your-key'

# Restore from specific commit
curl -X POST http://localhost:3500/api/restore/42/abc123def \
  -H 'x-propack-api-key: your-key'
```

### View History

```bash
curl http://localhost:3500/api/workflows/42/history \
  -H 'x-propack-api-key: your-key'
```

```json
{
  "workflowId": "42",
  "count": 5,
  "commits": [
    {
      "sha": "abc123",
      "message": "[sync] Update: My Cool Workflow",
      "author": "n8n-propack",
      "date": "2025-03-01T12:00:00.000Z"
    }
  ]
}
```

## Workflow Normalization

Before comparing workflows, propack normalizes them to avoid false changes:

**Stripped fields** (volatile — change without user action):
- `updatedAt`
- `createdAt`
- `versionId`
- `staticData`
- `statistics`

**Deterministic serialization:**
- All object keys are sorted recursively at every nesting level
- Produces identical JSON for semantically identical workflows
- SHA-256 hash of the result is used for change detection

## Sync State

The sync state is stored in SQLite (`sync_state` table):

| Field | Description |
|-------|-------------|
| `workflow_id` | n8n workflow ID |
| `last_synced_hash` | SHA-256 of the last synced normalized JSON |
| `last_synced_at` | When the last sync happened |
| `github_sha` | Git blob SHA on GitHub |
| `github_path` | File path in the repository |

This allows propack to:
- Skip unchanged workflows (hash comparison)
- Update existing files (needs the GitHub SHA)
- Map workflow IDs to file paths
