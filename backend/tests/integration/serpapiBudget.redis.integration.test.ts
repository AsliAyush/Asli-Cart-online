import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SerpApiGlobalBudgetManager } from '../../src/infra/cache/serpapiBudget.js';
import { closeRedisConnection, ensureRedisConnection } from '../../src/infra/redis/redis.js';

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
  'Phase 2A.2 Real Redis Global Budget Integration Suite (Isolated Local Instance)',
  () => {
    const savedRedisUrl = process.env.REDIS_URL;
    const savedNodeEnv = process.env.NODE_ENV;
    const savedAllowFallback = process.env.ALLOW_MEMORY_LOCK_FALLBACK;
    const savedSingleInstance = process.env.SINGLE_INSTANCE_DEPLOYMENT;
    const trackedKeys = new Set<string>();

    function trackReservationKeys(keys: { dailyKey: string; monthlyKey: string; reservationKey?: string }) {
      trackedKeys.add(keys.dailyKey);
      trackedKeys.add(keys.monthlyKey);
      if (keys.reservationKey) {
        trackedKeys.add(keys.reservationKey);
      }
    }

    beforeEach(async () => {
      process.env.REDIS_URL = rawTestRedisUrl;
      process.env.NODE_ENV = 'test';
      delete process.env.ALLOW_MEMORY_LOCK_FALLBACK;
      delete process.env.SINGLE_INSTANCE_DEPLOYMENT;
      await closeRedisConnection();
    });

    afterEach(async () => {
      process.env.REDIS_URL = rawTestRedisUrl;
      process.env.NODE_ENV = 'test';
      await closeRedisConnection();

      const client = await ensureRedisConnection();
      if (client && client.status === 'ready' && trackedKeys.size > 0) {
        await client.del(...Array.from(trackedKeys));
      }
      trackedKeys.clear();
      await closeRedisConnection();

      if (savedRedisUrl === undefined) {
        delete process.env.REDIS_URL;
      } else {
        process.env.REDIS_URL = savedRedisUrl;
      }
      if (savedNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = savedNodeEnv;
      }
      if (savedAllowFallback === undefined) {
        delete process.env.ALLOW_MEMORY_LOCK_FALLBACK;
      } else {
        process.env.ALLOW_MEMORY_LOCK_FALLBACK = savedAllowFallback;
      }
      if (savedSingleInstance === undefined) {
        delete process.env.SINGLE_INSTANCE_DEPLOYMENT;
      } else {
        process.env.SINGLE_INSTANCE_DEPLOYMENT = savedSingleInstance;
      }
    });

    it('1 & 2. performs atomic daily and monthly reservations with valid TTLs in real Redis', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 25,
        monthlyLimit: 100,
        keyPrefix: prefix,
      });

      const res = await mgr.reserveBudget(6, { timeoutMs: 30000 });
      trackReservationKeys(res);

      expect(res.backend).toBe('redis');
      expect(res.reservedCalls).toBe(6);
      expect(res.reservationTtlSeconds).toBeGreaterThanOrEqual(2100);

      const client = await ensureRedisConnection();
      expect(client?.status).toBe('ready');

      expect(await client!.get(res.dailyKey)).toBe('6');
      expect(await client!.get(res.monthlyKey)).toBe('6');
      expect(await client!.get(res.reservationKey)).toBe('6');
      expect(await client!.ttl(res.dailyKey)).toBeGreaterThan(0);
      expect(await client!.ttl(res.monthlyKey)).toBeGreaterThan(0);
      expect(await client!.ttl(res.reservationKey)).toBeGreaterThan(0);
    });

    it('3. enforces atomic budget boundary under concurrent reservations in real Redis', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 10,
        monthlyLimit: 50,
        keyPrefix: prefix,
      });

      const outcomes = await Promise.allSettled([
        mgr.reserveBudget(4),
        mgr.reserveBudget(4),
        mgr.reserveBudget(4),
        mgr.reserveBudget(4),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o) => o.status === 'rejected');

      for (const item of fulfilled) {
        if (item.status === 'fulfilled') {
          trackReservationKeys(item.value);
        }
      }
      const keyNames = mgr.getKeyNames();
      trackReservationKeys({ dailyKey: keyNames.dailyKey, monthlyKey: keyNames.monthlyKey });

      expect(fulfilled).toHaveLength(2);
      expect(rejected).toHaveLength(2);
      for (const rej of rejected) {
        if (rej.status === 'rejected') {
          expect((rej.reason as any).statusCode).toBe(429);
        }
      }

      const client = await ensureRedisConnection();
      expect(await client!.get(keyNames.dailyKey)).toBe('8');
      expect(await client!.get(keyNames.monthlyKey)).toBe('8');
    });

    it('4 & 5. rejects daily and monthly budget exhaustion cleanly without leaking Redis keys', async () => {
      const dailyPrefix = `it:budget:${crypto.randomUUID()}`;
      const dailyMgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 5,
        monthlyLimit: 100,
        keyPrefix: dailyPrefix,
      });
      const r1 = await dailyMgr.reserveBudget(5);
      trackReservationKeys(r1);

      let dailyErr: any = null;
      try {
        await dailyMgr.reserveBudget(1);
      } catch (err) {
        dailyErr = err;
      }
      expect(dailyErr?.statusCode).toBe(429);
      expect(String(dailyErr?.message)).toContain('daily');
      expect(String(dailyErr?.message)).not.toContain(dailyPrefix);

      const monthlyPrefix = `it:budget:${crypto.randomUUID()}`;
      const monthlyMgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 100,
        monthlyLimit: 4,
        keyPrefix: monthlyPrefix,
      });
      const r2 = await monthlyMgr.reserveBudget(4);
      trackReservationKeys(r2);

      let monthlyErr: any = null;
      try {
        await monthlyMgr.reserveBudget(1);
      } catch (err) {
        monthlyErr = err;
      }
      expect(monthlyErr?.statusCode).toBe(429);
      expect(String(monthlyErr?.message)).toContain('monthly');
      expect(String(monthlyErr?.message)).not.toContain(monthlyPrefix);

      const client = await ensureRedisConnection();
      expect(await client!.get(r1.dailyKey)).toBe('5');
      expect(await client!.get(r2.monthlyKey)).toBe('4');
    });

    it('6, 7 & 8. handles full settlement, partial refund, and prevents duplicate settlement', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 50,
        monthlyLimit: 200,
        keyPrefix: prefix,
      });

      // Full consumption: reserved 4, actual 4 -> refund 0
      const fullRes = await mgr.reserveBudget(4);
      trackReservationKeys(fullRes);
      const fullSettlement = await mgr.settleBudget(fullRes, 4);
      expect(fullSettlement).toEqual({
        settled: true,
        refundedCalls: 0,
        alreadySettled: false,
      });

      const client = await ensureRedisConnection();
      expect(await client!.get(fullRes.dailyKey)).toBe('4');
      expect(await client!.get(fullRes.reservationKey)).toBeNull();

      // Partial refund: reserved 10, actual 3 -> refund 7
      const partialRes = await mgr.reserveBudget(10);
      trackReservationKeys(partialRes);
      expect(await client!.get(partialRes.dailyKey)).toBe('14');

      const partialSettlement = await mgr.settleBudget(partialRes, 3);
      expect(partialSettlement).toEqual({
        settled: true,
        refundedCalls: 7,
        alreadySettled: false,
      });
      expect(await client!.get(partialRes.dailyKey)).toBe('7');
      expect(await client!.get(partialRes.monthlyKey)).toBe('7');
      expect(await client!.get(partialRes.reservationKey)).toBeNull();

      // Duplicate settlement on same object AND cloned copy -> zero refund
      const dupSameObj = await mgr.settleBudget(partialRes, 0);
      expect(dupSameObj).toEqual({ settled: false, refundedCalls: 0, alreadySettled: true });

      const dupClone = await mgr.settleBudget({ ...partialRes, settled: false }, 0);
      expect(dupClone).toEqual({ settled: false, refundedCalls: 0, alreadySettled: true });
      expect(await client!.get(partialRes.dailyKey)).toBe('7');
      expect(await client!.get(partialRes.monthlyKey)).toBe('7');
    });

    it('9. expires short-lived reservation key in Redis and retains conservative deduction', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 25,
        monthlyLimit: 100,
        reservationTtlSeconds: 1,
        keyPrefix: prefix,
      });

      const res = await mgr.reserveBudget(6);
      trackReservationKeys(res);
      expect(res.reservationTtlSeconds).toBe(1);

      await new Promise((r) => setTimeout(r, 1300));

      const client = await ensureRedisConnection();
      expect(await client!.get(res.reservationKey)).toBeNull();

      const lateSettlement = await mgr.settleBudget(res, 1);
      expect(lateSettlement).toEqual({
        settled: false,
        refundedCalls: 0,
        alreadySettled: true,
      });
      // Conservative deduction retained when reservation expired prior to settlement
      expect(await client!.get(res.dailyKey)).toBe('6');
      expect(await client!.get(res.monthlyKey)).toBe('6');
    });

    it('10 & 11. fails closed on Redis outage during reservation (prod) and retains conservative deduction on settlement failure', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 30,
        monthlyLimit: 300,
        keyPrefix: prefix,
      });

      // First reserve cleanly against live local Redis
      const res = await mgr.reserveBudget(5);
      trackReservationKeys(res);
      expect(res.backend).toBe('redis');

      // Simulate real Redis outage using unreachable local port (no mock)
      process.env.REDIS_URL = 'redis://127.0.0.1:6399';
      await closeRedisConnection();

      // 11. Settlement fails gracefully without losing conservative deduction in Redis
      const failedSettlement = await mgr.settleBudget(res, 1);
      expect(failedSettlement).toEqual({
        settled: false,
        refundedCalls: 0,
        alreadySettled: false,
      });

      // 10. Multi-instance production reservation fails closed (503) when Redis is unreachable
      process.env.NODE_ENV = 'production';
      let reserveErr: any = null;
      try {
        await mgr.reserveBudget(2);
      } catch (err) {
        reserveErr = err;
      }
      expect(reserveErr?.statusCode).toBe(503);

      // Reconnect real Redis and confirm conservative deduction remained intact
      process.env.NODE_ENV = 'test';
      process.env.REDIS_URL = rawTestRedisUrl;
      await closeRedisConnection();
      const client = await ensureRedisConnection();
      expect(await client!.get(res.dailyKey)).toBe('5');
      expect(await client!.get(res.monthlyKey)).toBe('5');
      expect(await client!.get(res.reservationKey)).toBe('5');
    });

    it('12. never refunds beyond the originally reserved amount in Redis', async () => {
      const prefix = `it:budget:${crypto.randomUUID()}`;
      const mgr = new SerpApiGlobalBudgetManager({
        dailyLimit: 50,
        monthlyLimit: 500,
        keyPrefix: prefix,
      });

      const baseRes = await mgr.reserveBudget(10);
      trackReservationKeys(baseRes);
      await mgr.settleBudget(baseRes, 10);

      const secondRes = await mgr.reserveBudget(4);
      trackReservationKeys(secondRes);

      // Tamper local reservation copy + pass negative actualCalls
      const tampered = { ...secondRes, reservedCalls: 9999 };
      const settlement = await mgr.settleBudget(tampered, -50);

      expect(settlement).toEqual({
        settled: true,
        refundedCalls: 4,
        alreadySettled: false,
      });

      const client = await ensureRedisConnection();
      expect(await client!.get(secondRes.dailyKey)).toBe('10');
      expect(await client!.get(secondRes.monthlyKey)).toBe('10');
    });
  }
);
