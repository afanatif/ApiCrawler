import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import config from './config.mjs';
import logger, { RUN_ID } from './logger.mjs';
import {
  searchGitHub,
  fetchRawSpec,
  loadSeeds,
  retryWithBackoff,
  buildIdFromRawUrl,
} from './crawler.mjs';
import { parseSpec } from './parser.mjs';
import { hashContent, compareVersions, buildHistoryEntry } from './versioner.mjs';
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
} from './catalog.mjs';

async function ensureDir(dir) {
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
}

async function loadEtagCache() {
  try {
    if (!existsSync(config.etagCachePath)) return {};
    const raw = await readFile(config.etagCachePath, 'utf-8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (err) {
    logger.warn({ event: 'etag_cache_load_failed', error: err.message });
    return {};
  }
}

async function saveEtagCache(cache) {
  await ensureDir(path.dirname(config.etagCachePath));
  await writeFile(config.etagCachePath, JSON.stringify(cache, null, 2), 'utf-8');
}

/**
 * Discover candidate spec URLs: seeds first, then GitHub search results up to maxSpecs total.
 */
async function discoverUrls() {
  const seen = new Set();
  const out = [];

  const seeds = await loadSeeds();
  for (const s of seeds) {
    if (out.length >= config.maxSpecs) break;
    if (!seen.has(s.source_url)) {
      seen.add(s.source_url);
      out.push({ id: s.id || buildIdFromRawUrl(s.source_url), source_url: s.source_url });
    }
  }

  if (config.githubToken || out.length < config.maxSpecs) {
    for (const q of config.searchQueries) {
      if (out.length >= config.maxSpecs) break;
      try {
        const results = await searchGitHub(q, 1, { maxResults: config.maxSpecs - out.length });
        for (const r of results) {
          if (out.length >= config.maxSpecs) break;
          if (!seen.has(r.source_url)) {
            seen.add(r.source_url);
            out.push(r);
          }
        }
      } catch (err) {
        logger.warn({ event: 'github_search_failed', query: q, error: err.message });
      }
    }
  }

  return out;
}

/**
 * Process a single URL end-to-end.
 * Returns a status: 'new' | 'updated' | 'unchanged' | 'failed' | 'stale' | 'invalid'
 */
async function processOne({ id, source_url }, catalogRef, etagCache) {
  const existing = findEntry(catalogRef.catalog, id);

  let fetchResult;
  try {
    fetchResult = await retryWithBackoff(
      () => fetchRawSpec(source_url, etagCache),
      config.maxRetries,
      config.retryBackoffMs
    );
  } catch (err) {
    logger.warn({
      event: 'spec_fetch_failed',
      id,
      source_url,
      error: err.message,
      status: err.status,
    });
    if (existing) {
      const failures = (existing.consecutive_failures || 0) + 1;
      catalogRef.catalog = updateEntry(catalogRef.catalog, id, {
        consecutive_failures: failures,
      });
      if (failures >= config.staleAfterNFailures) {
        catalogRef.catalog = markStale(catalogRef.catalog, id);
        logger.warn({ event: 'spec_stale', id, consecutive_failures: failures });
        return 'stale';
      }
    }
    return 'failed';
  }

  if (fetchResult.status === 'not_modified') {
    if (existing) {
      catalogRef.catalog = updateEntry(catalogRef.catalog, id, {
        fetched_at: new Date().toISOString(),
        consecutive_failures: 0,
        status: existing.status === 'stale' ? 'active' : existing.status,
      });
    }
    logger.info({ event: 'spec_unchanged', id, source_url, reason: 'not_modified' });
    return 'unchanged';
  }

  // 200 OK
  const { content, etag, lastModified } = fetchResult;
  etagCache[source_url] = {
    etag: etag || null,
    lastModified: lastModified || null,
    last_fetched_at: new Date().toISOString(),
  };

  const parsed = await parseSpec(content, source_url);
  if (!parsed) {
    if (existing) {
      catalogRef.catalog = markInvalid(catalogRef.catalog, id);
    } else {
      // We never had this spec — record an invalid placeholder so we don't refetch repeatedly.
      catalogRef.catalog = addEntry(catalogRef.catalog, {
        id,
        source_url,
        title: 'Unknown',
        description: '',
        oas_version: 'unknown',
        latest_version: 'unknown',
        paths_count: 0,
        paths_snapshot: [],
        tags: [],
        servers: [],
        current_hash: hashContent(content),
        fetched_at: new Date().toISOString(),
        status: 'invalid',
        consecutive_failures: 0,
        history: [],
      });
    }
    return 'invalid';
  }

  const newHash = hashContent(content);
  const cmp = compareVersions(existing, parsed, newHash, content);

  if (cmp.status === 'new') {
    const entry = buildNewEntry({ id, source_url, parsed, hash: newHash });
    catalogRef.catalog = addEntry(catalogRef.catalog, entry);
    logger.info({
      event: 'spec_new',
      id,
      source_url,
      title: parsed.title,
      oas_version: parsed.oas_version,
      paths_count: parsed.paths_count,
    });
    return 'new';
  }

  if (cmp.status === 'unchanged') {
    catalogRef.catalog = updateEntry(catalogRef.catalog, id, {
      fetched_at: new Date().toISOString(),
      consecutive_failures: 0,
      status: existing.status === 'stale' || existing.status === 'invalid' ? 'active' : existing.status,
    });
    logger.info({ event: 'spec_unchanged', id, source_url });
    return 'unchanged';
  }

  // updated
  const historyRecord = buildHistoryEntry(existing, newHash, parsed);
  const newHistory = [historyRecord, ...(existing.history || [])];
  catalogRef.catalog = updateEntry(catalogRef.catalog, id, {
    title: parsed.title,
    description: parsed.description,
    oas_version: parsed.oas_version,
    latest_version: parsed.spec_version,
    paths_count: parsed.paths_count,
    paths_snapshot: parsed.paths,
    tags: parsed.tags,
    servers: parsed.servers,
    current_hash: newHash,
    fetched_at: new Date().toISOString(),
    status: 'active',
    consecutive_failures: 0,
    history: newHistory,
  });

  try {
    const updatedEntry = findEntry(catalogRef.catalog, id);
    await saveHistorySnapshot(updatedEntry, historyRecord);
  } catch (err) {
    logger.warn({ event: 'history_snapshot_failed', id, error: err.message });
  }

  logger.info({
    event: 'spec_updated',
    id,
    source_url,
    paths_added: cmp.pathsAdded,
    paths_removed: cmp.pathsRemoved,
    paths_delta: cmp.paths_delta,
  });
  return 'updated';
}

/**
 * Run a single crawl cycle (discover + fetch + parse + diff + persist).
 */
export async function runCrawlCycle() {
  const started = Date.now();
  logger.info({ event: 'poll_cycle_start', run_id: RUN_ID });
  logger.info({ event: 'crawl_started', max_specs: config.maxSpecs });

  await ensureDir('./data');
  await ensureDir(config.historyDir);

  const catalogRef = { catalog: await loadCatalog() };
  const etagCache = await loadEtagCache();

  const urls = await discoverUrls();

  const counts = { total: urls.length, new: 0, updated: 0, unchanged: 0, failed: 0, stale: 0, invalid: 0 };

  for (const u of urls) {
    try {
      const status = await processOne(u, catalogRef, etagCache);
      counts[status] = (counts[status] || 0) + 1;
    } catch (err) {
      counts.failed += 1;
      logger.error({ event: 'spec_fetch_failed', id: u.id, source_url: u.source_url, error: err.message });
    }
  }

  try {
    await saveCatalog(catalogRef.catalog);
  } catch (err) {
    logger.error({ event: 'catalog_save_failed', error: err.message });
  }
  try {
    await saveEtagCache(etagCache);
  } catch (err) {
    logger.error({ event: 'etag_cache_save_failed', error: err.message });
  }

  const duration_ms = Date.now() - started;
  const summary = {
    event: 'summary_report',
    run_id: RUN_ID,
    duration_ms,
    total: counts.total,
    new: counts.new,
    updated: counts.updated,
    unchanged: counts.unchanged,
    failed: counts.failed,
    stale: counts.stale,
    invalid: counts.invalid,
  };
  logger.info(summary);
  logger.info({ event: 'crawl_complete', duration_ms });
  logger.info({ event: 'poll_cycle_end', run_id: RUN_ID, duration_ms });

  // Persist last summary in a sidecar file so `--report` can read it.
  try {
    await writeFile('./data/last_summary.json', JSON.stringify(summary, null, 2), 'utf-8');
  } catch (err) {
    logger.warn({ event: 'summary_save_failed', error: err.message });
  }

  return summary;
}

/**
 * Start a cron schedule that runs runCrawlCycle every POLL_INTERVAL_HOURS hours.
 */
export function startScheduler() {
  const hours = Math.max(1, Math.min(23, config.pollIntervalHours));
  const expr = `0 */${hours} * * *`;
  logger.info({ event: 'scheduler_started', cron: expr, poll_interval_hours: hours });
  const task = cron.schedule(expr, async () => {
    try {
      await runCrawlCycle();
      logger.info({ event: 'scheduler_next_run', cron: expr });
    } catch (err) {
      logger.error({ event: 'scheduler_cycle_failed', error: err.message });
    }
  });
  return task;
}
