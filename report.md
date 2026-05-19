# OpenAPI Crawler — Detailed Engineering Report

## 1) Executive Summary

This project is a production-style **OpenAPI/Swagger specification crawler** built in Node.js (ES Modules). It discovers public spec files from GitHub, downloads and parses them, computes content hashes, detects changes across crawl cycles, stores a versioned catalog, and supports scheduled re-crawls.

The system is designed to be:

- **Operationally simple** (file-based storage, no external DB required)
- **Resilient** (per-spec failure isolation, retries with backoff, stale/invalid states)
- **Auditable** (structured JSON logs and immutable history snapshots)
- **Tested** (Vitest suite covering crawler/parser/versioner/catalog behaviors)

---

## 2) Project Goal and Problem Statement

### Problem
Public API specs are distributed across many repositories and change over time. Teams need a way to:

- Continuously discover specs
- Track when endpoint surfaces change
- Preserve historical versions for analysis
- Run this process repeatedly and safely

### Goal
Build a full pipeline that can:

1. Discover OpenAPI/Swagger files from GitHub + curated seeds
2. Download and parse YAML/JSON specs
3. Hash content (SHA-256) for robust change detection
4. Maintain a durable local catalog with per-entry history
5. Re-run on a schedule using cron
6. Emit machine-readable structured logs
7. Be maintainable and testable

---

## 3) Repository and Directory Guide

Project root: `openapi-crawler/`

```text
openapi-crawler/
├── src/
│   ├── crawler.mjs
│   ├── parser.mjs
│   ├── versioner.mjs
│   ├── catalog.mjs
│   ├── updater.mjs
│   ├── logger.mjs
│   └── config.mjs
├── tests/
│   ├── crawler.test.mjs
│   ├── parser.test.mjs
│   ├── versioner.test.mjs
│   └── catalog.test.mjs
├── data/
│   ├── .gitkeep
│   ├── catalog.json
│   ├── etags.json
│   ├── history/
│   └── last_summary.json
├── seeds.json
├── .env.example
├── .gitignore
├── package.json
├── vitest.config.mjs
├── index.mjs
├── README.md
└── report.md
```

### What each top-level area is for

- `src/`: Core implementation modules
- `tests/`: Unit tests for all core subsystems
- `data/`: Runtime artifacts (catalog, etags, history snapshots, last summary)
- `seeds.json`: Curated seed URLs that bootstrap discovery
- `.env.example`: Environment variable template
- `index.mjs`: CLI entrypoint
- `README.md`: Usage and architecture overview
- `report.md`: This detailed engineering document

---

## 4) Runtime Architecture (System View)

```text
                       GitHub Code Search API
                                │
                                ▼
                         [ src/crawler.mjs ]
                        /         |         \
                 load seeds   search code   fetch raw specs
                      │            │              │
                      └────────────┴──────────────┘
                                      │
                                      ▼
                              [ src/parser.mjs ]
                        parse YAML/JSON + extract fields
                                      │
                                      ▼
                             [ src/versioner.mjs ]
                        hash content + compare versions
                                      │
                                      ▼
                              [ src/catalog.mjs ]
                   catalog read/write + history snapshots
                                      ▲
                                      │
                             [ src/updater.mjs ]
                orchestrates one cycle + scheduled cycles (cron)
                                      │
                                      ▼
                   data/catalog.json, data/etags.json,
                   data/history/*.json, data/last_summary.json

                       Logging cross-cuts all modules
                               via src/logger.mjs
```

---

## 5) Detailed Module-by-Module Explanation

## 5.1 `src/config.mjs`

Purpose: centralized runtime config loaded from `.env`.

Key values:

- GitHub auth token and request limits (`githubToken`, `maxSpecs`)
- Retry and backoff control (`maxRetries`, `retryBackoffMs`)
- Staleness threshold (`staleAfterNFailures`)
- Polling schedule (`pollIntervalHours`)
- File storage paths (`catalogPath`, `etagCachePath`, `historyDir`)
- Search query set (`searchQueries`)

