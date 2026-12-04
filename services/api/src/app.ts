import Fastify from 'fastify';
import { pool } from './db/postgres.js';
import { redis } from './db/redis.js';
import { paymentRoutes } from './routes/payments.js';

export function buildApp() {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  app.get('/health', async (_request, reply) => {
    await pool.query('SELECT 1');
    await redis.ping();
    return reply.send({ status: 'ok', service: 'pulsepay-api' });
  });

  app.register(paymentRoutes);
  return app;
}
