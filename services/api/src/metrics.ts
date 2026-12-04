import client from 'prom-client';

export const register = new client.Registry();
client.collectDefaultMetrics({ register });

export const httpRequestDuration = new client.Histogram({
  name: 'pulsepay_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register],
});

export const paymentsTotal = new client.Counter({
  name: 'pulsepay_payments_settled_total',
  help: 'Total settled payment intents processed',
  labelNames: ['currency'],
  registers: [register],
});

export const payoutsTotal = new client.Counter({
  name: 'pulsepay_payouts_total',
  help: 'Total B2C payouts by status',
  labelNames: ['status', 'currency'],
  registers: [register],
});

export const idempotentReplaysTotal = new client.Counter({
  name: 'pulsepay_idempotent_replays_total',
  help: 'Total duplicate requests served from idempotency cache',
  registers: [register],
});

export const webhookRetriesTotal = new client.Counter({
  name: 'pulsepay_webhook_retries_total',
  help: 'Total BullMQ webhook retry attempts executed',
  labelNames: ['outcome'],
  registers: [register],
});