Why this matters:

- Removes hardcoded values from business logic
- Keeps behavior tunable without code changes
- Makes environment-specific operation simpler

---

## 5.2 `src/logger.mjs`

Purpose: provide structured JSON logging with run-level correlation.

Implementation highlights:

- Uses `pino`
- Generates a single `RUN_ID` (`randomUUID`) per process start
- Adds ISO timestamps and stable run_id to each log line

Operational value:

- Easy machine parsing and log shipping
- Event-centric debugging (`spec_fetch_failed`, `summary_report`, etc.)
- One crawl run can be traced end-to-end via `run_id`

---

## 5.3 `src/crawler.mjs`

Purpose: discovery + network transport primitives.

Main responsibilities:

1. `buildRawUrl(blobUrl)`
   - Converts `github.com/.../blob/...` URLs to `raw.githubusercontent.com/...`

2. `buildIdFromRawUrl(rawUrl)`
   - Deterministic ID generation for consistent catalog identities

3. `retryWithBackoff(fn, retries, backoffMs)`
   - Generic retry wrapper with exponential backoff
   - Honors `retryAfterMs` when available (e.g., rate limits)

4. `searchGitHub(query, page, options)`
   - Calls GitHub Code Search API
   - Handles pagination and rate-limit responses
   - Maps search items to normalized `{ id, source_url, repo }`
   - **Current hardening:** filters to likely spec paths ending in `.yaml/.yml/.json`

5. `fetchRawSpec(url, etagCache)`
   - Conditional GET using cached `ETag`/`Last-Modified`
   - Returns either `not_modified` or full content payload

6. `loadSeeds()`
   - Reads `seeds.json`
   - Returns deterministic seed discovery set

Design notes:

- Keeps HTTP concerns isolated from parse/version/catalog logic
- Supports token and token-less operation
- Built for partial failure tolerance

---

## 5.4 `src/parser.mjs`

Purpose: parse and normalize spec metadata from raw text.

Functions:

- `extractServers(spec)`
  - OAS3: from `servers[]`
  - OAS2: from `schemes + host + basePath`

- `parseSpec(rawContent, sourceUrl)`
  - Detects likely format from URL
  - Parses JSON or YAML (with fallback)
  - Performs best-effort validation using SwaggerParser
  - Extracts normalized fields:
    - title, description
    - oas_version, spec_version
    - paths_count, full `paths` array
    - tags, servers

Resilience behavior:

- Parse failures return `null` (no process crash)
- Validation warnings are logged but do not discard usable specs
- Validation timeout/skip logic is in place to avoid long stalls on very large specs

---

## 5.5 `src/versioner.mjs`

Purpose: deterministic change detection and diff metadata.

Functions:

- `hashContent(rawContent)`
  - SHA-256 hash string (64-char hex)

- `compareVersions(existingEntry, newParsed, newHash)`
  - `new` if no prior entry
  - `unchanged` if hash equal
  - `updated` if hash differs, with path-level diff:
    - `pathsAdded`
    - `pathsRemoved`
    - `paths_delta`

- `buildHistoryEntry(existingEntry, newHash, newParsed)`
  - Immutable history payload with version/hash/timestamp and path deltas

Why hash vs `info.version`:

- Some specs change without bumping `info.version`
- Some bump version without meaningful path changes
- Hashing is exact, deterministic, and content-truthful

---

## 5.6 `src/catalog.mjs`

Purpose: catalog persistence and immutable historical snapshots.

Key functions:

- `loadCatalog()` / `saveCatalog()`
- `findEntry()` / `addEntry()` / `updateEntry()`
- `markStale()` / `markInvalid()`
- `saveHistorySnapshot()`
- `buildNewEntry()`

Data handling principles:

- Avoids in-place mutation of catalog arrays
- Ensures directories exist before writing
- Writes pretty JSON for readability (`JSON.stringify(..., null, 2)`)

History snapshot hardening:

