#!/usr/bin/env node

import { readFileSync, readSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';
import pino from 'pino';
import { config as loadDotenv } from 'dotenv';
import { VariableRepository } from '../store/repository.js';
import type { VariableInput } from '../store/types.js';

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

loadDotenv();

const USAGE = `
Usage: propack-vars <command> [options]

Commands:
  set <KEY> <VALUE> [-s] [-d "desc"] [-c "cat"]   Set a variable (use - for stdin)
  get <KEY>                                        Get a variable value
  list [--category <cat>] [--show-values]          List all variables
  delete <KEY>                                     Delete a variable
  import <file.json>                               Bulk import from JSON file
  export [--include-sensitive]                      Export all variables as JSON
  env-sync <.env-file>                             Import variables from a .env file
  count                                            Show variable count

Options:
  -s, --sensitive            Mark variable as sensitive (encrypted)
  -d, --description <text>   Description for the variable
  -c, --category <name>      Category for the variable
  --show-values              Show actual values in list (default: masked)
  --include-sensitive        Include decrypted sensitive values in export
  --db <path>                Path to SQLite database (default: ./data/propack.db)

Environment:
  PROPACK_ENCRYPTION_KEY     Master encryption key (required for sensitive vars)
  QUEUE_SQLITE_PATH          Alternative database path
`.trim();

// ---------------------------------------------------------------------------
// ANSI helpers (no deps)
// ---------------------------------------------------------------------------

const isColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = {
  reset: isColor ? '\x1b[0m' : '',
  bold: isColor ? '\x1b[1m' : '',
  dim: isColor ? '\x1b[2m' : '',
  green: isColor ? '\x1b[32m' : '',
  yellow: isColor ? '\x1b[33m' : '',
  red: isColor ? '\x1b[31m' : '',
  cyan: isColor ? '\x1b[36m' : '',
};

function die(msg: string): never {
  process.stderr.write(`${c.red}Error:${c.reset} ${msg}\n`);
  process.exit(1);
}

function ok(msg: string): void {
  process.stdout.write(`${c.green}✓${c.reset} ${msg}\n`);
}

// ---------------------------------------------------------------------------
// DB connection
// ---------------------------------------------------------------------------

function openRepo(dbPath?: string): VariableRepository {
  const resolved = resolve(
    dbPath ??
    process.env.QUEUE_SQLITE_PATH ??
    './data/propack.db',
  );

  if (!existsSync(resolved)) {
    die(`Database not found: ${resolved}\nRun propack at least once to initialize the database.`);
  }

  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  const logger = pino({ level: 'silent' });
  return new VariableRepository(db, logger, process.env.PROPACK_ENCRYPTION_KEY);
}

// ---------------------------------------------------------------------------
// Stdin reader
// ---------------------------------------------------------------------------

function readStdin(): string {
  const chunks: Buffer[] = [];
  const fd = 0;
  const buf = Buffer.alloc(4096);
  let n: number;
  try {
    while ((n = readSync(fd, buf)) > 0) {
      chunks.push(buf.subarray(0, n));
    }
  } catch {
    // EOF
  }
  return Buffer.concat(chunks).toString('utf-8').trim();
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdSet(args: string[]): Promise<void> {
  let key: string | undefined;
  let value: string | undefined;
  let sensitive = false;
  let description: string | undefined;
  let category: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-s' || arg === '--sensitive') {
      sensitive = true;
    } else if (arg === '-d' || arg === '--description') {
      description = args[++i];
    } else if (arg === '-c' || arg === '--category') {
      category = args[++i];
    } else if (arg === '--db') {
      dbPath = args[++i];
    } else if (!key) {
      key = arg;
    } else if (!value) {
      value = arg;
    }
  }

  if (!key) die('Missing KEY argument');
  if (!value) die('Missing VALUE argument');

  // Support stdin: propack-vars set KEY - -s
  if (value === '-') {
    value = readStdin();
    if (!value) die('No value read from stdin');
  }

  const repo = openRepo(dbPath);
  const result = await repo.set({
    key,
    value,
    sensitive,
    description,
    category,
  });

  ok(`${result.key} = ${sensitive ? '[ENCRYPTED]' : result.value}`);
}

async function cmdGet(args: string[]): Promise<void> {
  let key: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
    if (!key) key = args[i];
  }

  if (!key) die('Missing KEY argument');

  const repo = openRepo(dbPath);
  const v = await repo.get(key);
  if (!v) die(`Variable '${key}' not found`);
  process.stdout.write(v.value + '\n');
}

