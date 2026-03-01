# Global Variables Store

The Variables Store gives n8n Community Edition workflows access to shared API keys, tokens, and configuration values — equivalent to the `$vars` feature that requires an Enterprise license.

## How it works

- Variables are stored in ProPack's SQLite database with optional AES-256-GCM encryption for sensitive values
- Workflows fetch variables via a simple `GET /api/vars` HTTP request (no API key needed from internal networks)
- Write operations (PUT, DELETE) require the `x-propack-api-key` header
- A CLI tool (`propack-vars`) provides terminal-based management

## Quick start

### 1. Set variables

```bash
# Via CLI (direct SQLite, works offline)
propack-vars set OPENAI_API_KEY sk-abc123 -s -c "api-keys"
propack-vars set WEBHOOK_URL https://example.com/hook -d "Main webhook"

# Via API
curl -X PUT http://localhost:3100/api/vars/OPENAI_API_KEY \
  -H "x-propack-api-key: YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"value": "sk-abc123", "sensitive": true, "category": "api-keys"}'
```

### 2. Read from n8n workflows

In any n8n workflow, add an **HTTP Request** node:

| Setting | Value |
|---------|-------|
| Method | GET |
| URL | `http://propack:3100/api/vars` |
| Authentication | None (network-guarded) |

The response is a flat JSON object:
```json
{
  "OPENAI_API_KEY": "sk-abc123",
  "WEBHOOK_URL": "https://example.com/hook"
}
```

Access individual values with `{{ $json.OPENAI_API_KEY }}`.

### 3. Use the sub-workflow template

Import `templates/propack-vars-loader.json` into n8n. Then call it from any workflow using the **Execute Workflow** node. This approach centralizes the HTTP call.

## Configuration

| Environment Variable | Description | Default |
|---------------------|-------------|---------|
| `PROPACK_ENCRYPTION_KEY` | Master key for encrypting sensitive variables (min 32 chars) | _(none — sensitive vars disabled)_ |
| `VARS_ALLOW_EXTERNAL` | Set to `true` to allow variable reads from public IPs | `false` |

### config.yaml

```yaml
store:
  encryptionKey: "your-32-character-minimum-key-here!"
  allowExternalReads: false
```

## API Reference

### Read endpoints (no API key, network-guarded)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/vars` | Flat `{ KEY: value }` object |
| GET | `/api/vars?category=api-keys` | Filter by category |
| GET | `/api/vars?keys=KEY1,KEY2` | Filter by specific keys |
| GET | `/api/vars/:key` | Single value as `text/plain` |
| GET | `/api/vars/_meta` | Metadata array (values masked) |

### Write endpoints (require `x-propack-api-key`)

| Method | Path | Body |
|--------|------|------|
| PUT | `/api/vars/:key` | `{ value, sensitive?, description?, category? }` |
| DELETE | `/api/vars/:key` | — |
| POST | `/api/vars/_bulk` | `{ variables: [...], overwrite?: boolean }` |
| POST | `/api/vars/_export` | `{ includeSensitive?: boolean }` |

### Variable key rules

- Must be `UPPER_SNAKE_CASE` (regex: `/^[A-Z][A-Z0-9_]{1,49}$/`)
- 2-50 characters, starts with a letter
- Cannot start with `N8N_` or `PROPACK_` (reserved prefixes)
- Value max length: 10,000 characters

## CLI Reference

```bash
propack-vars set <KEY> <VALUE> [-s] [-d "desc"] [-c "cat"]
propack-vars get <KEY>
propack-vars list [--category <cat>] [--show-values]
propack-vars delete <KEY>
propack-vars import <file.json>
propack-vars export [--include-sensitive]
propack-vars env-sync <.env-file>
propack-vars count
```

### Options

| Flag | Description |
|------|-------------|
| `-s`, `--sensitive` | Encrypt the variable value |
| `-d`, `--description` | Add a description |
| `-c`, `--category` | Assign a category |
| `--db <path>` | Override database path |
| `--show-values` | Show actual values in list |
| `--include-sensitive` | Include decrypted values in export |

### Stdin support

```bash
echo "sk-secret-key" | propack-vars set API_KEY - -s
cat secret.txt | propack-vars set CERT_PEM - -s -c "certs"
```

### Bulk import JSON format

```json
{
  "variables": [
    { "key": "DB_HOST", "value": "postgres.internal", "category": "database" },
    { "key": "DB_PASSWORD", "value": "secret", "sensitive": true, "category": "database" }
  ],
  "overwrite": false
}
```

## Security

### Encryption
- AES-256-GCM with per-variable HKDF key derivation
- Each variable gets a unique derived key (compromising one doesn't reveal others)
- Format: `enc.v1.<base64(iv + ciphertext + authTag)>`

### Network guard
- Read endpoints only accept requests from private IPs by default
- Private ranges: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`
- Set `VARS_ALLOW_EXTERNAL=true` to disable the restriction
- Write endpoints always require the `x-propack-api-key` header regardless of IP

### Docker / docker-compose
In a typical Docker Compose setup, `propack` and `n8n` are on the same Docker network. Requests from n8n use the internal Docker IP (172.x.x.x), which passes the network guard automatically.