- Snapshot filenames are sanitized and compact
- Includes short hash suffix to avoid collisions/path-length issues on Windows

---

## 5.7 `src/updater.mjs`

Purpose: system orchestrator for crawl cycles and scheduling.

High-level flow in `runCrawlCycle()`:

1. Log cycle start
2. Load catalog + ETag cache
3. Discover URLs (seeds + GitHub results)
4. For each URL:
   - Fetch with retry + conditional headers
   - Handle 304 as unchanged
   - Parse spec
   - Hash + compare versions
   - Insert/update catalog entry
   - Persist history snapshot on updates
   - Track stale/invalid/failed counts
5. Save catalog + ETag cache
6. Build and persist summary (`data/last_summary.json`)
7. Log cycle completion

Scheduler:

- `startScheduler()` uses `node-cron`
- Cron format: `0 */H * * *` (hours)
- In watch mode: run once immediately, then schedule recurring cycles

---

## 5.8 `index.mjs` (CLI Entrypoint)

Supported modes:

- `--run`: single crawl (default if no args)
- `--watch`: run once + schedule recurring crawls
- `--report`: output last summary from `data/last_summary.json`

NPM script mapping from `package.json`:

- `npm start` → `node index.mjs --run`
- `npm run watch` → `node index.mjs --watch`
- `npm run report` → `node index.mjs --report`
- `npm test` → `vitest run`

---

## 6) Data Model and Persistence

### 6.1 Catalog entry schema (conceptual)

Each item in `data/catalog.json` includes:

- Identity and source (`id`, `source_url`)
- Extracted metadata (`title`, `description`, versions)
- Surface snapshot (`paths_count`, `paths_snapshot`, `tags`, `servers`)
- Runtime/status fields (`current_hash`, `fetched_at`, `status`, `consecutive_failures`)
- In-record history array (`history`, newest first)

### 6.2 ETag cache (`data/etags.json`)

Per URL caches:

- `etag`
- `lastModified`
- `last_fetched_at`

Used to send conditional headers and reduce unnecessary payload downloads.

### 6.3 Immutable history files (`data/history/*.json`)

Written for updated specs and include:

- entry identity and source context
- recorded version/hash/timestamp
- path-level deltas

Provides durable point-in-time auditability independent of catalog compaction.

### 6.4 Last summary (`data/last_summary.json`)

Stores final counters from most recent run:

- total/new/updated/unchanged/failed/stale/invalid
- duration
- run_id

Used by `--report` mode.

---

## 7) End-to-End Crawl Sequence (Detailed)

1. Process starts (`node index.mjs --run`)
2. `logger.mjs` initializes with `run_id`
3. `updater.runCrawlCycle()` starts
4. Existing catalog and ETags loaded
5. Seeds loaded from `seeds.json`
6. GitHub code search discovers additional candidates
7. Candidate URL list deduplicated and capped (`MAX_SPECS`)
8. For each URL:
   - Conditional GET sent
   - 304 => unchanged bookkeeping
   - 200 => parse -> validate (best effort) -> extract
   - hash computed and compared
   - entry inserted/updated/marked invalid/stale accordingly
9. Updated entries write immutable history snapshot files
10. Catalog and ETag cache flushed to disk
11. Summary logged and written to `data/last_summary.json`
12. Process exits (run mode) or stays alive (watch mode)

---

## 8) Error Handling and Resilience Strategy

The project is built around *continue-on-error* principles:

- One bad spec should not stop the run
- Network fetches retry with exponential backoff
- Rate-limit responses honor `Retry-After`
- Missing/corrupt local files are handled gracefully (empty fallbacks)
- Parse/validation failures become entry-level status outcomes (`invalid`), not process crashes
- Consecutive fetch failures can transition entries to `stale`

This design prioritizes **availability of crawl cycles** over strict all-or-nothing correctness.

---

## 9) Scheduling and Incremental Efficiency

Two major efficiency choices:

1. **ETag/Last-Modified conditional fetches**
   - Avoid downloading unchanged files
   - Reduce bandwidth and cycle time

