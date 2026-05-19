import { describe, it, expect } from 'vitest';
import { hashContent, compareVersions, buildHistoryEntry } from '../src/versioner.mjs';

describe('hashContent', () => {
  it('returns a 64-char hex string', () => {
    const h = hashContent('hello');
    expect(h).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns different hashes when content changes by one character', () => {
    expect(hashContent('hello')).not.toBe(hashContent('helloo'));
  });
});

describe('compareVersions', () => {
  const newParsed = {
    paths: ['/a', '/b', '/c'],
    paths_count: 3,
    spec_version: '2.0.0',
  };

  it("returns 'new' when existingEntry is null", () => {
    expect(compareVersions(null, newParsed, 'h1').status).toBe('new');
  });

  it("returns 'unchanged' when hash matches", () => {
    const existing = { current_hash: 'h1', paths_snapshot: ['/a', '/b', '/c'] };
    expect(compareVersions(existing, newParsed, 'h1').status).toBe('unchanged');
  });

  it("returns 'updated' with correct pathsAdded/pathsRemoved when hash differs", () => {
    const existing = { current_hash: 'old', paths_snapshot: ['/a', '/x'] };
    const r = compareVersions(existing, newParsed, 'new');
    expect(r.status).toBe('updated');
    expect(r.pathsAdded.sort()).toEqual(['/b', '/c']);
    expect(r.pathsRemoved).toEqual(['/x']);
    expect(r.paths_delta).toBe(1);
  });
});

describe('buildHistoryEntry', () => {
  it('includes correct paths_delta and diff arrays', () => {
    const existing = { paths_snapshot: ['/a', '/old'] };
    const newParsed = {
      paths: ['/a', '/b', '/c'],
      paths_count: 3,
      spec_version: '1.1.0',
    };
    const entry = buildHistoryEntry(existing, 'newhash', newParsed);
    expect(entry.version).toBe('1.1.0');
    expect(entry.hash).toBe('newhash');
    expect(entry.paths_count).toBe(3);
    expect(entry.paths_added.sort()).toEqual(['/b', '/c']);
    expect(entry.paths_removed).toEqual(['/old']);
    expect(entry.paths_delta).toBe(1);
    expect(entry.recorded_at).toMatch(/T.*Z$/);
  });

  it('handles null existing entry (initial version)', () => {
    const entry = buildHistoryEntry(null, 'h', { paths: ['/a'], paths_count: 1, spec_version: '0.1.0' });
    expect(entry.paths_added).toEqual(['/a']);
    expect(entry.paths_removed).toEqual([]);
    expect(entry.paths_delta).toBe(1);
  });
});