async function cmdList(args: string[]): Promise<void> {
  let showValues = false;
  let category: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--show-values') { showValues = true; continue; }
    if (args[i] === '--category') { category = args[++i]; continue; }
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
  }

  const repo = openRepo(dbPath);

  if (showValues) {
    const filter = category ? { category } : undefined;
    const flat = await repo.toFlatObject(filter);
    const entries = Object.entries(flat);
    if (entries.length === 0) {
      process.stdout.write('No variables found.\n');
      return;
    }

    const maxKey = Math.max(...entries.map(([k]) => k.length));
    for (const [k, v] of entries) {
      process.stdout.write(`  ${c.cyan}${k.padEnd(maxKey)}${c.reset}  ${v}\n`);
    }
    process.stdout.write(`\n${c.dim}${entries.length} variable(s)${c.reset}\n`);
  } else {
    const summaries = repo.listSummaries();
    const filtered = category ? summaries.filter((s) => s.category === category) : summaries;

    if (filtered.length === 0) {
      process.stdout.write('No variables found.\n');
      return;
    }

    const maxKey = Math.max(...filtered.map((s) => s.key.length));
    for (const s of filtered) {
      const sens = s.sensitive ? ` ${c.yellow}[sensitive]${c.reset}` : '';
      const cat = s.category ? ` ${c.dim}(${s.category})${c.reset}` : '';
      const desc = s.description ? ` ${c.dim}— ${s.description}${c.reset}` : '';
      process.stdout.write(`  ${c.cyan}${s.key.padEnd(maxKey)}${c.reset}  ${s.value}${sens}${cat}${desc}\n`);
    }
    process.stdout.write(`\n${c.dim}${filtered.length} variable(s)${c.reset}\n`);
  }
}

function cmdDelete(args: string[]): void {
  let key: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
    if (!key) key = args[i];
  }

  if (!key) die('Missing KEY argument');

  const repo = openRepo(dbPath);
  const deleted = repo.delete(key);
  if (!deleted) die(`Variable '${key}' not found`);
  ok(`Deleted ${key}`);
}

async function cmdImport(args: string[]): Promise<void> {
  let filePath: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
    if (!filePath) filePath = args[i];
  }

  if (!filePath) die('Missing file path argument');

  const resolved = resolve(filePath);
  if (!existsSync(resolved)) die(`File not found: ${resolved}`);

  const data = JSON.parse(readFileSync(resolved, 'utf-8')) as {
    variables?: VariableInput[];
    overwrite?: boolean;
  };

  if (!data.variables || !Array.isArray(data.variables)) {
    die('JSON file must contain a "variables" array');
  }

  const repo = openRepo(dbPath);
  const result = await repo.bulkSet(data.variables, data.overwrite ?? false);
  ok(`Imported: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped`);
}

async function cmdExport(args: string[]): Promise<void> {
  let includeSensitive = false;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--include-sensitive') { includeSensitive = true; continue; }
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
  }

  const repo = openRepo(dbPath);
  const vars = await repo.exportAll(includeSensitive);
  process.stdout.write(JSON.stringify({ variables: vars }, null, 2) + '\n');
}

async function cmdEnvSync(args: string[]): Promise<void> {
  let filePath: string | undefined;
  let dbPath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
    if (!filePath) filePath = args[i];
  }

  if (!filePath) die('Missing .env file path argument');

  const resolved = resolve(filePath);
  if (!existsSync(resolved)) die(`File not found: ${resolved}`);

  const content = readFileSync(resolved, 'utf-8');
  const inputs: VariableInput[] = [];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 1) continue;

    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();

    // Strip surrounding quotes
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }

    inputs.push({
      key,
      value,
      sensitive: false,
      description: `Imported from ${filePath}`,
    });
  }

  if (inputs.length === 0) die('No variables found in .env file');

  const repo = openRepo(dbPath);
  const result = await repo.bulkSet(inputs, true);
  ok(`Synced from ${filePath}: ${result.created} created, ${result.updated} updated`);
}

function cmdCount(args: string[]): void {
  let dbPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--db') { dbPath = args[++i]; continue; }
  }

  const repo = openRepo(dbPath);
  const total = repo.count();
  const sensitive = repo.countSensitive();
  process.stdout.write(`${total} variable(s), ${sensitive} sensitive\n`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const rest = args.slice(1);

  switch (command) {
    case 'set':    return cmdSet(rest);
    case 'get':    return cmdGet(rest);
    case 'list':   return cmdList(rest);
    case 'delete': return cmdDelete(rest);
    case 'import': return cmdImport(rest);
    case 'export': return cmdExport(rest);
    case 'env-sync': return cmdEnvSync(rest);
    case 'count':  return cmdCount(rest);
    case '--help':
    case '-h':
    case 'help':
      process.stdout.write(USAGE + '\n');
      return;
    default:
      if (command) process.stderr.write(`Unknown command: ${command}\n\n`);
      process.stdout.write(USAGE + '\n');
      process.exit(command ? 1 : 0);
  }
}

main().catch((err: unknown) => {
  die(err instanceof Error ? err.message : String(err));
});
