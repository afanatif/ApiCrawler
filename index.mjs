#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import logger from './src/logger.mjs';
import { runCrawlCycle, startScheduler } from './src/updater.mjs';

function parseArgs(argv) {
  const flags = new Set(argv.slice(2));
  return {
    run: flags.has('--run'),
    watch: flags.has('--watch'),
    report: flags.has('--report'),
  };
}

async function printReport() {
  const summaryPath = './data/last_summary.json';
  if (!existsSync(summaryPath)) {
    logger.warn({ event: 'report_missing', path: summaryPath, message: 'No prior summary found. Run a crawl first.' });
    return;
  }
  try {
    const raw = await readFile(summaryPath, 'utf-8');
    const summary = JSON.parse(raw);
    logger.info({ event: 'summary_report', ...summary });
  } catch (err) {
    logger.error({ event: 'report_failed', error: err.message });
  }
}

async function main() {
  const args = parseArgs(process.argv);

  if (args.report) {
    await printReport();
    return;
  }

  if (args.watch) {
    await runCrawlCycle();
    startScheduler();
    // Keep process alive
    return;
  }

  // default & --run
  await runCrawlCycle();
}

main().catch((err) => {
  logger.error({ event: 'fatal_error', error: err.message, stack: err.stack });
  process.exitCode = 1;
});
