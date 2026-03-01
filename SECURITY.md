# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 0.1.x   | Yes       |

## Reporting a Vulnerability

If you discover a security vulnerability, please report it responsibly:

1. **Do not** open a public issue
2. Email **security@propack.dev** or use [GitHub's private vulnerability reporting](https://github.com/emanuellvieira/n8n-propack/security/advisories/new)
3. Include:
   - Description of the vulnerability
   - Steps to reproduce
   - Potential impact
   - Suggested fix (if any)

We will acknowledge receipt within 48 hours and aim to release a fix within 7 days for critical issues.

## Security Best Practices

When deploying n8n-propack:

- **Always set `PROPACK_API_KEY`** — without it, all API endpoints are unprotected
- **Restrict network access** — propack only needs to reach n8n (internal) and GitHub (HTTPS)
- **Use Docker** — the container runs as a non-root user with minimal permissions
- **Protect `.env` files** — set permissions to `600` (owner-only read/write)
- **Rotate tokens** — periodically rotate your GitHub token and n8n API key
- **Keep updated** — run `scripts/update.sh` regularly to get security patches
