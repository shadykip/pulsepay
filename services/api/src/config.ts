import dotenv from 'dotenv';
import path from 'path';

// Load root .env if present
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.API_PORT || 3000),
  postgresUrl:
    process.env.DATABASE_URL ||
    `postgresql://pulsepay:pulsepay_secret@localhost:${process.env.POSTGRES_HOST_PORT || 5435}/pulsepay_ledger`,
  redisUrl:
    process.env.REDIS_URL ||
    `redis://localhost:${process.env.REDIS_HOST_PORT || 6389}`,
  kafkaBrokers: (process.env.KAFKA_BROKERS || 'localhost:9092').split(','),
};
