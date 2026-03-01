import { createHash } from 'node:crypto';
import type { N8nWorkflow } from '../n8n/client.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DiffResult {
  changed: boolean;
  patch?: Record<string, unknown>;
}

/** Workflow shape after stripping volatile fields. */
export type NormalizedWorkflow = Omit<
  N8nWorkflow,
  'updatedAt' | 'createdAt' | 'versionId' | 'staticData'
>;

// ---------------------------------------------------------------------------
// Volatile fields that change between reads without meaningful edits.
// ---------------------------------------------------------------------------

const VOLATILE_KEYS = new Set([
  'updatedAt',
  'createdAt',
  'versionId',
  'staticData',
  'statistics',
]);

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Strip volatile / timestamp fields so that only semantically meaningful
 * parts of the workflow remain.  The result is safe to hash and compare.
 */
export function normalizeWorkflow(workflow: N8nWorkflow): NormalizedWorkflow {
  return stripVolatile(workflow) as NormalizedWorkflow;
}

/**
 * Produce a deterministic SHA-256 hex digest of a normalised workflow (or any
 * JSON-serialisable value).
 */
export function hashWorkflow(normalized: NormalizedWorkflow): string {
  const json = JSON.stringify(normalized, sortedReplacer);
  return createHash('sha256').update(json, 'utf-8').digest('hex');
}

/**
 * Compare a local n8n workflow with a remote JSON string from GitHub.
 *
 * Returns `{ changed: false }` when both sides are equivalent after
 * normalisation, or `{ changed: true, patch }` with a shallow description
 * of what differs.
 */
export function diffWorkflows(
  local: N8nWorkflow,
  remoteJson: string,
): DiffResult {
  const normalizedLocal = normalizeWorkflow(local);
  const localHash = hashWorkflow(normalizedLocal);

  let normalizedRemote: NormalizedWorkflow;
  try {
    const parsed = JSON.parse(remoteJson) as N8nWorkflow;
    normalizedRemote = normalizeWorkflow(parsed);
  } catch {
    return { changed: true, patch: { error: 'remote JSON unparseable' } };
  }

  const remoteHash = hashWorkflow(normalizedRemote);

  if (localHash === remoteHash) {
    return { changed: false };
  }

  const patch: Record<string, unknown> = {};
  const allKeys = new Set([
    ...Object.keys(normalizedLocal),
    ...Object.keys(normalizedRemote),
  ]);

  for (const key of allKeys) {
    const lVal = (normalizedLocal as Record<string, unknown>)[key];
    const rVal = (normalizedRemote as Record<string, unknown>)[key];
    if (JSON.stringify(lVal) !== JSON.stringify(rVal)) {
      patch[key] = { local: lVal, remote: rVal };
    }
  }

  return { changed: true, patch };
}

// ---------------------------------------------------------------------------
// File naming
// ---------------------------------------------------------------------------

/**
 * Sanitise a workflow name for use as a file name.
 *
 * "My Cool Workflow" (id 5) → "my-cool-workflow-5.json"
 */
export function sanitizeFileName(name: string, id: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')   // non-alphanumeric → hyphen
    .replace(/^-+|-+$/g, '');       // strip leading / trailing hyphens

  return `${slug || 'workflow'}-${id}.json`;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** JSON.stringify replacer that sorts object keys at every level for determinism. */
function sortedReplacer(_key: string, value: unknown): unknown {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[k] = (value as Record<string, unknown>)[k];
    }
    return sorted;
  }
  return value;
}

function stripVolatile(obj: unknown): unknown {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(stripVolatile);
  if (typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (!VOLATILE_KEYS.has(key)) {
        result[key] = stripVolatile(value);
      }
    }
    return result;
  }
  return obj;
}
