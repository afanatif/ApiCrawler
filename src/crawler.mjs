import { readFile } from 'node:fs/promises';
import config from './config.mjs';
import logger from './logger.mjs';

const SPEC_PATH_RE = /\.(ya?ml|json)$/i;

export function isLikelySpecPath(filePath) {
  return typeof filePath === 'string' && SPEC_PATH_RE.test(filePath);
}

/**
 * Convert a github.com blob URL into a raw.githubusercontent.com URL.
 * Also accepts already-raw URLs and returns them unchanged.
 */
export function buildRawUrl(blobUrl) {
  if (!blobUrl || typeof blobUrl !== 'string') return blobUrl;
  if (blobUrl.startsWith('https://raw.githubusercontent.com/')) return blobUrl;

  // Pattern: https://github.com/{owner}/{repo}/blob/{branch}/{path...}
  const m = blobUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
  if (!m) return blobUrl;
  const [, owner, repo, branch, path] = m;
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
}

/**
 * Build a deterministic id from a raw URL.
 * Format: github:{owner}/{repo}/{filename}
 */
export function buildIdFromRawUrl(rawUrl) {
  const m = rawUrl.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/[^/]+\/(.+)$/);
  if (m) {
    const [, owner, repo, path] = m;
    const filename = path.split('/').pop();
    return `github:${owner}/${repo}/${filename}`;
  }
  // Fallback: hash-like deterministic id from URL
  return `url:${rawUrl}`;
}

/**
 * Retry an async function with exponential backoff.
 * Waits backoffMs * 2^attempt between tries.
 */
export async function retryWithBackoff(fn, retries = config.maxRetries, backoffMs = config.retryBackoffMs) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt === retries) break;
      const wait = backoffMs * Math.pow(2, attempt);
      // Honor a Retry-After hint attached to the error
      const retryAfter = err && err.retryAfterMs;
      await sleep(retryAfter && retryAfter > wait ? retryAfter : wait);
    }
  }
  throw lastErr;
}

function sleep(ms) {
  return new Promise((res) => setTimeout(res, ms));
}

/**
 * Search GitHub code search for a query. Returns an array of
 *   { id, source_url, repo }
 * Handles pagination up to MAX_SPECS / rate-limit retries.
 */
export async function searchGitHub(query, page = 1, { maxResults = config.maxSpecs } = {}) {
  const results = [];
  let currentPage = page;
  let totalCount = 0;

  while (results.length < maxResults) {
    const url = `https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=30&page=${currentPage}`;
    const headers = {
      Accept: 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'openapi-crawler/1.0',
    };
    if (config.githubToken) {
      headers.Authorization = `Bearer ${config.githubToken}`;
    }

    let data;
    try {
      data = await retryWithBackoff(async () => {
        const res = await fetch(url, { headers });
        if (res.status === 403 || res.status === 429) {
          const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
          const err = new Error(`GitHub rate-limited: ${res.status}`);
          err.status = res.status;
          err.retryAfterMs = (retryAfter || 30) * 1000;
          throw err;
        }
        if (!res.ok) {
          const err = new Error(`GitHub search failed: ${res.status} ${res.statusText}`);
          err.status = res.status;
          throw err;
        }
        return res.json();
      });
    } catch (err) {
      logger.warn({ event: 'github_search_failed', query, page: currentPage, error: err.message });
      break;
    }

    totalCount = data.total_count || 0;
    const items = Array.isArray(data.items) ? data.items : [];

    for (const item of items) {
      if (results.length >= maxResults) break;
      try {
        const repoFull = item.repository?.full_name; // owner/repo
        const path = item.path;
        const branch = item.repository?.default_branch || 'main';
        if (!repoFull || !path) continue;
        if (!isLikelySpecPath(path)) continue;
        const blobUrl = item.html_url || `https://github.com/${repoFull}/blob/${branch}/${path}`;
        const source_url = buildRawUrl(blobUrl);
        const id = buildIdFromRawUrl(source_url);
        results.push({ id, source_url, repo: repoFull });
      } catch {
        // skip malformed items
      }
    }

    if (items.length < 30) break; // no more pages
    currentPage += 1;
  }

  logger.info({
    event: 'github_search_complete',
    query,
    total_found: totalCount,
    fetched_count: results.length,
  });

  return results;
}

/**
 * Fetch a raw spec file using conditional headers when available.
 * Returns { status: 'not_modified' } or { status: 'ok', content, etag, lastModified }.
 * Throws on hard error.
 */
export async function fetchRawSpec(url, etagCache = {}) {
  const cached = etagCache[url] || {};
  const headers = { 'User-Agent': 'openapi-crawler/1.0' };
  if (cached.etag) headers['If-None-Match'] = cached.etag;
  if (cached.lastModified) headers['If-Modified-Since'] = cached.lastModified;

  let res;
  try {
    res = await fetch(url, { headers, redirect: 'follow' });
  } catch (err) {
    logger.warn({ event: 'spec_fetch_failed', url, error: err.message });
    const e = new Error(`Network error fetching ${url}: ${err.message}`);
    e.cause = err;
    throw e;
  }

  if (res.status === 304) {
    logger.debug({ event: 'spec_fetch_success', url, status: 304, not_modified: true });
    return { status: 'not_modified' };
  }

  if (!res.ok) {
    logger.warn({ event: 'spec_fetch_failed', url, status: res.status });
    const err = new Error(`Fetch failed ${res.status} for ${url}`);
    err.status = res.status;
    if (res.status === 429 || res.status === 403) {
      const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
      err.retryAfterMs = (retryAfter || 30) * 1000;
    }
    throw err;
  }

  const content = await res.text();
  const etag = res.headers.get('etag') || null;
  const lastModified = res.headers.get('last-modified') || null;

  logger.info({ event: 'spec_fetch_success', url, status: 200, bytes: content.length });
  return { status: 'ok', content, etag, lastModified };
}

/**
 * Load seed URLs from seeds.json on disk.
 */
export async function loadSeeds(path = config.seedsPath) {
  try {
    const raw = await readFile(path, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.source_url === 'string')
      .map((s) => ({
        id: s.id || buildIdFromRawUrl(s.source_url),
        source_url: s.source_url,
      }));
  } catch (err) {
    logger.warn({ event: 'seeds_load_failed', path, error: err.message });
    return [];
  }
}
