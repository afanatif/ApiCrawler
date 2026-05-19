import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  loadCatalog,
  saveCatalog,
  findEntry,
  addEntry,
  updateEntry,
  markStale,
  markInvalid,
  saveHistorySnapshot,
  buildNewEntry,
  sanitizeId,
} from '../src/catalog.mjs';

let tmp;
let catalogPath;
let historyDir;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'oac-'));
  catalogPath = path.join(tmp, 'catalog.json');
  historyDir = path.join(tmp, 'history');
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const sample = {
  id: 'github:foo/bar/openapi.yaml',
  source_url: 'https://raw.githubusercontent.com/foo/bar/main/openapi.yaml',
  title: 'Foo',
  description: '',
  oas_version: '3.0.0',
  latest_version: '1.0.0',
  paths_count: 1,
  paths_snapshot: ['/a'],
  tags: [],
  servers: [],
  current_hash: 'abc',
  fetched_at: new Date().toISOString(),
  status: 'active',
  consecutive_failures: 0,
  history: [],
};

describe('loadCatalog', () => {
  it('returns [] when file does not exist', async () => {
    const result = await loadCatalog(catalogPath);
    expect(result).toEqual([]);
  });
});

describe('saveCatalog / loadCatalog roundtrip', () => {
  it('writes valid JSON that can be re-loaded', async () => {
    await saveCatalog([sample], catalogPath);
    const loaded = await loadCatalog(catalogPath);
    expect(loaded).toEqual([sample]);
  });
});

describe('findEntry', () => {
  it('returns null for unknown id', () => {
    expect(findEntry([sample], 'nope')).toBeNull();
  });
  it('returns the matching entry', () => {
    expect(findEntry([sample], sample.id)).toBe(sample);
  });
});

describe('addEntry / updateEntry', () => {
  it('addEntry does not mutate input array', () => {
    const cat = [];
    const next = addEntry(cat, sample);
    expect(cat).toEqual([]);
    expect(next).toHaveLength(1);
  });

  it('updateEntry merges fields without mutating original array', () => {
    const cat = [sample];
    const next = updateEntry(cat, sample.id, { title: 'New Title', paths_count: 5 });
    expect(cat[0].title).toBe('Foo');
    expect(next[0].title).toBe('New Title');
    expect(next[0].paths_count).toBe(5);
    expect(next[0].id).toBe(sample.id);
  });
});

describe('markStale / markInvalid', () => {
  it("markStale sets status to 'stale'", () => {
    const next = markStale([sample], sample.id);
    expect(next[0].status).toBe('stale');
  });
  it("markInvalid sets status to 'invalid'", () => {
    const next = markInvalid([sample], sample.id);
    expect(next[0].status).toBe('invalid');
  });
});

describe('history ordering', () => {
  it('is newest-first when prepended via updateEntry', () => {
    const older = { version: '1.0.0', hash: 'h1', recorded_at: '2025-01-01T00:00:00Z', paths_count: 1, paths_delta: 0, paths_added: [], paths_removed: [] };
    const newer = { version: '1.1.0', hash: 'h2', recorded_at: '2025-02-01T00:00:00Z', paths_count: 2, paths_delta: 1, paths_added: ['/b'], paths_removed: [] };
    const withOlder = updateEntry([sample], sample.id, { history: [older] });
    const updated = updateEntry(withOlder, sample.id, {
      history: [newer, ...withOlder[0].history],
    });
    expect(updated[0].history[0].version).toBe('1.1.0');
    expect(updated[0].history[1].version).toBe('1.0.0');
  });
});

describe('saveHistorySnapshot', () => {
  it('writes a snapshot file under historyDir', async () => {
    const record = {
      version: '1.0.0',
      hash: 'h',
      recorded_at: new Date().toISOString(),
      paths_count: 1,
      paths_delta: 1,
      paths_added: ['/a'],
      paths_removed: [],
    };
    const file = await saveHistorySnapshot(sample, record, historyDir);
    expect(existsSync(file)).toBe(true);
  });

  it('uses compact filename for very long ids', async () => {
    const longEntry = {
      ...sample,
      id: 'github:' + 'x/'.repeat(120) + 'openapi.yaml',
    };
    const record = {
      version: '1.0.0',
      hash: 'h',
      recorded_at: new Date().toISOString(),
      paths_count: 1,
      paths_delta: 0,
      paths_added: [],
      paths_removed: [],
    };
    const file = await saveHistorySnapshot(longEntry, record, historyDir);
    expect(existsSync(file)).toBe(true);
    expect(path.basename(file).length).toBeLessThan(170);
  });
});

describe('buildNewEntry', () => {
  it('creates an active entry with empty history', () => {
    const e = buildNewEntry({
      id: 'x',
      source_url: 'u',
      parsed: {
        title: 't',
        description: 'd',
        oas_version: '3.0.0',
        spec_version: '1',
        paths_count: 0,
        paths: [],
        tags: [],
        servers: [],
      },
      hash: 'h',
    });
    expect(e.status).toBe('active');
    expect(e.history).toEqual([]);
    expect(e.consecutive_failures).toBe(0);
  });
});

describe('sanitizeId', () => {
  it('replaces unsafe filename chars', () => {
    expect(sanitizeId('github:foo/bar/baz.yaml')).toBe('github_foo_bar_baz.yaml');
  });
});
