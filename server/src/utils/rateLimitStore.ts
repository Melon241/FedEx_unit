import RedisStore, { type RedisReply } from 'rate-limit-redis';
import { createClient, type RedisClientType } from 'redis';
import type { Store } from 'express-rate-limit';

let client: RedisClientType | undefined;

const getClient = async (): Promise<RedisClientType | undefined> => {
  const url = process.env.REDIS_URL;
  if (!url) return undefined;
  if (client?.isOpen) return client;

  try {
    const nextClient = createClient({ url });
    nextClient.on('error', (error: Error) => {
      console.warn(JSON.stringify({ event: 'redis_error', message: error.message }));
    });
    await nextClient.connect();
    client = nextClient;
    return client;
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'redis_connect_failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      })
    );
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

export const closeRateLimitStore = async (): Promise<void> => {
  if (!client?.isOpen) return;
  await client.quit();
  client = undefined;
};
