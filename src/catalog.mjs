import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import config from './config.mjs';
import logger from './logger.mjs';

async function ensureDir(dir) {
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
}

export function sanitizeId(id) {
  return String(id).replace(/[:/\\?#*"<>|]/g, '_');
}

/**
 * Load catalog.json from disk. Returns [] if the file is missing or corrupt.
 */
export async function loadCatalog(filePath = config.catalogPath) {
  try {
    if (!existsSync(filePath)) return [];
    const raw = await readFile(filePath, 'utf-8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    logger.warn({ event: 'catalog_load_failed', path: filePath, error: err.message });
    return [];
  }
}

/**
 * Persist the catalog to disk as pretty-printed JSON.
 */
export async function saveCatalog(entries, filePath = config.catalogPath) {
  await ensureDir(path.dirname(filePath));
  await writeFile(filePath, JSON.stringify(entries, null, 2), 'utf-8');
}

export function findEntry(catalog, id) {
  if (!Array.isArray(catalog)) return null;
  return catalog.find((e) => e.id === id) || null;
}

/**
 * Append a new entry. Returns a NEW array (does not mutate input).
 */
export function addEntry(catalog, newEntry) {
  return [...(catalog || []), newEntry];
}

/**
 * Merge updates into an entry. Returns a NEW catalog array.
 */
export function updateEntry(catalog, id, updates) {
  if (!Array.isArray(catalog)) return [];
  return catalog.map((entry) => (entry.id === id ? { ...entry, ...updates } : entry));
}

export function markStale(catalog, id) {
  return updateEntry(catalog, id, { status: 'stale' });
}

export function markInvalid(catalog, id) {
  return updateEntry(catalog, id, { status: 'invalid' });
}

/**
 * Write an immutable snapshot of a history record to data/history/.
 * Filename: {id_safe}_{timestamp}.json
 */
export async function saveHistorySnapshot(entry, historyRecord, dir = config.historyDir) {
  await ensureDir(dir);
  const safeId = sanitizeId(entry.id || 'unknown').slice(0, 80);
  const idHash = createHash('sha256').update(String(entry.id || 'unknown')).digest('hex').slice(0, 12);
  const ts = (historyRecord.recorded_at || new Date().toISOString()).replace(/[:.]/g, '-');
  const file = path.join(dir, `${safeId}_${idHash}_${ts}.json`);
  const payload = {
    id: entry.id,
    source_url: entry.source_url,
    title: entry.title,
    oas_version: entry.oas_version,
    ...historyRecord,
  };
  await writeFile(file, JSON.stringify(payload, null, 2), 'utf-8');
  return file;
}

/**
 * Build a fresh catalog entry for a newly discovered spec.
 */
export function buildNewEntry({ id, source_url, parsed, hash }) {
  return {
    id,
    source_url,
    title: parsed.title,
    description: parsed.description,
    oas_version: parsed.oas_version,
    latest_version: parsed.spec_version,
    paths_count: parsed.paths_count,
    paths_snapshot: parsed.paths,
    tags: parsed.tags,
    servers: parsed.servers,
    current_hash: hash,
    fetched_at: new Date().toISOString(),
    status: 'active',
    consecutive_failures: 0,
    history: [],
  };
}
