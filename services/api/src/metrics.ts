import client from 'prom-client';

export const register = new client.Registry();
client.collectDefaultMetrics({ register });

export const paymentsTotal = new client.Counter({
  name: 'pulsepay_payments_settled_total',
  help: 'Total settled payment intents processed',
  labelNames: ['currency'],
  registers: [register],
});

export const idempotentReplaysTotal = new client.Counter({
  name: 'pulsepay_idempotent_replays_total',
  help: 'Total duplicate payment requests served from idempotency cache',
  registers: [register],
});

export const webhookRetriesTotal = new client.Counter({
  name: 'pulsepay_webhook_retries_total',
  help: 'Total BullMQ webhook retry attempts executed',
  labelNames: ['outcome'],
  registers: [register],
});
