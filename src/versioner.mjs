import { createHash } from 'node:crypto';

/**
 * SHA-256 hex digest of the raw spec content.
 */
export function hashContent(rawContent) {
  return createHash('sha256').update(rawContent ?? '').digest('hex');
}

function diffArrays(a = [], b = []) {
  const setA = new Set(a);
  const setB = new Set(b);
  const added = [];
  const removed = [];
  for (const x of setA) if (!setB.has(x)) added.push(x);
  for (const x of setB) if (!setA.has(x)) removed.push(x);
  return { added, removed };
}

/**
 * Compare a newly parsed spec against the existing catalog entry.
 *  - null existing -> 'new'
 *  - same hash    -> 'unchanged'
 *  - different    -> 'updated' with diff details
 */
export function compareVersions(existingEntry, newParsed, newHash /*, newRawContent */) {
  if (!existingEntry) {
    return { status: 'new' };
  }
  if (existingEntry.current_hash === newHash) {
    return { status: 'unchanged' };
  }
  const { added: pathsAdded, removed: pathsRemoved } = diffArrays(
    newParsed?.paths || [],
    existingEntry.paths_snapshot || []
  );
  return {
    status: 'updated',
    pathsAdded,
    pathsRemoved,
    paths_delta: pathsAdded.length - pathsRemoved.length,
  };
}

/**
 * Build an immutable history record describing a new version.
 */
export function buildHistoryEntry(existingEntry, newHash, newParsed) {
  const { added: pathsAdded, removed: pathsRemoved } = diffArrays(
    newParsed?.paths || [],
    (existingEntry && existingEntry.paths_snapshot) || []
  );
  return {
    version: newParsed?.spec_version || 'unknown',
    hash: newHash,
    recorded_at: new Date().toISOString(),
    paths_count: newParsed?.paths_count ?? 0,
    paths_delta: pathsAdded.length - pathsRemoved.length,
    paths_added: pathsAdded,
    paths_removed: pathsRemoved,
  };
}
