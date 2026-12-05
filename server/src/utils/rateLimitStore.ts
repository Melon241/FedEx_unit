import RedisStore, { type RedisReply } from 'rate-limit-redis';
import { createClient, type RedisClientType } from 'redis';
import type { Store } from 'express-rate-limit';
import { logWarn } from './logger';

let client: RedisClientType | undefined;

export type RedisHealthStatus = {
  configured: boolean;
  status: 'connected' | 'not_configured' | 'unavailable';
  latencyMs?: number;
};

const getClient = async (): Promise<RedisClientType | undefined> => {
  const url = process.env.REDIS_URL?.trim();
  if (!url) return undefined;
  if (client?.isOpen) return client;

  try {
    const nextClient = createClient({ url });
    nextClient.on('error', (error: Error) => {
      logWarn('redis_error', { message: error.message });
    });
    await nextClient.connect();
    client = nextClient;
    return client;
  } catch (error) {
    logWarn('redis_connect_failed', {
      message: error instanceof Error ? error.message : 'Unknown error',
    });
    return undefined;
  }
};

export const createRateLimitStore = async (namespace: string): Promise<Store | undefined> => {
  const redis = await getClient();
  if (!redis) return undefined;

  return new RedisStore({
    prefix: `gps-app:rl:${namespace}:`,
    sendCommand: (...args: string[]) => redis.sendCommand(args) as Promise<RedisReply>,
  });
};

export const checkRedisHealth = async (): Promise<RedisHealthStatus> => {
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    return { configured: false, status: 'not_configured' };
  }

  const start = Date.now();
  try {
    const redis = await getClient();
    if (!redis) {
      return { configured: true, status: 'unavailable', latencyMs: Date.now() - start };
    }
    await redis.ping();
    return { configured: true, status: 'connected', latencyMs: Date.now() - start };
  } catch {
    return { configured: true, status: 'unavailable', latencyMs: Date.now() - start };
  }
};

export const closeRateLimitStore = async (): Promise<void> => {
  if (!client?.isOpen) return;
  await client.quit();
  client = undefined;
};
