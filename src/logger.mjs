import pino from 'pino';
import { randomUUID } from 'node:crypto';
import config from './config.mjs';

export const RUN_ID = randomUUID();

const logger = pino({
  level: config.logLevel,
  base: { run_id: RUN_ID },
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: {
    level: (label) => ({ level: label }),
  },
});

export default logger;
