import { EventEmitter } from 'events';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * NOTE: All Redis tests in this file run against a mocked ioredis EventEmitter client,
 * NOT a live external Redis server instance.
 */
class MockRedisClient extends EventEmitter {
  public status: string = 'wait';
  public store = new Map<string, { value: string; ttlSeconds: number }>();
  public connectCalls = 0;
  public quitCalls = 0;
  public shouldFailConnect = false;
  public connectDelayMs = 0;

  async connect() {
    this.connectCalls += 1;
    this.status = 'connecting';
    if (this.connectDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.connectDelayMs));
    }
    if (this.shouldFailConnect) {
      this.status = 'end';
      const err = new Error('connect ECONNREFUSED 127.0.0.1:6379');
      this.emit('error', err);
      this.emit('end');
      throw err;
    }
    this.status = 'ready';
    this.emit('ready');
  }

  async set(key: string, value: string, exFlag: string, ttlSeconds: number, nxFlag: string) {
    if (exFlag !== 'EX' || nxFlag !== 'NX') {
      throw new Error('Unexpected SET flags');
    }
    if (this.store.has(key)) {
      return null;
    }
    this.store.set(key, { value, ttlSeconds });
    return 'OK';
  }

  async get(key: string) {
    return this.store.get(key)?.value ?? null;
  }

  async del(key: string) {
    return this.store.delete(key) ? 1 : 0;
  }

  async eval(script: string, _numKeys: number, key: string, token: string, ttl?: number) {
    const entry = this.store.get(key);
    if (!entry || entry.value !== token) {
      return 0;
    }
    if (script.includes('"expire"')) {
      entry.ttlSeconds = Number(ttl ?? entry.ttlSeconds);
      return 1;
    }
    if (script.includes('"del"')) {
      this.store.delete(key);
      return 1;
    }
    return 0;
  }

  async quit() {
    this.quitCalls += 1;
    this.status = 'end';
    this.emit('end');
    return 'OK';
  }
}

const createdClients: MockRedisClient[] = [];
let nextClientBehavior: ((client: MockRedisClient, index: number) => void) | null = null;

vi.mock('ioredis', () => {
  return {
    default: function MockIoredisCtor() {
      const client = new MockRedisClient();
      const idx = createdClients.length;
      createdClients.push(client);
      if (nextClientBehavior) {
        nextClientBehavior(client, idx);
      }
      return client;
    },
  };
});

import {
  closeRedisConnection,
  ensureRedisConnection,
  getRedisClient,
} from '../src/infra/redis/redis.js';
import { DistributedLockManager } from '../src/infra/lock/distributedLock.js';

