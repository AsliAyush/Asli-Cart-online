import Redis from 'ioredis';
import { env } from '../../config/env.js';

let redisClient: Redis | null = null;
let connectionInFlight: { client: Redis; promise: Promise<Redis | null> } | null = null;

const CONNECT_WAIT_TIMEOUT_MS = 3000;

function resolveRedisUrl(): string | null {
  const raw =
    process.env.REDIS_URL !== undefined ? process.env.REDIS_URL : env.REDIS_URL;
  if (!raw || !raw.trim()) {
    return null;
  }
  return raw.trim();
}

export const getRedisClient = (): Redis | null => {
  const redisUrl = resolveRedisUrl();
  if (!redisUrl) {
    return null;
  }

  if (redisClient && (redisClient.status === 'end' || redisClient.status === 'close')) {
    if (connectionInFlight?.client === redisClient) {
      connectionInFlight = null;
    }
    redisClient = null;
  }

  if (!redisClient) {
    try {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        connectTimeout: CONNECT_WAIT_TIMEOUT_MS,
        maxRetriesPerRequest: 1,
        retryStrategy(times) {
          if (times > 3) {
            return null; // Stop retrying after 3 attempts
          }
          return Math.min(times * 100, 1000);
        },
      });

      client.on('error', (err) => {
        // Safe logging without crashing application when Redis is optional
        const currentEnv = process.env.NODE_ENV || env.NODE_ENV;
        if (currentEnv !== 'test') {
          console.warn('[Redis] Connection warning:', err.message);
        }
      });

      client.on('end', () => {
        if (redisClient === client) {
          redisClient = null;
        }
        if (connectionInFlight?.client === client) {
          connectionInFlight = null;
        }
      });

      redisClient = client;
    } catch (err: any) {
      console.warn('[Redis] Initialization error:', err?.message);
      redisClient = null;
    }
  }

  return redisClient;
};

function waitForClientReady(client: Redis, timeoutMs: number): Promise<boolean> {
  if (client.status === 'ready') {
    return Promise.resolve(true);
  }
  if (typeof client.once !== 'function') {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (typeof client.off === 'function') {
        client.off('ready', onReady);
        client.off('error', onFail);
        client.off('end', onFail);
        client.off('close', onFail);
      } else if (typeof client.removeListener === 'function') {
        client.removeListener('ready', onReady);
        client.removeListener('error', onFail);
        client.removeListener('end', onFail);
        client.removeListener('close', onFail);
      }
    };

    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ready);
    };

    const onReady = () => finish(client.status === 'ready');
    const onFail = () => finish(false);

    const timer = setTimeout(() => finish(client.status === 'ready'), timeoutMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    client.once('ready', onReady);
    client.once('error', onFail);
    client.once('end', onFail);
    client.once('close', onFail);
  });
}

/**
 * Ensures the singleton Redis client has completed connection and reached `'ready'` state.
 * Coalesces concurrent initialization callers onto one in-flight connection attempt and
 * never treats `'wait'`, `'connecting'`, `'connect'`, or `'reconnecting'` as ready.
 */
export const ensureRedisConnection = async (
  explicitClient?: Redis | null
): Promise<Redis | null> => {
  const client = explicitClient !== undefined ? explicitClient : getRedisClient();
  if (!client) {
    return null;
  }

  if (client.status === 'ready') {
    return client;
  }

  if (connectionInFlight && connectionInFlight.client === client) {
    return connectionInFlight.promise;
  }

  const promise = (async (): Promise<Redis | null> => {
    try {
      const status = client.status as string;
      if (status === 'ready') {
        return client;
      }

      if (status === 'wait') {
        if (typeof client.connect === 'function') {
          await client.connect();
        }
        return (client.status as string) === 'ready' ? client : null;
      }

      if (status === 'connecting' || status === 'connect' || status === 'reconnecting') {
        const becameReady = await waitForClientReady(client, CONNECT_WAIT_TIMEOUT_MS);
        return becameReady && (client.status as string) === 'ready' ? client : null;
      }

      return null;
    } catch {
      return null;
    } finally {
      if (connectionInFlight?.client === client) {
        connectionInFlight = null;
      }
    }
  })();

  connectionInFlight = { client, promise };
  return promise;
};

export const closeRedisConnection = async (): Promise<void> => {
  connectionInFlight = null;
  if (redisClient) {
    const clientToClose = redisClient;
    redisClient = null;
    try {
      await clientToClose.quit();
    } catch {
      // Ignore disconnect error
    }
  }
};

