import Fastify from 'fastify';
import { pool } from './db/postgres.js';
import { redis } from './db/redis.js';
import { paymentRoutes } from './routes/payments.js';
import { dlqRoutes } from './routes/dlq.js';
import { mpesaRoutes } from './routes/mpesa.js';
import { ledgerRoutes } from './routes/ledger.js';
import { payoutRoutes } from './routes/payouts.js';
import { register } from './metrics.js';

export function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.get('/health', async (_request, reply) => {
    await pool.query('SELECT 1');
    await redis.ping();
    return reply.send({ status: 'ok', service: 'pulsepay-api' });
  });

  app.get('/metrics', async (_request, reply) => {
    reply.header('Content-Type', register.contentType);
    return reply.send(await register.metrics());
  });

  app.register(paymentRoutes);
  app.register(dlqRoutes);
  app.register(mpesaRoutes);
  app.register(ledgerRoutes);
  app.register(payoutRoutes);
  return app;
}
