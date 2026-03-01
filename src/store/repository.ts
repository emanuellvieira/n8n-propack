import type Database from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import { StoreError } from '../core/errors.js';
import { encryptValue, decryptValue, isEncryptedValue } from './encryption.js';
import { variableKeySchema } from './types.js';
import type { Variable, VariableInput, VariableSummary, VariableRow, BulkResult } from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function maskValue(value: string, sensitive: boolean): string {
  if (sensitive) return '[ENCRYPTED]';
  if (value.length <= 8) return '****';
  return value.slice(0, 4) + '****';
}

function rowToVariable(row: VariableRow, decryptedValue: string): Variable {
  return {
    key: row.key,
    value: decryptedValue,
    sensitive: row.sensitive === 1,
    description: row.description ?? undefined,
    category: row.category ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSummary(row: VariableRow): VariableSummary {
  return {
    key: row.key,
    value: maskValue(row.value, row.sensitive === 1),
    sensitive: row.sensitive === 1,
    description: row.description ?? undefined,
    category: row.category ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class VariableRepository {
  private readonly db: Database.Database;
  private readonly log: Logger;
  private readonly encryptionKey: string | undefined;

  constructor(db: Database.Database, logger: Logger, encryptionKey?: string) {
    this.db = db;
    this.log = logger.child({ component: 'variable-store' });
    this.encryptionKey = encryptionKey;
  }

  // -----------------------------------------------------------------------
  // Read
  // -----------------------------------------------------------------------

  async get(key: string): Promise<Variable | null> {
    const row = this.db.prepare('SELECT * FROM variables WHERE key = ?').get(key) as VariableRow | undefined;
    if (!row) return null;
    return this.decryptRow(row);
  }

  async getAll(): Promise<Variable[]> {
    const rows = this.db.prepare('SELECT * FROM variables ORDER BY key').all() as VariableRow[];
    return Promise.all(rows.map((r) => this.decryptRow(r)));
  }

  async getByCategory(category: string): Promise<Variable[]> {
    const rows = this.db.prepare('SELECT * FROM variables WHERE category = ? ORDER BY key')
      .all(category) as VariableRow[];
    return Promise.all(rows.map((r) => this.decryptRow(r)));
  }

  async getByKeys(keys: string[]): Promise<Variable[]> {
    if (keys.length === 0) return [];
    const placeholders = keys.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT * FROM variables WHERE key IN (${placeholders}) ORDER BY key`)
      .all(...keys) as VariableRow[];
    return Promise.all(rows.map((r) => this.decryptRow(r)));
  }

  // -----------------------------------------------------------------------
  // Write
  // -----------------------------------------------------------------------

  async set(input: VariableInput): Promise<Variable> {
    const parsed = variableKeySchema.safeParse(input.key);
    if (!parsed.success) {
      throw new StoreError(`Invalid variable key "${input.key}": ${parsed.error.errors[0]?.message ?? 'invalid'}`, 400);
    }

    let storedValue = input.value;
    if (input.sensitive) {
      if (!this.encryptionKey) {
        throw new StoreError(
          'Cannot create sensitive variable: PROPACK_ENCRYPTION_KEY is not configured',
          400,
        );
      }
      storedValue = await encryptValue(input.value, this.encryptionKey, input.key);
    }

    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT created_at FROM variables WHERE key = ?').get(input.key) as { created_at: string } | undefined;
    const createdAt = existing?.created_at ?? now;

    this.db.prepare(`
      INSERT INTO variables (key, value, sensitive, description, category, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        sensitive = excluded.sensitive,
        description = excluded.description,
        category = excluded.category,
        updated_at = excluded.updated_at
    `).run(
      input.key,
      storedValue,
      input.sensitive ? 1 : 0,
      input.description ?? null,
      input.category ?? null,
      createdAt,
      now,
    );

    this.log.debug({ key: input.key, sensitive: input.sensitive }, 'Variable set');

    return {
      key: input.key,
      value: input.value,
      sensitive: input.sensitive,
      description: input.description,
      category: input.category,
      createdAt,
      updatedAt: now,
    };
  }

  delete(key: string): boolean {
    const result = this.db.prepare('DELETE FROM variables WHERE key = ?').run(key);
    if (result.changes > 0) {
      this.log.debug({ key }, 'Variable deleted');
      return true;
    }
    return false;
  }

  async bulkSet(inputs: VariableInput[], overwrite: boolean): Promise<BulkResult> {
    const result: BulkResult = { created: 0, updated: 0, skipped: 0 };

    for (const input of inputs) {
      const exists = this.exists(input.key);
      if (exists && !overwrite) {
        result.skipped++;
        continue;
      }
      await this.set(input);
      if (exists) result.updated++;
      else result.created++;
    }

    return result;
  }

  // -----------------------------------------------------------------------
  // Query
  // -----------------------------------------------------------------------

  exists(key: string): boolean {
    const row = this.db.prepare('SELECT 1 FROM variables WHERE key = ?').get(key);
    return !!row;
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM variables').get() as { cnt: number };
    return row.cnt;
  }

  countSensitive(): number {
    const row = this.db.prepare('SELECT COUNT(*) as cnt FROM variables WHERE sensitive = 1').get() as { cnt: number };
    return row.cnt;
  }

  listSummaries(): VariableSummary[] {
    const rows = this.db.prepare('SELECT * FROM variables ORDER BY key').all() as VariableRow[];
    return rows.map(toSummary);
  }

  // -----------------------------------------------------------------------
  // Flat object (the key method for GET /api/vars)
  // -----------------------------------------------------------------------

  async toFlatObject(filter?: { category?: string; keys?: string[] }): Promise<Record<string, string>> {
    let vars: Variable[];
    if (filter?.keys && filter.keys.length > 0) {
      vars = await this.getByKeys(filter.keys);
    } else if (filter?.category) {
      vars = await this.getByCategory(filter.category);
    } else {
      vars = await this.getAll();
    }

    const obj: Record<string, string> = {};
    for (const v of vars) {
      obj[v.key] = v.value;
    }
    return obj;
  }

  // -----------------------------------------------------------------------
  // Export
  // -----------------------------------------------------------------------

  async exportAll(includeSensitive: boolean): Promise<Variable[]> {
    const rows = this.db.prepare('SELECT * FROM variables ORDER BY key').all() as VariableRow[];
    const vars: Variable[] = [];

    for (const row of rows) {
      if (row.sensitive === 1 && !includeSensitive) {
        vars.push(rowToVariable(row, '[ENCRYPTED]'));
      } else {
        vars.push(await this.decryptRow(row));
      }
    }

    return vars;
  }

  // -----------------------------------------------------------------------
  // Internal
  // -----------------------------------------------------------------------

  private async decryptRow(row: VariableRow): Promise<Variable> {
    let value = row.value;
    if (row.sensitive === 1 && isEncryptedValue(row.value)) {
      if (!this.encryptionKey) {
        value = '[ENCRYPTED]';
      } else {
        try {
          value = await decryptValue(row.value, this.encryptionKey, row.key);
        } catch (err) {
          this.log.warn({ key: row.key, err }, 'Failed to decrypt variable');
          value = '[DECRYPT_ERROR]';
        }
      }
    }
    return rowToVariable(row, value);
  }
}
