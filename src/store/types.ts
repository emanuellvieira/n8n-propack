import { z } from 'zod';

// ---------------------------------------------------------------------------
// Variable key validation
// ---------------------------------------------------------------------------

/** Reserved prefixes that cannot be used for variable keys. */
const RESERVED_PREFIXES = ['N8N_', 'PROPACK_'];

export const variableKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,49}$/, 'Must be UPPER_SNAKE_CASE, 2-50 chars, start with letter')
  .refine(
    (key) => !RESERVED_PREFIXES.some((p) => key.startsWith(p)),
    { message: 'Keys starting with N8N_ or PROPACK_ are reserved' },
  );

export const variableValueSchema = z.string().max(10_000);

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

export interface Variable {
  key: string;
  value: string;
  sensitive: boolean;
  description?: string;
  category?: string;
  createdAt: string;
  updatedAt: string;
}

export type VariableInput = Omit<Variable, 'createdAt' | 'updatedAt'>;

export interface VariableSummary {
  key: string;
  value: string; // "[ENCRYPTED]" or "sk-****"
  sensitive: boolean;
  description?: string;
  category?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BulkImport {
  variables: VariableInput[];
  overwrite?: boolean;
}

export interface BulkResult {
  created: number;
  updated: number;
  skipped: number;
}

// ---------------------------------------------------------------------------
// API request schemas
// ---------------------------------------------------------------------------

export const putVariableSchema = z.object({
  value: variableValueSchema,
  sensitive: z.boolean().default(false),
  description: z.string().max(500).optional(),
  category: z.string().max(100).optional(),
});

export const bulkImportSchema = z.object({
  variables: z.array(z.object({
    key: variableKeySchema,
    value: variableValueSchema,
    sensitive: z.boolean().default(false),
    description: z.string().max(500).optional(),
    category: z.string().max(100).optional(),
  })).min(1).max(500),
  overwrite: z.boolean().default(false),
});

export const exportSchema = z.object({
  includeSensitive: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// Internal DB row
// ---------------------------------------------------------------------------

export interface VariableRow {
  key: string;
  value: string;
  sensitive: number; // SQLite integer boolean: 0 | 1
  description: string | null;
  category: string | null;
  created_at: string;
  updated_at: string;
}
