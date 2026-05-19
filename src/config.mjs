import 'dotenv/config';

const config = {
  githubToken: process.env.GITHUB_TOKEN || '',
  maxSpecs: parseInt(process.env.MAX_SPECS) || 50,
  pollIntervalHours: parseInt(process.env.POLL_INTERVAL_HOURS) || 24,
  maxRetries: parseInt(process.env.MAX_RETRIES) || 3,
  retryBackoffMs: parseInt(process.env.RETRY_BACKOFF_MS) || 1000,
  staleAfterNFailures: parseInt(process.env.STALE_AFTER_N_FAILURES) || 3,
  logLevel: process.env.LOG_LEVEL || 'info',
  catalogPath: './data/catalog.json',
  etagCachePath: './data/etags.json',
  historyDir: './data/history',
  seedsPath: './seeds.json',
  searchQueries: [
    'filename:openapi.yaml',
    'filename:openapi.json',
    'filename:swagger.yaml',
    'filename:swagger.json',
  ],
};

export default config;