describe('Phase 2.5.3.1 Redis Cold-Start Initialization & Distributed Lock Hardening (Mocked ioredis)', () => {
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    createdClients.length = 0;
    nextClientBehavior = null;
    process.env = { ...savedEnv, NODE_ENV: 'test', REDIS_URL: 'redis://mock-redis:6379' };
    delete process.env.ALLOW_MEMORY_LOCK_FALLBACK;
    delete process.env.SINGLE_INSTANCE_DEPLOYMENT;
    delete process.env.INSTANCE_COUNT;
    await closeRedisConnection();
  });

  afterEach(async () => {
    await closeRedisConnection();
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('initializes a fresh lazy client from wait -> ready and acquires Redis lock', async () => {
    const client = getRedisClient() as unknown as MockRedisClient;
    expect(client).toBeTruthy();
    expect(client.status).toBe('wait');

    const manager = new DistributedLockManager();
    const lock = await manager.acquireLock('offer:canonical:merch-amazon:abc', 60);

    expect(client.connectCalls).toBe(1);
    expect(client.status).toBe('ready');
    expect(lock.acquired).toBe(true);
    expect(lock.token).toBeTruthy();
    expect(client.store.get('lock:offer:canonical:merch-amazon:abc')?.value).toBe(lock.token);
  });

  it('coalesces concurrent initialization requests onto a single client and single connect() call', async () => {
    nextClientBehavior = (client) => {
      client.connectDelayMs = 20;
    };

    const manager = new DistributedLockManager();
    const results = await Promise.all([
      manager.acquireLock('offer:canonical:concurrent-init', 60),
      manager.acquireLock('offer:canonical:concurrent-init', 60),
      manager.acquireLock('offer:canonical:concurrent-init', 60),
      ensureRedisConnection(),
      ensureRedisConnection(),
    ]);

    expect(createdClients).toHaveLength(1);
    expect(createdClients[0].connectCalls).toBe(1);

    const lockResults = results.slice(0, 3) as Array<{ acquired: boolean }>;
    expect(lockResults.filter((r) => r.acquired)).toHaveLength(1);
    expect(lockResults.filter((r) => !r.acquired)).toHaveLength(2);
  });

  it('does not treat wait, connecting, or reconnecting status as lock-ready on timeout/failure', async () => {
    const client = getRedisClient() as unknown as MockRedisClient;
    client.status = 'reconnecting';
    client.once = (() => client) as any; // Simulate client stuck reconnecting without emitting ready

    const resolved = await ensureRedisConnection(client as any);
    expect(resolved).toBeNull();
  });

  it('recovers and creates a fresh client after connection failure / end event', async () => {
    nextClientBehavior = (client, idx) => {
      if (idx === 0) {
        client.shouldFailConnect = true;
      }
    };

    const firstAttempt = await ensureRedisConnection();
    expect(firstAttempt).toBeNull();
    expect(createdClients).toHaveLength(1);
    expect(createdClients[0].status).toBe('end');

    // Second attempt creates a fresh client once previous ended cleanly
    const secondAttempt = (await ensureRedisConnection()) as unknown as MockRedisClient;
    expect(secondAttempt).toBeTruthy();
    expect(secondAttempt.status).toBe('ready');
    expect(createdClients).toHaveLength(2);
  });

  it('fails closed (503) in production when Redis connection fails', async () => {
    process.env.NODE_ENV = 'production';
    nextClientBehavior = (client) => {
      client.shouldFailConnect = true;
    };

    const manager = new DistributedLockManager();
    await expect(
      manager.acquireLock('offer:canonical:prod-fail-closed', 60)
    ).rejects.toMatchObject({
      statusCode: 503,
    });
  });

  it('permits explicit single-instance production fallback ONLY when all override flags match', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_MEMORY_LOCK_FALLBACK = 'true';
    process.env.SINGLE_INSTANCE_DEPLOYMENT = 'true';
    process.env.INSTANCE_COUNT = '1';

    nextClientBehavior = (client) => {
      client.shouldFailConnect = true;
    };

    const manager = new DistributedLockManager();
    const lock1 = await manager.acquireLock('offer:canonical:single-instance', 60);
    expect(lock1.acquired).toBe(true);

    const lock2 = await manager.acquireLock('offer:canonical:single-instance', 60);
    expect(lock2.acquired).toBe(false);
    expect(await manager.releaseLock('offer:canonical:single-instance', lock1.token!)).toBe(true);
  });

  it('enforces Lua ownership tokens on Redis renewLock and releaseLock', async () => {
    const manager = new DistributedLockManager();
    const lock = await manager.acquireLock('offer:canonical:ownership-test', 60);
    expect(lock.acquired).toBe(true);

    // Wrong token cannot renew or release
    expect(await manager.renewLock('offer:canonical:ownership-test', 'wrong-token', 120)).toBe(false);
    expect(await manager.releaseLock('offer:canonical:ownership-test', 'wrong-token')).toBe(false);
    expect(await manager.isLocked('offer:canonical:ownership-test')).toBe(true);

    // Owner token renews TTL and releases cleanly
    expect(await manager.renewLock('offer:canonical:ownership-test', lock.token!, 120)).toBe(true);
    expect(createdClients[0].store.get('lock:offer:canonical:ownership-test')?.ttlSeconds).toBe(120);
    expect(await manager.releaseLock('offer:canonical:ownership-test', lock.token!)).toBe(true);
    expect(await manager.isLocked('offer:canonical:ownership-test')).toBe(false);
  });
});
