import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { SerpApiGlobalBudgetManager, serpApiGlobalBudget } from '../src/infra/cache/serpapiBudget.js';
import {
  SerpApiPreviewCache,
  buildSerpApiPreviewCacheKey,
  buildSerpApiPreviewFingerprint,
  serpApiPreviewCache,
} from '../src/infra/cache/serpapiPreviewCache.js';
import { SerpApiClient } from '../src/infra/integrations/serpapi/serpapiClient.js';
import { SerpApiUrlResolver } from '../src/infra/integrations/serpapi/serpapiUrlResolver.js';
import { DistributedLockManager } from '../src/infra/lock/distributedLock.js';
import * as redisModule from '../src/infra/redis/redis.js';
import { resetSerpApiPreviewRateLimiterMemory } from '../src/middlewares/serpapiRateLimiter.js';
import { SerpApiDiscoveryService } from '../src/services/serpapiDiscovery.service.js';
import { setupTestEnvironment } from './testHelper.js';

vi.mock('../src/infra/database/prisma.js', () => {
  const getMock = () => (globalThis as any).currentMockPrisma;
  return {
    default: new Proxy(
      {},
      {
        get: (_target, prop) => {
          const mock = getMock();
          return mock[prop];
        },
      }
    ),
    prisma: new Proxy(
      {},
      {
        get: (_target, prop) => {
          const mock = getMock();
          return mock[prop];
        },
      }
    ),
  };
});

