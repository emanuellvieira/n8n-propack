import { describe, it, expect } from 'vitest';
import type { N8nWorkflow } from '../../src/n8n/client.js';
import {
  normalizeWorkflow,
  hashWorkflow,
  diffWorkflows,
  sanitizeFileName,
} from '../../src/sync/differ.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeWorkflow(overrides: Partial<N8nWorkflow> = {}): N8nWorkflow {
  return {
    id: '1',
    name: 'Test Workflow',
    active: false,
    nodes: [{ type: 'n8n-nodes-base.start', position: [250, 300] }],
    connections: { Start: { main: [[{ node: 'End', type: 'main', index: 0 }]] } },
    settings: { executionOrder: 'v1' },
    tags: [],
    staticData: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    versionId: 'abc123',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// normalizeWorkflow
// ---------------------------------------------------------------------------

describe('normalizeWorkflow', () => {
  it('strips updatedAt, createdAt, versionId, staticData', () => {
    const wf = makeWorkflow();
    const result = normalizeWorkflow(wf);

    expect(result).not.toHaveProperty('updatedAt');
    expect(result).not.toHaveProperty('createdAt');
    expect(result).not.toHaveProperty('versionId');
    expect(result).not.toHaveProperty('staticData');
  });

  it('preserves meaningful fields', () => {
    const wf = makeWorkflow();
    const result = normalizeWorkflow(wf);

    expect(result).toHaveProperty('id', '1');
    expect(result).toHaveProperty('name', 'Test Workflow');
    expect(result).toHaveProperty('active', false);
    expect(result).toHaveProperty('nodes');
    expect(result).toHaveProperty('connections');
    expect(result).toHaveProperty('settings');
    expect(result).toHaveProperty('tags');
  });

  it('strips volatile fields from nested objects', () => {
    const wf = makeWorkflow({
      settings: {
        executionOrder: 'v1',
        statistics: { runs: 42 },
      } as Record<string, unknown>,
    });
    const result = normalizeWorkflow(wf);

    expect(result.settings).not.toHaveProperty('statistics');
    expect(result.settings).toHaveProperty('executionOrder');
  });

  it('returns identical output for workflows differing only in volatile fields', () => {
    const wf1 = makeWorkflow({
      updatedAt: '2025-01-01T00:00:00.000Z',
      versionId: 'v1',
    });
    const wf2 = makeWorkflow({
      updatedAt: '2026-06-15T12:30:00.000Z',
      versionId: 'v2',
    });

    const n1 = normalizeWorkflow(wf1);
    const n2 = normalizeWorkflow(wf2);

    expect(n1).toEqual(n2);
  });
});

// ---------------------------------------------------------------------------
// hashWorkflow
// ---------------------------------------------------------------------------

describe('hashWorkflow', () => {
  it('produces a 64-char hex string (SHA-256)', () => {
    const wf = normalizeWorkflow(makeWorkflow());
    const hash = hashWorkflow(wf);

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic — same input produces same hash', () => {
    const wf = normalizeWorkflow(makeWorkflow());
    const hash1 = hashWorkflow(wf);
    const hash2 = hashWorkflow(wf);

    expect(hash1).toBe(hash2);
  });

  it('produces same hash regardless of volatile field differences', () => {
    const wf1 = normalizeWorkflow(makeWorkflow({ versionId: 'a', updatedAt: '2025-01-01' }));
    const wf2 = normalizeWorkflow(makeWorkflow({ versionId: 'b', updatedAt: '2026-12-31' }));

    expect(hashWorkflow(wf1)).toBe(hashWorkflow(wf2));
  });

  it('produces different hashes for semantically different workflows', () => {
    const wf1 = normalizeWorkflow(makeWorkflow({ name: 'Workflow A' }));
    const wf2 = normalizeWorkflow(makeWorkflow({ name: 'Workflow B' }));

    expect(hashWorkflow(wf1)).not.toBe(hashWorkflow(wf2));
  });
});

// ---------------------------------------------------------------------------
// diffWorkflows
// ---------------------------------------------------------------------------

describe('diffWorkflows', () => {
  it('returns changed: false when workflows are equivalent', () => {
    const wf = makeWorkflow();
    const remoteJson = JSON.stringify(wf);

    const result = diffWorkflows(wf, remoteJson);
    expect(result.changed).toBe(false);
    expect(result.patch).toBeUndefined();
  });

  it('ignores volatile field differences', () => {
    const local = makeWorkflow({ updatedAt: '2025-01-01', versionId: 'a' });
    const remote = makeWorkflow({ updatedAt: '2026-12-31', versionId: 'b' });
    const remoteJson = JSON.stringify(remote);

    const result = diffWorkflows(local, remoteJson);
    expect(result.changed).toBe(false);
  });

  it('detects name changes', () => {
    const local = makeWorkflow({ name: 'New Name' });
    const remote = makeWorkflow({ name: 'Old Name' });
    const remoteJson = JSON.stringify(remote);

    const result = diffWorkflows(local, remoteJson);
    expect(result.changed).toBe(true);
    expect(result.patch).toHaveProperty('name');
  });

  it('detects node changes', () => {
    const local = makeWorkflow({ nodes: [{ type: 'new-node' }] });
    const remote = makeWorkflow({ nodes: [{ type: 'old-node' }] });
    const remoteJson = JSON.stringify(remote);

    const result = diffWorkflows(local, remoteJson);
    expect(result.changed).toBe(true);
    expect(result.patch).toHaveProperty('nodes');
  });

  it('detects active state changes', () => {
    const local = makeWorkflow({ active: true });
    const remote = makeWorkflow({ active: false });
    const remoteJson = JSON.stringify(remote);

    const result = diffWorkflows(local, remoteJson);
    expect(result.changed).toBe(true);
    expect(result.patch).toHaveProperty('active');
  });

  it('handles invalid remote JSON', () => {
    const local = makeWorkflow();
    const result = diffWorkflows(local, 'not-json');

    expect(result.changed).toBe(true);
    expect(result.patch).toHaveProperty('error');
  });
});

// ---------------------------------------------------------------------------
// sanitizeFileName
// ---------------------------------------------------------------------------

describe('sanitizeFileName', () => {
  it('converts name to slug with id suffix', () => {
    expect(sanitizeFileName('My Cool Workflow', '5')).toBe('my-cool-workflow-5.json');
  });

  it('handles special characters', () => {
    expect(sanitizeFileName('Workflow (v2) [test]', '10')).toBe('workflow-v2-test-10.json');
  });

  it('collapses consecutive special chars into single hyphen', () => {
    expect(sanitizeFileName('A---B   C', '1')).toBe('a-b-c-1.json');
  });

  it('handles empty name', () => {
    expect(sanitizeFileName('', '42')).toBe('workflow-42.json');
  });

  it('handles name with only special characters', () => {
    expect(sanitizeFileName('!!!', '7')).toBe('workflow-7.json');
  });

  it('strips leading and trailing hyphens', () => {
    expect(sanitizeFileName('  --hello-- ', '3')).toBe('hello-3.json');
  });

  it('handles unicode characters', () => {
    expect(sanitizeFileName('Workflow für Daten', '1')).toBe('workflow-f-r-daten-1.json');
  });

  it('preserves numbers in name', () => {
    expect(sanitizeFileName('Workflow 2024 v3', '99')).toBe('workflow-2024-v3-99.json');
  });
});
