import { Redis } from 'ioredis';
import crypto from 'crypto';
import { config } from '../config.js';

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null, // Required for BullMQ compatibility
});

// Atomic check-and-delete Lua script to prevent releasing another worker's lock
const RELEASE_LOCK_LUA = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

export async function acquireLock(key: string, ttlMs = 10_000): Promise<string | null> {
  const token = crypto.randomUUID();
  const acquired = await redis.set(key, token, 'PX', ttlMs, 'NX');
  return acquired === 'OK' ? token : null;
}

export async function releaseLock(key: string, token: string): Promise<void> {
  await redis.eval(RELEASE_LOCK_LUA, 1, key, token);
}
