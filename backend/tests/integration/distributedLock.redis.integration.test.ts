import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DistributedLockManager } from '../../src/infra/lock/distributedLock.js';
import { closeRedisConnection, ensureRedisConnection, getRedisClient } from '../../src/infra/redis/redis.js';

function isVerifiedIsolatedLocalRedisUrl(rawUrl?: string): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host.includes('upstash.io')) return false;
    return ['localhost', '127.0.0.1', '::1', 'redis-test'].includes(host);
  } catch {
    return false;
  }
}

const rawTestRedisUrl = process.env.TEST_REDIS_URL;
const canRunRedisIntegration = isVerifiedIsolatedLocalRedisUrl(rawTestRedisUrl);

describe.skipIf(!canRunRedisIntegration)(
  'Phase 2.5.5 Real Redis Integration Suite (Isolated Local Instance)',
  () => {
    const savedRedisUrl = process.env.REDIS_URL;
    const prefix = `it:${crypto.randomUUID()}`;
    const trackedKeys: string[] = [];

    beforeEach(async () => {
      process.env.REDIS_URL = rawTestRedisUrl;
      await closeRedisConnection();
    });

    afterEach(async () => {
      const client = getRedisClient();
      if (client && client.status === 'ready' && trackedKeys.length > 0) {
        await client.del(...trackedKeys.map((k) => `lock:${k}`));
      }
      trackedKeys.length = 0;
      await closeRedisConnection();
      if (savedRedisUrl === undefined) {
        delete process.env.REDIS_URL;
      } else {
        process.env.REDIS_URL = savedRedisUrl;
      }
    });

    it('acquires, blocks competing worker, renews with Lua ownership, and releases cleanly', async () => {
      const key = `${prefix}:offer:canonical:merch-amazon:lock1`;
      trackedKeys.push(key);

      const mgrA = new DistributedLockManager();
      const mgrB = new DistributedLockManager();

      const lockA = await mgrA.acquireLock(key, 30);
      expect(lockA.acquired).toBe(true);
      expect(lockA.token).toBeTruthy();

      const competing = await mgrB.acquireLock(key, 30);
      expect(competing.acquired).toBe(false);
      expect(competing.token).toBeNull();

      // Ownership-safe renewal & wrong-token rejection
      expect(await mgrB.renewLock(key, 'forged-token', 60)).toBe(false);
      expect(await mgrB.releaseLock(key, 'forged-token')).toBe(false);
      expect(await mgrA.renewLock(key, lockA.token!, 60)).toBe(true);

      // Owner release unblocks second worker
      expect(await mgrA.releaseLock(key, lockA.token!)).toBe(true);
      const lockB = await mgrB.acquireLock(key, 30);
      expect(lockB.acquired).toBe(true);
      await mgrB.releaseLock(key, lockB.token!);
    });

    it('expires short TTL lease automatically and rejects renewal after expiration', async () => {
      const key = `${prefix}:offer:canonical:merch-amazon:ttl-expiry`;
      trackedKeys.push(key);

      const mgr = new DistributedLockManager();
      const lock1 = await mgr.acquireLock(key, 1);
      expect(lock1.acquired).toBe(true);

      await new Promise((r) => setTimeout(r, 1250));

      expect(await mgr.renewLock(key, lock1.token!, 30)).toBe(false);
      const lock2 = await mgr.acquireLock(key, 30);
      expect(lock2.acquired).toBe(true);
      await mgr.releaseLock(key, lock2.token!);
    });

    it('recovers Redis connection cleanly after close and coordinates manual vs discovery canonical key contention', async () => {
      const client1 = await ensureRedisConnection();
      expect(client1?.status).toBe('ready');

      await closeRedisConnection();
      const client2 = await ensureRedisConnection();
      expect(client2?.status).toBe('ready');

      // Shared canonical lock contention between simulated manual create and discovery import
      const canonicalHash = crypto.createHash('sha256').update('amazon:asin:B0REALRDIS').digest('hex');
      const sharedCanonicalKey = `${prefix}:offer:canonical:merch-amazon:${canonicalHash}`;
      trackedKeys.push(sharedCanonicalKey);

      const manualMgr = new DistributedLockManager();
      const discoveryMgr = new DistributedLockManager();

      const manualLock = await manualMgr.acquireLock(sharedCanonicalKey, 30);
      expect(manualLock.acquired).toBe(true);

      const discLock = await discoveryMgr.acquireLock(sharedCanonicalKey, 30);
      expect(discLock.acquired).toBe(false);

      await manualMgr.releaseLock(sharedCanonicalKey, manualLock.token!);
    });
  }
);