describe('Phase 2A.1 — Lock Renewal, Cancellation, Global Budget & Bounded Cache', () => {
  const savedEnv = { ...process.env };
  const originalSerpApiEnabled = env.SERPAPI_ENABLED;
  const originalSerpApiKey = env.SERPAPI_API_KEY;
  const TEST_SECRET_KEY = 'serpapi-phase2a1-secret-9999';

  beforeEach(async () => {
    process.env.REDIS_URL = '';
    process.env.SERPAPI_ENABLED = 'true';
    process.env.SERPAPI_API_KEY = TEST_SECRET_KEY;
    (env as any).SERPAPI_ENABLED = true;
    (env as any).SERPAPI_API_KEY = TEST_SECRET_KEY;

    resetSerpApiPreviewRateLimiterMemory();
    serpApiPreviewCache.clearMemory();
    serpApiGlobalBudget.clearMemory();
    await setupTestEnvironment();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...savedEnv };
    (env as any).SERPAPI_ENABLED = originalSerpApiEnabled;
    (env as any).SERPAPI_API_KEY = originalSerpApiKey;
    resetSerpApiPreviewRateLimiterMemory();
    serpApiPreviewCache.clearMemory();
    serpApiGlobalBudget.clearMemory();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mockJsonResponse(body: any, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  it('1. renews the distributed lock periodically during a preview lasting beyond its initial TTL without waiting 30s in real time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-07T12:00:00Z'));

    process.env.SERPAPI_PREVIEW_LOCK_TTL_SECONDS = '6';
    const locks = new DistributedLockManager();
    const acquireSpy = vi.spyOn(locks, 'acquireLock');
    const renewSpy = vi.spyOn(locks, 'renewLock');
    const releaseSpy = vi.spyOn(locks, 'releaseLock');

    const cache = new SerpApiPreviewCache({ ttlSeconds: 120 });
    const budget = new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 });

    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              mockJsonResponse({
                search_metadata: { id: 'search_long_1', status: 'Success' },
                shopping_results: [
                  {
                    position: 1,
                    title: 'Sony WH-1000XM5 Slow Response',
                    price: '₹24,990',
                    source: 'Amazon.in',
                    link: 'https://www.amazon.in/dp/B09XS7JWHH',
                    thumbnail: 'https://m.media-amazon.com/images/I/61vJtKbAssL._SL1500_.jpg',
                  },
                ],
              })
            );
          }, 9000); // Exceeds 6s TTL under fake time (or >30s scaled proportionally)
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY, timeoutMs: 20000 });
    const svc = new SerpApiDiscoveryService({
      client,
      urlResolver: new SerpApiUrlResolver(client),
      previewCache: cache,
      lockManager: locks,
      globalBudget: budget,
      previewLockWaitMs: 0,
      previewLockRenewIntervalMs: 2000,
    });

    const previewPromise = svc.previewDiscovery({
      query: 'Long Running Watch',
      categoryId: 'cat-electronics',
    });

    // Advance past t=2s, 4s, 6s (original 6s TTL), 8s — renewals keep lock alive!
    await vi.advanceTimersByTimeAsync(2500);
    expect(renewSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

    await vi.advanceTimersByTimeAsync(4000); // now at t=6.5s (> 6s original TTL)
    // Concurrent identical request at t=6.5s is STILL blocked (no duplicate SerpAPI fetch!)
    await expect(
      svc.previewDiscovery({ query: 'Long Running Watch', categoryId: 'cat-electronics' })
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000); // now at t=9.5s -> fetch finishes
    const result = await previewPromise;
    expect(result.products).toHaveLength(1);
    expect(acquireSpy).toHaveBeenCalledTimes(2); // 1 succeeded, 1 blocked
    expect(renewSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // No further renewals occur after completion
    const renewCountAtFinish = renewSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6000);
    expect(renewSpy.mock.calls.length).toBe(renewCountAtFinish);
  });

  it('2, 3 & 4. aborts further upstream follow-up lookups on lock renewal failure/ownership loss and never releases a newer request lock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-07T12:00:00Z'));

    const locks = new DistributedLockManager();
    const budget = new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 });
    const cache = new SerpApiPreviewCache({ ttlSeconds: 120 });

    // Simulate renewal returning false on first tick (ownership lost / expired)
    const renewSpy = vi.spyOn(locks, 'renewLock').mockResolvedValueOnce(false);
    const releaseSpy = vi.spyOn(locks, 'releaseLock');

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('engine') === 'google_shopping') {
        return mockJsonResponse({
          search_metadata: { id: 's_loss', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony XM5 Item 1',
              price: '₹24,990',
              product_id: 'gp-loss-1',
              product_link: 'https://www.google.co.in/shopping/product/gp-loss-1',
            },
            {
              position: 2,
              title: 'Sony XM5 Item 2',
              price: '₹25,990',
              product_id: 'gp-loss-2',
              product_link: 'https://www.google.co.in/shopping/product/gp-loss-2',
            },
          ],
        });
      }

      // First follow-up lookup stays slow and aborts immediately when signal aborts on lock loss
      return new Promise<Response>((resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(init.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          return;
        }
        const timer = setTimeout(() => {
          resolve(
            mockJsonResponse({
              sellers_results: {
                online_sellers: [
                  {
                    name: 'Amazon.in',
                    link: 'https://www.amazon.in/dp/B09XS7JWHH',
                    extracted_price: 24990,
                    price: '₹24,990',
                  },
                ],
              },
            })
          );
        }, 200);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY, timeoutMs: 10000 });
    const svc = new SerpApiDiscoveryService({
      client,
      urlResolver: new SerpApiUrlResolver(client),
      previewCache: cache,
      lockManager: locks,
      globalBudget: budget,
      previewLockWaitMs: 0,
      previewLockRenewIntervalMs: 40,
    });

    const failingPromise = svc.previewDiscovery({
      query: 'Lock Loss Headphone',
      categoryId: 'cat-electronics',
      maxProductLookups: 5,
    });

    // Attach catch expectation BEFORE advancing timers so unhandled rejection never occurs
    const rejectionAssertion = expect(failingPromise).rejects.toMatchObject({ statusCode: 409 });

    await vi.advanceTimersByTimeAsync(100);
    await rejectionAssertion;

    expect(renewSpy).toHaveBeenCalledTimes(1);
    // 1 search + at most 1 follow-up lookup started before lock loss; gp-loss-2 MUST NOT start!
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Unused budget slots (5 reserved - 2 actual calls = 3? actually 1 + 5 = 6 reserved, 2 used -> 4 refunded)
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(2);
    // Partial failed run was NOT cached
    expect(cache.getMemorySize()).toBe(0);

    // Ownership verification check: simulate Request B holding a fresh lock while Request A cleanup runs with stale token
    const freshLock = await locks.acquireLock('serpapi:preview:v1:stale-ownership-check', 30);
    expect(freshLock.acquired).toBe(true);
    expect(await locks.releaseLock('serpapi:preview:v1:stale-ownership-check', 'older-stale-token')).toBe(
      false
    );
    expect(await locks.isLocked('serpapi:preview:v1:stale-ownership-check')).toBe(true);
    expect(await locks.releaseLock('serpapi:preview:v1:stale-ownership-check', freshLock.token!)).toBe(
      true
    );
    expect(releaseSpy).toHaveBeenCalled();
  });

  it('5, 6 & 7. enforces global daily and monthly budgets atomically including concurrent reservations', async () => {
    // A: Daily budget exhaustion
    const dailyBudget = new SerpApiGlobalBudgetManager({ dailyLimit: 5, monthlyLimit: 500 });
    const cache = new SerpApiPreviewCache({ ttlSeconds: 120 });

    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse({
        search_metadata: { id: 's_bud_1', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Sony XM5 Budget',
            price: '₹24,990',
            source: 'Amazon.in',
            link: 'https://www.amazon.in/dp/B09XS7JWHH',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const svcDaily = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: cache,
      globalBudget: dailyBudget,
    });

    // Two concurrent requests each needing worst-case 4 calls (1 search + 3 lookups) when dailyLimit=5:
    // ONLY one can reserve 4 slots atomically; the second MUST fail cleanly with 429 before calling fetch!
    const results = await Promise.allSettled([
      svcDaily.previewDiscovery({
        query: 'Concurrent Budget A',
        categoryId: 'cat-electronics',
        maxSearchRequests: 1,
        maxProductLookups: 3,
      }),
      svcDaily.previewDiscovery({
        query: 'Concurrent Budget B',
        categoryId: 'cat-electronics',
        maxSearchRequests: 1,
        maxProductLookups: 3,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({
      statusCode: 429,
      message: expect.stringContaining('Global daily SerpAPI call budget reached'),
    });
    expect(rejected[0].reason.message).not.toContain('budget:serpapi:');
    // Winner issued 1 actual search call (3 lookup slots refunded) -> dailyUsed === 1!
    expect(dailyBudget.getMemoryUsageSnapshot().dailyUsed).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // B: Monthly budget exhaustion
    const monthlyBudget = new SerpApiGlobalBudgetManager({ dailyLimit: 500, monthlyLimit: 2 });
    const svcMonthly = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: new SerpApiPreviewCache({ ttlSeconds: 0 }),
      globalBudget: monthlyBudget,
    });

    // Uses 1 call (maxSearch=1, maxLookups=1 -> reserves 2, settles 1)
    await svcMonthly.previewDiscovery({
      query: 'Monthly First',
      categoryId: 'cat-electronics',
      maxSearchRequests: 1,
      maxProductLookups: 1,
    });
    expect(monthlyBudget.getMemoryUsageSnapshot().monthlyUsed).toBe(1);

    // Next request needs 1+1=2 > 1 remaining -> rejected with 429 BEFORE fetch
    const callsBeforeMonthlyBlock = fetchMock.mock.calls.length;
    await expect(
      svcMonthly.previewDiscovery({
        query: 'Monthly Second',
        categoryId: 'cat-electronics',
        maxSearchRequests: 1,
        maxProductLookups: 1,
      })
    ).rejects.toMatchObject({
      statusCode: 429,
      message: expect.stringContaining('Global monthly SerpAPI call budget reached'),
    });
    expect(fetchMock.mock.calls.length).toBe(callsBeforeMonthlyBlock);
  });

  it('8, 9, 10 & 12. counts actual outgoing HTTP calls, refunds unused reservations without double-refunds, and charges 0 on cache hits', async () => {
    const budget = new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 });
    const cache = new SerpApiPreviewCache({ ttlSeconds: 120 });

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('engine') === 'google_shopping') {
        return mockJsonResponse({
          search_metadata: { id: 's_acct_1', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Item A',
              price: '₹15,000',
              product_id: 'gp-acct-1',
              product_link: 'https://www.google.co.in/shopping/product/gp-acct-1',
            },
            {
              position: 2,
              title: 'Item B',
              price: '₹18,000',
              product_id: 'gp-acct-2',
              product_link: 'https://www.google.co.in/shopping/product/gp-acct-2',
            },
          ],
        });
      }
      return mockJsonResponse({
        sellers_results: {
          online_sellers: [
            {
              name: 'Amazon.in',
              link: 'https://www.amazon.in/dp/B09XS7JWHH',
              extracted_price: 15000,
              price: '₹15,000',
            },
          ],
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY });
    const svc = new SerpApiDiscoveryService({
      client,
      urlResolver: new SerpApiUrlResolver(client),
      previewCache: cache,
      globalBudget: budget,
    });

    // Requests maxSearch=1, maxLookups=10 (11 reserved), actually issues 1 search + 2 lookups = 3 calls
    const res1 = await svc.previewDiscovery({
      query: 'Accounting Headphones',
      categoryId: 'cat-electronics',
      maxSearchRequests: 1,
      maxProductLookups: 10,
    });
    expect(res1.budget.searchRequestsIssued).toBe(1);
    expect(res1.budget.lookupRequestsIssued).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(3);

    // Cache hit consumes ZERO budget & makes ZERO fetch calls
    const resCached = await svc.previewDiscovery({
      query: 'Accounting Headphones',
      categoryId: 'cat-electronics',
      maxSearchRequests: 1,
      maxProductLookups: 10,
    });
    expect(resCached.cache.hit).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(3);

    // Direct double-refund guard check
    const reservation = await budget.reserveBudget(10);
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(13);

    const firstSettle = await budget.settleBudget(reservation, 2);
    expect(firstSettle).toEqual({ settled: true, refundedCalls: 8, alreadySettled: false });
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(5);

    const secondSettle = await budget.settleBudget(reservation, 2);
    expect(secondSettle).toEqual({ settled: false, refundedCalls: 0, alreadySettled: true });
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(5);
  });

  it('11. fails closed with 503 in multi-instance production when Redis is unavailable for budget and exercises Redis Lua script accounting', async () => {
    // Production without single-instance fallback must fail closed (503) before any fetch
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_MEMORY_LOCK_FALLBACK;
    delete process.env.SINGLE_INSTANCE_DEPLOYMENT;
    vi.spyOn(redisModule, 'getRedisClient').mockReturnValue(null);

    const prodBudget = new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 });
    await expect(prodBudget.reserveBudget(5)).rejects.toMatchObject({ statusCode: 503 });

    // Redis Lua reservation + idempotent settlement path with mocked ready Redis
    const evalMock = vi
      .fn()
      .mockResolvedValueOnce([1, 'OK', 5, 50, 5, 500]) // reserveBudget
      .mockResolvedValueOnce([1, 3]) // 1st settle refunds 3
      .mockResolvedValueOnce([0, 0]); // duplicate settle returns 0
    vi.spyOn(redisModule, 'getRedisClient').mockReturnValue({
      status: 'ready',
      eval: evalMock,
    } as any);

    const reservation = await prodBudget.reserveBudget(5);
    expect(reservation.reservedCalls).toBe(5);

    const settle1 = await prodBudget.settleBudget(reservation, 2);
    expect(settle1).toEqual({ settled: true, refundedCalls: 3, alreadySettled: false });

    // Simulate separate handle trying to replay Redis settle with same keys
    const duplicateHandle = { ...reservation, settled: false };
    const settle2 = await prodBudget.settleBudget(duplicateHandle, 2);
    expect(settle2).toEqual({ settled: false, refundedCalls: 0, alreadySettled: true });
  });

  it('13 & 14. enforces bounded LRU eviction in memory cache, preserves TTL expiry, and separates normalized location keys cleanly', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T14:00:00Z'));

    // Fingerprint location normalization & separation
    const fpMumbai = buildSerpApiPreviewFingerprint({
      query: 'iPhone 15',
      categoryId: 'cat-mobiles',
      gl: 'in',
      hl: 'en',
      location: '  Mumbai,   India ',
      currency: null,
      minPrice: null,
      maxPrice: null,
      minRating: null,
      allowedMerchants: null,
      maxProducts: 10,
      maxSearchRequests: 1,
      maxProductLookups: 5,
    });
    const fpMumbaiNormalized = buildSerpApiPreviewFingerprint({
      query: 'iPhone 15',
      categoryId: 'cat-mobiles',
      gl: 'in',
      hl: 'en',
      location: 'mumbai, india',
      currency: null,
      minPrice: null,
      maxPrice: null,
      minRating: null,
      allowedMerchants: null,
      maxProducts: 10,
      maxSearchRequests: 1,
      maxProductLookups: 5,
    });
    const fpDelhi = buildSerpApiPreviewFingerprint({
      query: 'iPhone 15',
      categoryId: 'cat-mobiles',
      gl: 'in',
      hl: 'en',
      location: 'Delhi, India',
      currency: null,
      minPrice: null,
      maxPrice: null,
      minRating: null,
      allowedMerchants: null,
      maxProducts: 10,
      maxSearchRequests: 1,
      maxProductLookups: 5,
    });
    expect(fpMumbai).toBe(fpMumbaiNormalized);
    expect(fpMumbai).not.toBe(fpDelhi);

    // LRU bounded memory eviction (max 2 entries)
    const boundedCache = new SerpApiPreviewCache({ ttlSeconds: 60, maxMemoryEntries: 2 });
    const sampleValue = (label: string) => ({
      dryRun: true as const,
      databaseWritesPerformed: false as const,
      budget: { rateLimited: false, lookupRequestsSkippedRateLimit: 0 },
      label,
    });

    const k1 = buildSerpApiPreviewCacheKey('fp1');
    const k2 = buildSerpApiPreviewCacheKey('fp2');
    const k3 = buildSerpApiPreviewCacheKey('fp3');

    await boundedCache.set(k1, sampleValue('one'));
    await boundedCache.set(k2, sampleValue('two'));
    expect(boundedCache.getMemorySize()).toBe(2);

    // Hit k1 so k2 becomes least-recently-used
    expect(await boundedCache.get(k1)).toMatchObject({ label: 'one' });

    // Insert k3 -> evicts k2 cleanly, keeps k1 & k3
    await boundedCache.set(k3, sampleValue('three'));
    expect(boundedCache.getMemorySize()).toBe(2);
    expect(await boundedCache.get(k2)).toBeNull();
    expect(await boundedCache.get(k1)).toMatchObject({ label: 'one' });
    expect(await boundedCache.get(k3)).toMatchObject({ label: 'three' });

    // TTL expiration still purges expired entries cleanly
    vi.advanceTimersByTime(61 * 1000);
    expect(await boundedCache.get(k1)).toBeNull();
    expect(await boundedCache.get(k3)).toBeNull();

    // End-to-end location forwarding in SerpApiDiscoveryService
    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse({
        search_metadata: { id: 's_loc', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Sony XM5 Localized',
            price: '₹24,990',
            source: 'Amazon.in',
            link: 'https://www.amazon.in/dp/B09XS7JWHH',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const svcLoc = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: new SerpApiPreviewCache({ ttlSeconds: 120 }),
      globalBudget: new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 }),
    });

    const resMumbai = await svcLoc.previewDiscovery({
      query: 'Sony XM5',
      categoryId: 'cat-electronics',
      location: 'Mumbai, Maharashtra, India',
    });
    expect(resMumbai.filtersApplied.location).toBe('Mumbai, Maharashtra, India');
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('location')).toBe(
      'Mumbai, Maharashtra, India'
    );

    // Different location must miss cache and call SerpAPI again
    const resDelhi = await svcLoc.previewDiscovery({
      query: 'Sony XM5',
      categoryId: 'cat-electronics',
      location: 'New Delhi, India',
    });
    expect(resDelhi.cache.hit).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
