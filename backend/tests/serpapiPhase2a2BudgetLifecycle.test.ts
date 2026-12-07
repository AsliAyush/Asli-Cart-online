import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { env } from '../src/config/env.js';
import {
  SerpApiClient,
} from '../src/infra/integrations/serpapi/serpapiClient.js';
import prisma from '../src/infra/database/prisma.js';
import { SerpApiUrlResolver } from '../src/infra/integrations/serpapi/serpapiUrlResolver.js';
import {
  SerpApiGlobalBudgetManager,
  SERPAPI_RESERVATION_SAFETY_BUFFER_SECONDS,
} from '../src/infra/cache/serpapiBudget.js';
import { SerpApiPreviewCache } from '../src/infra/cache/serpapiPreviewCache.js';
import { DistributedLockManager } from '../src/infra/lock/distributedLock.js';
import { SerpApiDiscoveryService } from '../src/services/serpapiDiscovery.service.js';
import { productDiscoveryController } from '../src/modules/product_manager/productDiscovery/productDiscovery.controller.js';
import { AppError } from '../src/utils/appError.js';
import { createSerpApiPreviewRateLimiter } from '../src/middlewares/serpapiRateLimiter.js';

const TEST_SECRET_KEY = 'phase2a2-secret-test-key';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function buildMocks() {
  const categoryRepo = {
    findById: vi.fn().mockResolvedValue({
      id: 'cat-electronics',
      name: 'Electronics',
      slug: 'electronics',
      isActive: true,
    }),
    findBySlug: vi.fn(),
  };

  const merchantRepo = {
    findAll: vi.fn().mockResolvedValue([
      { id: 'merch-amazon', name: 'Amazon.in', slug: 'amazon', isActive: true },
    ]),
  };

  const offerRepo = {
    findDuplicateByCanonicalIdentity: vi.fn().mockResolvedValue(null),
  };

  const productRepo = {
    findMany: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    findBySlug: vi.fn().mockResolvedValue(null),
    findCandidatesForDiscoveryMatching: vi.fn().mockResolvedValue([]),
  };

  const discoveredProductRepo = {
    findByExternalId: vi.fn().mockResolvedValue(null),
  };

  return {
    categoryRepo,
    merchantRepo,
    offerRepo,
    productRepo,
    discoveredProductRepo,
  };
}

function createServiceHarness(opts?: {
  budget?: SerpApiGlobalBudgetManager;
  cache?: SerpApiPreviewCache;
  locks?: DistributedLockManager;
  timeoutMs?: number;
  previewLockRenewIntervalMs?: number;
  mocks?: ReturnType<typeof buildMocks>;
}) {
  const mocks = opts?.mocks ?? buildMocks();
  const locks = opts?.locks ?? new DistributedLockManager();
  const budget = opts?.budget ?? new SerpApiGlobalBudgetManager({ dailyLimit: 50, monthlyLimit: 500 });
  const cache = opts?.cache ?? new SerpApiPreviewCache({ ttlSeconds: 120 });
  const client = new SerpApiClient({
    enabled: true,
    apiKey: TEST_SECRET_KEY,
    timeoutMs: opts?.timeoutMs ?? 10000,
  });

  const service = new SerpApiDiscoveryService({
    client,
    urlResolver: new SerpApiUrlResolver(client),
    categoryRepo: mocks.categoryRepo as any,
    merchantRepo: mocks.merchantRepo as any,
    offerRepo: mocks.offerRepo as any,
    productRepo: mocks.productRepo as any,
    discoveredProductRepo: mocks.discoveredProductRepo as any,
    previewCache: cache,
    lockManager: locks,
    globalBudget: budget,
    previewLockWaitMs: 0,
    previewLockRenewIntervalMs: opts?.previewLockRenewIntervalMs,
  });

  return { service, client, locks, budget, cache, mocks };
}

