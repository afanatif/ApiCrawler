# OpenAPI Spec Crawler

Production-grade Node.js crawler that discovers public OpenAPI/Swagger specs, parses them, versions them using content hashing, and keeps a continuously updatable local catalog.

This project was built to simulate a realistic API-ingestion pipeline: discovery, incremental updates, change tracking, and operational observability.

---

## Table of Contents

- [What this project does](#what-this-project-does)
- [Project structure](#project-structure)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [How crawling works](#how-crawling-works)
- [Versioning and history](#versioning-and-history)
- [CLI commands](#cli-commands)
- [Output files](#output-files)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Design decisions and trade-offs](#design-decisions-and-trade-offs)
- [Roadmap ideas](#roadmap-ideas)

---

## What this project does

The crawler performs these steps each cycle:

1. Discover candidate specs from `seeds.json` and GitHub Code Search.
2. Download raw files using conditional HTTP (`ETag` / `Last-Modified`).
3. Parse YAML/JSON specs (OpenAPI 2.x and 3.x).
4. Extract metadata (`title`, `version`, `description`, `servers`, `tags`, path stats).
5. Compute SHA-256 hash of raw content.
6. Compare with previously stored hash to mark `new`, `updated`, or `unchanged`.
7. Persist results in `data/catalog.json` and immutable snapshots in `data/history/`.
8. Emit structured JSON logs and a per-run summary.

---

## Project structure

```text
openapi-crawler/
├── src/
│   ├── config.mjs        # env loading + runtime config
│   ├── logger.mjs        # pino logger + run_id
│   ├── crawler.mjs       # discovery + raw fetch + retries
│   ├── parser.mjs        # yaml/json parse + metadata extraction
│   ├── versioner.mjs     # hash + compare + history entry creation
│   ├── catalog.mjs       # catalog persistence and snapshot storage
│   └── updater.mjs       # full crawl orchestrator + cron scheduler
├── tests/
│   ├── crawler.test.mjs
│   ├── parser.test.mjs
│   ├── versioner.test.mjs
│   └── catalog.test.mjs
├── data/
│   ├── catalog.json      # primary catalog output
│   ├── etags.json        # conditional request cache
│   ├── history/          # immutable update snapshots
│   └── last_summary.json # latest run summary
├── seeds.json            # curated seed specs
├── index.mjs             # CLI entrypoint
├── .env.example          # env template
├── req.txt               # runtime requirements quick checklist
└── README.md
```

---

## Architecture

```text
GitHub Search API + Seeds
          │
          ▼
      Crawler (discover/fetch/retry)
          │
          ▼
      Parser (yaml/json + validate)
          │
          ▼
      Versioner (hash + path diff)
          │
          ▼
      Catalog Store (catalog.json + history)
          │
          ▼
      Summary + Structured Logs
```

Cross-cutting concerns:

- `config.mjs`: central runtime config
- `logger.mjs`: JSON logs with run-level correlation id
- `updater.mjs`: orchestration and optional cron scheduling

---

## Tech stack

- Node.js 18+ (native `fetch`)
- ES Modules (`type: module`)
- `js-yaml` for YAML parsing
- `@apidevtools/swagger-parser` for validation (best effort)
- `pino` for structured logging
- `node-cron` for polling scheduler
- `vitest` for tests

---

## Quick start

## 1) Clone and install

```bash
git clone <your-repo-url>
cd openapi-crawler
npm install
```

## 2) Configure environment

Create `.env` from template:

```bash
cp .env.example .env
```

PowerShell equivalent:

```powershell
copy .env.example .env
```

`GITHUB_TOKEN` is optional but recommended for higher GitHub search rate limit.

## 3) Run one crawl

```bash
npm start
```

## 4) Check outputs

- `data/catalog.json`
- `data/last_summary.json`
- `data/etags.json`
- `data/history/`

---

## Configuration

All config comes from `.env`:

| Variable | Default | Purpose |
|---|---:|---|
| `GITHUB_TOKEN` | empty | Optional token for GitHub API search throughput |
| `MAX_SPECS` | `50` | Max specs to process per cycle |
| `POLL_INTERVAL_HOURS` | `24` | Scheduler interval in watch mode |
| `MAX_RETRIES` | `3` | Retries per failed fetch |
| `RETRY_BACKOFF_MS` | `1000` | Base backoff delay (exponential) |
| `STALE_AFTER_N_FAILURES` | `3` | Mark entry stale after N consecutive failures |
| `LOG_LEVEL` | `info` | Pino log level |

---

## How crawling works

## Discovery

- Seeds are loaded first from `seeds.json`.
- GitHub Code Search is queried with:
  - `filename:openapi.yaml`
  - `filename:openapi.json`
  - `filename:swagger.yaml`
  - `filename:swagger.json`
- Results are normalized to `raw.githubusercontent.com` URLs.
- Duplicate source URLs are removed.
- Candidate paths are filtered to real spec extensions (`.yaml`, `.yml`, `.json`) to avoid templates/backups.

## Fetch + incrementality

- Cached ETags/Last-Modified values are sent as conditional headers.
- `304 Not Modified` => mark unchanged quickly.
- `200 OK` => parse and version-compare.
- Network or HTTP failures are retried with exponential backoff.

## Parse + extract

The parser returns normalized fields:

- `title`
- `description`
- `oas_version`
- `spec_version` (stored as `latest_version`)
- `paths_count` and complete `paths` snapshot
- `tags`
- `servers`

Parse/validation failures do not crash the cycle; entries can be marked invalid.

---

## Versioning and history

- SHA-256 is computed from raw content.
- If hash is unchanged: `spec_unchanged`.
- If hash differs: `spec_updated` + path diff summary.
- For each update:
  - top-level entry in `catalog.json` is refreshed to latest state
  - history metadata is prepended in the entry
  - immutable snapshot is written under `data/history/`

Why hash-based versioning?

- catches real changes even when `info.version` is not bumped
- deterministic and language-agnostic

---

## CLI commands

| Command | What it does |
|---|---|
| `npm start` | Run one crawl cycle (`node index.mjs --run`) |
| `npm run watch` | Run once, then schedule periodic crawls |
| `npm run report` | Print latest summary from `data/last_summary.json` |
| `npm test` | Run full test suite |
| `npm run test:watch` | Run tests in watch mode |

---

## Output files

## `data/catalog.json`

Main indexed catalog with fields like:

- `id`, `source_url`
- `title`, `oas_version`, `latest_version`
- `paths_count`, `paths_snapshot`, `tags`, `servers`
- `current_hash`, `fetched_at`, `status`, `consecutive_failures`
- `history` (newest-first metadata)

## `data/etags.json`

Per-URL cache for incremental fetching.

## `data/history/*.json`

Immutable snapshots for updated versions.

## `data/last_summary.json`

Last run summary with counts: `new`, `updated`, `unchanged`, `failed`, `stale`, `invalid`.

---

## Testing

Run all tests:

```bash
npm test
```

Coverage includes:

- URL conversion and GitHub search mapping
- retry/backoff behavior
- conditional fetch behavior (`304` vs `200`)
- YAML/JSON parsing and server extraction
- hash and update comparison logic
- catalog persistence and history snapshot writes

---

## Troubleshooting

## `npm start` says `ENOENT package.json`

You are likely in wrong folder. Run from project root:

```powershell
cd d:\SUM\Apimatic\openapi-crawler
npm start
```

## No `spec_updated` even after editing a hash manually

If server returns `304 Not Modified`, updater skips full comparison. Remove the URL key from `data/etags.json` (or clear file) and rerun.

## Some seed URLs return `404`

Public repos may move files over time. Update `seeds.json` with current valid raw URLs.

## Crawl looks stuck on large specs

Large specs take longer to parse/validate. This is expected for big APIs.

---

## Design decisions and trade-offs

- **File-based storage** over DB for simplicity and portability
- **Hash-based update detection** for robust change tracking
- **Best-effort validation** to avoid dropping potentially useful specs
- **Retry and stale handling** to keep crawler resilient during transient failures
- **Structured logs** for easy analysis and reproducibility

Limitations:

- No global dedup by identical hash across different URLs
- Catalog rewrite each cycle (fine at current scale)
- Search results still depend on GitHub API limits

---

## Roadmap ideas

- Add concurrency control for faster processing
- Add optional SQLite backend for larger catalogs
- Add dedup by content hash
- Add webhook/alert when watched specs change
- Add export formats (CSV/NDJSON)

---

## License / usage

This project is intended as an engineering screening submission and learning artifact. Extend freely for production needs.
