import cors from '@fastify/cors';
import Fastify from 'fastify';
import { pool } from './db/postgres.js';
import { redis } from './db/redis.js';
import { paymentRoutes } from './routes/payments.js';
import { dlqRoutes } from './routes/dlq.js';
import { mpesaRoutes } from './routes/mpesa.js';
import { ledgerRoutes } from './routes/ledger.js';
import { payoutRoutes } from './routes/payouts.js';
import { register, httpRequestDuration } from './metrics.js';

export function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });
  app.register(cors, { origin: true });

  app.addHook('onRequest', async (request) => {
    (request as any)._metricsStart = process.hrtime.bigint();
  });

  app.addHook('onResponse', async (request, reply) => {
    const start: bigint | undefined = (request as any)._metricsStart;
    if (!start) return;
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    const route = request.routeOptions?.url ?? request.url.split('?')[0];
    httpRequestDuration.observe(
      { method: request.method, route, status_code: String(reply.statusCode) },
      durationSec
    );
  });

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