describe('Phase 2A.2 — Budget Reservation TTL & Settlement Lifecycle Verification', () => {
  const originalRedisUrl = process.env.REDIS_URL;
  const originalResTtl = process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS;
  const originalTimeout = process.env.SERPAPI_TIMEOUT_MS;

  beforeEach(() => {
    process.env.REDIS_URL = '';
    delete process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS;
    delete process.env.SERPAPI_TIMEOUT_MS;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (originalRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalRedisUrl;
    }
    if (originalResTtl === undefined) {
      delete process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS;
    } else {
      process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS = originalResTtl;
    }
    if (originalTimeout === undefined) {
      delete process.env.SERPAPI_TIMEOUT_MS;
    } else {
      process.env.SERPAPI_TIMEOUT_MS = originalTimeout;
    }
  });

  it('1. computes safe reservation TTL exceeding max theoretical sequential duration (30 * 60s = 1800s + buffer)', async () => {
    expect(env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS).toBe(2100);
    expect(SERPAPI_RESERVATION_SAFETY_BUFFER_SECONDS).toBe(300);

    const budget = new SerpApiGlobalBudgetManager({ dailyLimit: 100, monthlyLimit: 1000 });

    // Even if env tries to set a low reservation TTL (120s), reserveBudget enforces worst-case floor
    process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS = '120';
    const maxRunReservation = await budget.reserveBudget(30, { timeoutMs: 60000 });
    expect(maxRunReservation.reservationTtlSeconds).toBe(2100);
    await budget.settleBudget(maxRunReservation, 0);

    // Configured higher TTL stays respected while smaller run calculates safely
    process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS = '3600';
    const customReservation = await budget.reserveBudget(11, { timeoutMs: 10000 });
    expect(customReservation.reservationTtlSeconds).toBe(3600);
    await budget.settleBudget(customReservation, 0);
  });

  it('2a. settles accurately on successful preview and zeroes out cache hit budget usage', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({
        search_metadata: { id: 's_ok', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Sony WH-1000XM5 Wireless Headphones',
            source: 'Amazon.in',
            price: '₹24,990',
            link: 'https://www.amazon.in/dp/B09XS7JWHH',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const { service, budget } = createServiceHarness();
    const productCreateSpy = vi.spyOn(prisma.product, 'create');
    const offerCreateSpy = vi.spyOn(prisma.offer, 'create');
    const settleSpy = vi.spyOn(budget, 'settleBudget');

    const r1 = await service.previewDiscovery({
      query: 'Sony XM5',
      categoryId: 'cat-electronics',
      maxSearchRequests: 3,
      maxProductLookups: 5,
    });
    expect(r1.dryRun).toBe(true);
    expect(r1.databaseWritesPerformed).toBe(false);
    expect(settleSpy).toHaveBeenCalledTimes(1);
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);

    // Cache hit consumes zero global budget and calls no fetch
    const r2 = await service.previewDiscovery({
      query: 'Sony XM5',
      categoryId: 'cat-electronics',
      maxSearchRequests: 3,
      maxProductLookups: 5,
    });
    expect(r2.cache.hit).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);
    expect(productCreateSpy).not.toHaveBeenCalled();
    expect(offerCreateSpy).not.toHaveBeenCalled();
  });

  it('2b. settles accurately on SerpAPI timeout during search and follow-up lookup without automatic retries', async () => {
    // 1. Timeout on initial search (no retry -> 1 actual call)
    const timeoutFetch = vi.fn().mockImplementation(() => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      return Promise.reject(err);
    });
    vi.stubGlobal('fetch', timeoutFetch);

    const h1 = createServiceHarness();
    const settle1 = vi.spyOn(h1.budget, 'settleBudget');

    await expect(
      h1.service.previewDiscovery({
        query: 'Timeout Search',
        categoryId: 'cat-electronics',
        maxSearchRequests: 2,
        maxProductLookups: 5,
      })
    ).rejects.toMatchObject({ statusCode: 504 });

    expect(timeoutFetch).toHaveBeenCalledTimes(1);
    expect(settle1).toHaveBeenCalledTimes(1);
    expect(h1.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);

    // 2. Timeout on follow-up lookup continues cleanly with no retry and settles exact count (2 calls)
    const lookupTimeoutFetch = vi.fn().mockImplementation(async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.get('engine') === 'google_shopping') {
        return mockJsonResponse({
          search_metadata: { id: 's_lt', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony XM5 Timed Out Item',
              price: '₹24,990',
              product_id: 'gp-timeout-1',
              product_link: 'https://www.google.co.in/shopping/product/gp-timeout-1',
            },
          ],
        });
      }
      const err = new Error('Lookup timeout');
      err.name = 'TimeoutError';
      throw err;
    });
    vi.stubGlobal('fetch', lookupTimeoutFetch);

    const h2 = createServiceHarness();
    const settle2 = vi.spyOn(h2.budget, 'settleBudget');
    const res = await h2.service.previewDiscovery({
      query: 'Timeout FollowUp',
      categoryId: 'cat-electronics',
      maxSearchRequests: 1,
      maxProductLookups: 5,
    });
    expect(res.dryRun).toBe(true);
    expect(lookupTimeoutFetch).toHaveBeenCalledTimes(2);
    expect(settle2).toHaveBeenCalledTimes(1);
    expect(h2.budget.getMemoryUsageSnapshot().dailyUsed).toBe(2);
  });

  it('2c. settles accurately on HTTP 429 during search and follow-up lookup (short-circuiting remaining lookups)', async () => {
    // 1. 429 on initial search -> settles 1, refunds remaining 5
    const search429Fetch = vi.fn().mockResolvedValue(mockJsonResponse({ error: 'Rate limit' }, 429));
    vi.stubGlobal('fetch', search429Fetch);

    const h1 = createServiceHarness();
    await expect(
      h1.service.previewDiscovery({
        query: 'Rate Limited Search',
        categoryId: 'cat-electronics',
        maxSearchRequests: 1,
        maxProductLookups: 5,
      })
    ).rejects.toMatchObject({ statusCode: 429 });
    expect(search429Fetch).toHaveBeenCalledTimes(1);
    expect(h1.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);

    // 2. 429 during 1st lookup stops 2nd lookup and refunds unused 4 calls (1 search + 1 lookup = 2)
    const lookup429Fetch = vi.fn().mockImplementation(async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.get('engine') === 'google_shopping') {
        return mockJsonResponse({
          search_metadata: { id: 's_429', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony XM5 1',
              price: '₹24,990',
              product_id: 'gp-429-1',
              product_link: 'https://www.google.co.in/shopping/product/gp-429-1',
            },
            {
              position: 2,
              title: 'Sony XM5 2',
              price: '₹25,990',
              product_id: 'gp-429-2',
              product_link: 'https://www.google.co.in/shopping/product/gp-429-2',
            },
          ],
        });
      }
      return mockJsonResponse({ error: 'Upstream 429' }, 429);
    });
    vi.stubGlobal('fetch', lookup429Fetch);

    const h2 = createServiceHarness();
    const partialRes = await h2.service.previewDiscovery({
      query: 'Rate Limited FollowUp',
      categoryId: 'cat-electronics',
      maxSearchRequests: 1,
      maxProductLookups: 5,
    });
    expect(partialRes.budget.rateLimited).toBe(true);
    expect(partialRes.budget.lookupRequestsSkippedRateLimit).toBe(1);
    expect(lookup429Fetch).toHaveBeenCalledTimes(2);
    expect(h2.budget.getMemoryUsageSnapshot().dailyUsed).toBe(2);
    // Partial rate-limited response is not cached
    expect(h2.cache.getMemorySize()).toBe(0);
  });

  it('2d. settles accurately on other upstream HTTP errors (500/401/network failure)', async () => {
    const fetch401 = vi.fn().mockResolvedValue(mockJsonResponse({ error: 'Invalid API key' }, 401));
    vi.stubGlobal('fetch', fetch401);

    const h1 = createServiceHarness();
    await expect(
      h1.service.previewDiscovery({
        query: 'Auth Failure Search',
        categoryId: 'cat-electronics',
        maxSearchRequests: 2,
        maxProductLookups: 4,
      })
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(h1.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);

    const networkErr = vi.fn().mockRejectedValue(new TypeError('fetch failed: ECONNRESET'));
    vi.stubGlobal('fetch', networkErr);

    const h2 = createServiceHarness();
    await expect(
      h2.service.previewDiscovery({
        query: 'Network Failure Search',
        categoryId: 'cat-electronics',
        maxSearchRequests: 2,
        maxProductLookups: 4,
      })
    ).rejects.toMatchObject({ statusCode: 502 });
    expect(h2.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);
  });

  it('2e & 2f. settles accurately on lock renewal rejection AND lock ownership loss', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-07T12:00:00Z'));

    for (const mode of ['reject', 'false'] as const) {
      const locks = new DistributedLockManager();
      if (mode === 'reject') {
        vi.spyOn(locks, 'renewLock').mockRejectedValueOnce(new Error('Redis renew timeout'));
      } else {
        vi.spyOn(locks, 'renewLock').mockResolvedValueOnce(false);
      }

      const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        const u = new URL(url);
        if (u.searchParams.get('engine') === 'google_shopping') {
          return mockJsonResponse({
            search_metadata: { id: `s_${mode}`, status: 'Success' },
            shopping_results: [
              {
                position: 1,
                title: 'Sony XM5 Slow',
                price: '₹24,990',
                product_id: `gp-${mode}-1`,
                product_link: `https://www.google.co.in/shopping/product/gp-${mode}-1`,
              },
            ],
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
            { once: true }
          );
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const h = createServiceHarness({ locks, previewLockRenewIntervalMs: 30 });
      const settleSpy = vi.spyOn(h.budget, 'settleBudget');

      const promise = h.service.previewDiscovery({
        query: `Lock ${mode} Test`,
        categoryId: 'cat-electronics',
        maxProductLookups: 5,
      });
      const assertion = expect(promise).rejects.toMatchObject({ statusCode: 409 });

      await vi.advanceTimersByTimeAsync(60);
      await assertion;

      expect(settleSpy).toHaveBeenCalledTimes(1);
      expect(h.budget.getMemoryUsageSnapshot().dailyUsed).toBe(2);
      expect(h.cache.getMemorySize()).toBe(0);
    }
  });

  it('2g. settles accurately on pre-aborted or in-flight request cancellation and Express disconnect', async () => {
    // 1. Pre-aborted signal consumes 0 budget
    const hPre = createServiceHarness();
    const preCtrl = new AbortController();
    preCtrl.abort();
    await expect(
      hPre.service.previewDiscovery(
        { query: 'Pre Aborted', categoryId: 'cat-electronics' },
        { signal: preCtrl.signal }
      )
    ).rejects.toMatchObject({ statusCode: 499 });
    expect(hPre.budget.getMemoryUsageSnapshot().dailyUsed).toBe(0);

    // 2. In-flight cancellation aborts fetch, halts next lookup, and settles exact count (2 calls)
    const cancelCtrl = new AbortController();
    let callNum = 0;
    const cancelFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      callNum += 1;
      const u = new URL(url);
      if (u.searchParams.get('engine') === 'google_shopping') {
        return mockJsonResponse({
          search_metadata: { id: 's_cancel', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony XM5 Cancel 1',
              price: '₹24,990',
              product_id: 'gp-cancel-1',
              product_link: 'https://www.google.co.in/shopping/product/gp-cancel-1',
            },
            {
              position: 2,
              title: 'Sony XM5 Cancel 2',
              price: '₹25,990',
              product_id: 'gp-cancel-2',
              product_link: 'https://www.google.co.in/shopping/product/gp-cancel-2',
            },
          ],
        });
      }

      // Abort the HTTP request while the 1st lookup is in flight
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
          { once: true }
        );
        setTimeout(() => cancelCtrl.abort(new AppError('Client disconnected', 499)), 5);
      });
    });
    vi.stubGlobal('fetch', cancelFetch);

    const hMid = createServiceHarness();
    const settleSpy = vi.spyOn(hMid.budget, 'settleBudget');
    await expect(
      hMid.service.previewDiscovery(
        { query: 'InFlight Cancel', categoryId: 'cat-electronics', maxProductLookups: 5 },
        { signal: cancelCtrl.signal }
      )
    ).rejects.toMatchObject({ statusCode: 499 });

    expect(callNum).toBe(2);
    expect(settleSpy).toHaveBeenCalledTimes(1);
    expect(hMid.budget.getMemoryUsageSnapshot().dailyUsed).toBe(2);

    // 3. Controller closes listener cleanly on normal Supertest response
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        mockJsonResponse({
          search_metadata: { id: 's_ctrl', status: 'Success' },
          shopping_results: [],
        })
      )
    );
    const spyPreview = vi
      .spyOn(
        (await import('../src/services/serpapiDiscovery.service.js')).serpApiDiscoveryService,
        'previewDiscovery'
      )
      .mockResolvedValueOnce({
        dryRun: true,
        databaseWritesPerformed: false,
      } as any);

    const app = express();
    app.use(express.json());
    app.post('/preview', (req, res, next) =>
      productDiscoveryController.previewSerpApiDiscovery(req, res, next)
    );

    const res = await request(app).post('/preview').send({ query: 'test', categoryId: 'c1' });
    expect(res.status).toBe(200);
    expect(spyPreview).toHaveBeenCalledTimes(1);
    const passedOptions = spyPreview.mock.calls[0]?.[1];
    expect(passedOptions?.signal?.aborted).toBe(false);
  });

  it('2h. settles accurately on unexpected exceptions (DB duplicate check / cache write failure)', async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse({
        search_metadata: { id: 's_err', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Sony WH-1000XM5 Wireless Headphones',
            source: 'Amazon.in',
            price: '₹24,990',
            link: 'https://www.amazon.in/dp/B09XS7JWHH',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    // Unexpected DB error during duplicate lookup inside executePreviewPipeline
    const mocks = buildMocks();
    mocks.offerRepo.findDuplicateByCanonicalIdentity.mockRejectedValueOnce(
      new Error('Unexpected Prisma read timeout')
    );

    const h1 = createServiceHarness({ mocks });
    const settle1 = vi.spyOn(h1.budget, 'settleBudget');
    await expect(
      h1.service.previewDiscovery({
        query: 'Unexpected DB Error',
        categoryId: 'cat-electronics',
        maxSearchRequests: 2,
        maxProductLookups: 4,
      })
    ).rejects.toThrow('Unexpected Prisma read timeout');
    expect(settle1).toHaveBeenCalledTimes(1);
    expect(h1.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);

    // Unexpected cache.set error -> still settles
    const badCache = new SerpApiPreviewCache({ ttlSeconds: 120 });
    vi.spyOn(badCache, 'set').mockRejectedValueOnce(new Error('Unexpected cache serialization error'));
    const h2 = createServiceHarness({ cache: badCache });
    const settle2 = vi.spyOn(h2.budget, 'settleBudget');
    await expect(
      h2.service.previewDiscovery({
        query: 'Unexpected Cache Error',
        categoryId: 'cat-electronics',
        maxSearchRequests: 2,
        maxProductLookups: 4,
      })
    ).rejects.toThrow('Unexpected cache serialization error');
    expect(settle2).toHaveBeenCalledTimes(1);
    expect(h2.budget.getMemoryUsageSnapshot().dailyUsed).toBe(1);
  });

  it('3. preserves rate-limiter regression and never invokes SerpAPI when rate-limited', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).user = { id: 'pm-user-2a2', roleName: 'PRODUCT_MANAGER' };
      next();
    });

    const limiter = createSerpApiPreviewRateLimiter({ max: 1, windowMs: 60000 });
    const downstream = vi.fn((_req, res) => res.status(200).json({ ok: true }));
    app.post('/limited', limiter, downstream);

    const okRes = await request(app).post('/limited').send({});
    expect(okRes.status).toBe(200);

    const blockedRes = await request(app).post('/limited').send({});
    expect(blockedRes.status).toBe(429);
    expect(downstream).toHaveBeenCalledTimes(1);
  });
});
