# Contributing to n8n-propack

Thanks for your interest in contributing! This guide will help you get started.

## Development Setup

```bash
# Clone the repo
git clone https://github.com/emanuellvieira/n8n-propack.git
cd n8n-propack

# Run the dev setup script
bash scripts/setup-dev.sh

# Or manually:
npm install
cp .env.example .env
cp config.example.yaml config.yaml
mkdir -p data

# Start in dev mode (hot-reload)
npm run dev
```

### Prerequisites

- Node.js 20+
- npm 9+
- A running n8n instance (for integration testing)
- A GitHub personal access token with `repo` scope

## Project Structure

```
src/
├── api/           # Express server, routes, middleware
│   ├── middleware/ # Auth, error handler
│   └── routes/    # health, sync, queue, workflows
├── config/        # Config loader + Zod schema
├── core/          # Logger, errors, scheduler, lifecycle
├── db/            # SQLite migrator + migrations
├── github/        # GitHub REST API client
├── n8n/           # n8n REST API client
├── queue/         # Job queue (backends, manager, worker, scheduler)
├── sync/          # Sync engine (state, differ, engine)
└── index.ts       # Entry point

tests/             # Mirrors src/ structure
```

## Code Style

- **TypeScript strict mode** — no `any`, explicit return types on exported functions
- **ESM modules** — use `.js` extension in imports (TypeScript resolves them)
- **Pino logger** — use child loggers per component: `logger.child({ component: 'name' })`
- **Error handling** — throw `PropackError` subclasses (defined in `src/core/errors.ts`)
- **No default exports** — use named exports everywhere
- **Factory pattern** — routes use `createXRouter(deps)` for dependency injection

### Naming Conventions

| Type | Convention | Example |
|------|-----------|---------|
| Files | kebab-case | `sync-engine.ts` |
| Classes | PascalCase | `SyncEngine` |
| Functions | camelCase | `createServer` |
| Constants | UPPER_SNAKE | `ATOMIC_COMMIT_THRESHOLD` |
| Interfaces | PascalCase | `ServerDeps` |

### Import Order

1. Node.js built-ins (`node:fs`, `node:path`)
2. External packages (`express`, `pino`)
3. Internal modules (`../core/errors.js`)

## Testing

```bash
# Run all tests
npm test

# Run in watch mode
npm run test:watch

# Run a specific test file
npx vitest run tests/sync/engine.test.ts
```

### Testing Guidelines

- Every source file should have a corresponding test file
- Test file location mirrors source: `src/sync/engine.ts` → `tests/sync/engine.test.ts`
- Use `vi.fn()` for mocks, `vi.stubGlobal('fetch', ...)` for HTTP client tests
- Use real SQLite databases in temp directories for database tests
- Clean up test resources in `afterEach` hooks
- Target 80%+ line coverage

### Test Patterns

```typescript
// HTTP client tests — mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// API route tests — use the test server helper
import { createTestServer } from './helpers.js';

// Database tests — use temp files
const dbPath = join(tmpdir(), `test-${randomUUID()}.db`);
```

## Making Changes

### 1. Create a Branch

```bash
git checkout -b feature/your-feature
```

### 2. Make Your Changes

- Write code following the style guide above
- Add tests for new functionality
- Update documentation if needed

### 3. Verify

```bash
npm run lint        # Must pass with zero errors
npx tsc --noEmit    # Must pass with zero errors
npm test            # Must pass with all tests green
```

### 4. Commit

Write clear, concise commit messages:

```
feat: add webhook trigger support for queue jobs
fix: handle GitHub rate limit during sync
docs: add Redis configuration example
refactor: extract shared retry logic into base client
```

### 5. Open a Pull Request

- Fill out the PR template
- Link any related issues
- Ensure CI passes

## Adding New Features

### Adding a New API Route

1. Create the route file in `src/api/routes/`
2. Use the factory pattern: `export function createXRouter(deps: XDeps)`
3. Add Zod schemas for request validation
4. Register the router in `src/api/server.ts`
5. Add tests in `tests/api/`

### Adding a New Queue Backend

1. Implement the `QueueBackend` interface from `src/queue/types.ts`
2. Add the backend file in `src/queue/backends/`
3. Add the backend option to the config schema
4. Update `QueueManager.initialize()` to support the new backend
5. Add tests

### Adding a Database Migration

1. Create a new file: `src/db/migrations/NNN_description.ts`
2. Export a `Migration` object with `id`, `name`, and `up(db)` function
3. Register it in `src/db/index.ts` in the `allMigrations` array
4. Use `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` for idempotency

## Reporting Issues

- Use the [bug report template](https://github.com/emanuellvieira/n8n-propack/issues/new?template=bug_report.md)
- Include your environment details, logs, and steps to reproduce
- For security issues, see [SECURITY.md](SECURITY.md)

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
