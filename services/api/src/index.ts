import { config } from './config.js';
import { buildApp } from './app.js';
import { startOutboxRelay, stopOutboxRelay } from './workers/outboxRelay.js';
import { startWebhookRetryWorker, stopWebhookRetryWorker } from './workers/webhookRetryWorker.js';
import {
  startMpesaReconciliationWorker,
  stopMpesaReconciliationWorker,
} from './workers/mpesaReconciliationWorker.js';
import { pool } from './db/postgres.js';
import { redis } from './db/redis.js';

const app = buildApp();

const start = async () => {
  try {
    await startOutboxRelay(500);
    await startWebhookRetryWorker();
    await startMpesaReconciliationWorker();
    await app.listen({ port: config.port, host: '0.0.0.0' });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
};

const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down gracefully...`);
  await stopMpesaReconciliationWorker();
  await stopWebhookRetryWorker();
  await stopOutboxRelay();
  await app.close();
  await pool.end();
  await redis.quit();
  process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start();