2. **Incremental version logic via hashes**
   - Compare against `current_hash`
   - Only compute path-diff history when changed

In watch mode, this makes repeated cycles significantly cheaper after initial ingestion.

---

## 10) Logging Strategy and Operational Observability

Logs are structured JSON with key event names such as:

- `crawl_started`, `poll_cycle_start`, `poll_cycle_end`
- `github_search_complete`
- `spec_fetch_success`, `spec_fetch_failed`
- `spec_parse_success`, `spec_parse_failed`
- `spec_new`, `spec_updated`, `spec_unchanged`, `spec_stale`
- `summary_report`, `crawl_complete`

Operational benefits:

- Easy filtering by event type
- Aggregation by `run_id`
- Straightforward integration with centralized log systems

---

## 11) Test Strategy and Coverage

Framework: `vitest`

Current test modules:

- `tests/crawler.test.mjs`
  - URL conversion
  - retry/backoff behavior
  - conditional fetch behavior
  - GitHub result shaping and spec-path filtering

- `tests/parser.test.mjs`
  - OAS2/OAS3 parsing
  - server extraction
  - invalid content handling

- `tests/versioner.test.mjs`
  - hash correctness
  - status transitions (`new`, `unchanged`, `updated`)
  - diff metadata correctness

- `tests/catalog.test.mjs`
  - missing-file behavior
  - save/load round-trip
  - immutable updates
  - stale/invalid marking
  - history ordering and snapshot writes

Test philosophy:

- Unit-level coverage for deterministic business logic
- Mocking around external dependencies/network
- Validate edge-case behavior around failures and file I/O

---

## 12) Practical Operational Notes

### Required runtime

- Node.js `>=18`
- Token optional (`GITHUB_TOKEN`) but recommended for better rate limits

### Typical commands

```bash
npm install
npm test
npm start
npm run report
npm run watch
```

### Where to inspect output

- `data/catalog.json` — main data set
- `data/history/` — update snapshots
- `data/etags.json` — cache state
- `data/last_summary.json` — latest run summary

---

## 13) Known Trade-offs and Current Constraints

1. File-based storage is excellent for small/medium scale but not ideal for very high volumes.
2. No global dedup by content hash (same spec under multiple URLs can appear multiple times).
3. Validation is best-effort and may be skipped/timed out for very large specs.
4. GitHub API constraints still apply even with retries.
5. Data files can grow over time; history pruning policy is not yet implemented.

---

## 14) Improvement Roadmap (Suggested)

### Near-term

- Add `since`/checkpoint crawl mode to reduce search volume
- Add optional allowlist/denylist for repositories
- Add richer invalid reasons (`invalid_parse`, `invalid_schema`, etc.)

### Mid-term

- Move storage to SQLite/Postgres for larger scale
- Add content-hash dedup index across different URLs
- Add optional parallel fetch concurrency with bounded workers

### Long-term

- Expose query/report API over the catalog
- Build dashboard for trend and change analytics
- Add alerting hooks for watched APIs when paths change

---

## 15) How a New Engineer Should Read This Codebase

Recommended onboarding order:

1. `src/config.mjs` (runtime knobs)
2. `src/crawler.mjs` (discovery + transport)
3. `src/parser.mjs` (extraction rules)
4. `src/versioner.mjs` (change logic)
5. `src/catalog.mjs` (persistence semantics)
6. `src/updater.mjs` (orchestration)
7. `index.mjs` (CLI behavior)
8. `tests/*` (expected behavior and examples)

This order moves from foundational utilities to full orchestration and is the fastest way to understand the full system.

---

## 16) Final Conclusion

This project successfully implements a complete OpenAPI crawler pipeline with:

- discovery,
- parsing,
- hashing and version detection,
- catalog persistence,
- history tracking,
- scheduled re-crawling,
- robust structured logging,
- and unit-test coverage.

It is a strong baseline for production-like use in small to medium workloads and is well positioned for incremental scaling enhancements.
