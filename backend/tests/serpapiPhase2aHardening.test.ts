import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { serpApiGlobalBudget } from '../src/infra/cache/serpapiBudget.js';
import {
  SERPAPI_PREVIEW_CACHE_VERSION,
  SerpApiPreviewCache,
  buildSerpApiPreviewCacheKey,
  buildSerpApiPreviewFingerprint,
  serpApiPreviewCache,
} from '../src/infra/cache/serpapiPreviewCache.js';
import { SerpApiClient } from '../src/infra/integrations/serpapi/serpapiClient.js';
import { SerpApiUrlResolver } from '../src/infra/integrations/serpapi/serpapiUrlResolver.js';
import { DistributedLockManager } from '../src/infra/lock/distributedLock.js';
import * as redisModule from '../src/infra/redis/redis.js';
import {
  createSerpApiPreviewRateLimiter,
  resetSerpApiPreviewRateLimiterMemory,
  resolveSerpApiRateLimitIdentity,
} from '../src/middlewares/serpapiRateLimiter.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';
import { SerpApiDiscoveryService } from '../src/services/serpapiDiscovery.service.js';
import { JwtUtil } from '../src/utils/jwt.js';
import { PasswordUtil } from '../src/utils/password.js';
import { ROLES } from '../src/constants/roles.js';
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

describe('Phase 2A — Backend SerpAPI Hardening & Preview Polish', () => {
  let app: any;
  let store: any;
  let pmToken: string;
  let pmToken2: string;
  let adminToken: string;

  const originalSerpApiEnabled = env.SERPAPI_ENABLED;
  const originalSerpApiKey = env.SERPAPI_API_KEY;
  const savedProcessEnv = { ...process.env };
  const TEST_SECRET_KEY = 'serpapi-phase2a-secret-key-0001';

  beforeEach(async () => {
    process.env.REDIS_URL = '';
    resetSerpApiPreviewRateLimiterMemory();
    serpApiPreviewCache.clearMemory();
    serpApiGlobalBudget.clearMemory();

    const testEnv = await setupTestEnvironment();
    store = testEnv.store;
    pmToken = testEnv.productManagerToken;
    adminToken = testEnv.superAdminToken;

    const pm2PasswordHash = await PasswordUtil.hash('Pm2Pass@2026!');
    const pm2User = {
      id: 'pm-2',
      fullName: 'Product Manager Two',
      email: 'pm2@aslicart.com',
      passwordHash: pm2PasswordHash,
      roleId: 'role-product-manager',
      isActive: true,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    store.users.push(pm2User);
    pmToken2 = JwtUtil.signAccessToken({
      userId: pm2User.id,
      email: pm2User.email,
      roleId: pm2User.roleId,
      roleName: ROLES.PRODUCT_MANAGER,
    });

    app = createApp();
    process.env.SERPAPI_ENABLED = 'true';
    process.env.SERPAPI_API_KEY = TEST_SECRET_KEY;
    (env as any).SERPAPI_ENABLED = true;
    (env as any).SERPAPI_API_KEY = TEST_SECRET_KEY;
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...savedProcessEnv };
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

  function spyOnAllWriteOperations() {
    const mockPrisma = (globalThis as any).currentMockPrisma;
    return [
      vi.spyOn(mockPrisma.product, 'create'),
      vi.spyOn(mockPrisma.product, 'update'),
      vi.spyOn(mockPrisma.offer, 'create'),
      vi.spyOn(mockPrisma.offer, 'update'),
      vi.spyOn(mockPrisma.discoveredProduct, 'create'),
      vi.spyOn(mockPrisma.discoveredProduct, 'update'),
      vi.spyOn(mockPrisma.affiliateLink, 'create'),
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl'),
    ];
  }

  function createDirectShoppingResponse(overrides?: Partial<any>) {
    return {
      search_metadata: { id: 'search_p2a_1', status: 'Success' },
      search_parameters: { engine: 'google_shopping', q: 'Sony XM5', gl: 'in', hl: 'en' },
      shopping_results: [
        {
          position: 1,
          title: 'Sony WH-1000XM5 Headphones',
          price: '₹24,990',
          extracted_price: 24990,
          source: 'Amazon.in',
          link: 'https://www.amazon.in/dp/B09XS7JWHH',
          thumbnail: 'https://m.media-amazon.com/images/I/61vJtKbAssL._SL1500_.jpg',
          rating: 4.7,
        },
      ],
      ...overrides,
    };
  }

  it('1 & 2. enforces dedicated per-user SerpAPI rate limit with headers, 429 JSON, IP fallback separation, and fail-closed production Redis check', async () => {
    process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX = '2';
    process.env.SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS = '60000';

    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse(createDirectShoppingResponse())
    );
    vi.stubGlobal('fetch', fetchMock);

    // Clear cache between distinct queries to ensure rate limiter runs on route hits
    const res1 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony XM5 A', categoryId: 'cat-electronics' });
    expect(res1.status).toBe(200);
    expect(res1.headers['ratelimit-limit']).toBe('2');
    expect(res1.headers['ratelimit-remaining']).toBe('1');
    expect(Number(res1.headers['ratelimit-reset'])).toBeGreaterThanOrEqual(1);

    const res2 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony XM5 B', categoryId: 'cat-electronics' });
    expect(res2.status).toBe(200);
    expect(res2.headers['ratelimit-remaining']).toBe('0');

    // 3rd call from pm-1 hits HTTP 429 and does NOT call SerpAPI fetch
    const callsBeforeBlocked = fetchMock.mock.calls.length;
    const res3 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony XM5 C', categoryId: 'cat-electronics' });
    expect(res3.status).toBe(429);
    expect(res3.headers['retry-after']).toBeDefined();
    expect(res3.body).toEqual({
      success: false,
      message: 'Too many SerpAPI preview requests. Please try again later.',
    });
    expect(fetchMock.mock.calls.length).toBe(callsBeforeBlocked);

    // Different authenticated user pm-2 has an independent bucket
    const resPm2 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken2}`)
      .send({ query: 'Sony XM5 D', categoryId: 'cat-electronics' });
    expect(resPm2.status).toBe(200);
    expect(resPm2.headers['ratelimit-remaining']).toBe('1');

    // Unauthenticated/missing user falls back cleanly to distinct IP keys
    expect(resolveSerpApiRateLimitIdentity({ ip: '10.0.0.1' } as any)).toMatch(/^ip:[a-f0-9]{24}$/);
    expect(resolveSerpApiRateLimitIdentity({ ip: '10.0.0.1' } as any)).not.toBe(
      resolveSerpApiRateLimitIdentity({ ip: '10.0.0.2' } as any)
    );

    // Direct IP-fallback limiter middleware enforcement check
    const ipLimiter = createSerpApiPreviewRateLimiter({ max: 1, windowMs: 60000 });
    const makeRes = () => {
      const headers: Record<string, string> = {};
      return {
        statusCode: 200,
        body: null as any,
        headers,
        setHeader: (k: string, v: string) => {
          headers[k.toLowerCase()] = v;
        },
        status: function (code: number) {
          this.statusCode = code;
          return this;
        },
        json: function (payload: any) {
          this.body = payload;
          return this;
        },
      };
    };

    const nextIp1 = vi.fn();
    await ipLimiter({ ip: '198.51.100.10' } as any, makeRes() as any, nextIp1);
    expect(nextIp1).toHaveBeenCalledWith();

    const blockedIpRes = makeRes();
    const nextIp2 = vi.fn();
    await ipLimiter({ ip: '198.51.100.10' } as any, blockedIpRes as any, nextIp2);
    expect(blockedIpRes.statusCode).toBe(429);
    expect(nextIp2).not.toHaveBeenCalled();

    const differentIpRes = makeRes();
    const nextOtherIp = vi.fn();
    await ipLimiter({ ip: '198.51.100.11' } as any, differentIpRes as any, nextOtherIp);
    expect(nextOtherIp).toHaveBeenCalledWith();

    // Production without Redis and without single-instance override must fail closed (503)
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_MEMORY_LOCK_FALLBACK;
    delete process.env.SINGLE_INSTANCE_DEPLOYMENT;
    vi.spyOn(redisModule, 'getRedisClient').mockReturnValue(null);
    const prodNext = vi.fn();
    await ipLimiter({ user: { id: 'pm-prod' }, ip: '127.0.0.1' } as any, makeRes() as any, prodNext);
    expect(prodNext).toHaveBeenCalledTimes(1);
    expect(prodNext.mock.calls[0][0]).toMatchObject({ statusCode: 503 });
  });

  it('3. normalizes cache keys and separates distinct filters and cache scopes cleanly', () => {
    const base = {
      query: '  Sony   WH-1000XM5 ',
      categoryId: 'cat-electronics',
      gl: 'IN',
      hl: 'EN',
      currency: 'inr',
      minPrice: 10000,
      maxPrice: 30000,
      minRating: 4.2,
      allowedMerchants: ['Flipkart', 'amazon', 'flipkart'],
      pageToken: null,
      start: 0,
      num: 10,
      maxProducts: 10,
      maxSearchRequests: 1,
      maxProductLookups: 5,
      scope: 'PRODUCT_MANAGER',
    };

    const fp1 = buildSerpApiPreviewFingerprint(base);
    const fpEquivalent = buildSerpApiPreviewFingerprint({
      ...base,
      query: 'sony wh-1000xm5',
      gl: 'in',
      hl: 'en',
      currency: 'INR',
      allowedMerchants: ['amazon', 'flipkart'],
    });
    expect(fp1).toBe(fpEquivalent);
    expect(buildSerpApiPreviewCacheKey(fp1)).toBe(`cache:serpapi:preview:${SERPAPI_PREVIEW_CACHE_VERSION}:${fp1}`);

    const variations = [
      { ...base, query: 'sony wh-1000xm4' },
      { ...base, categoryId: 'cat-mobiles' },
      { ...base, minPrice: 15000 },
      { ...base, maxPrice: 35000 },
      { ...base, minRating: 4.5 },
      { ...base, allowedMerchants: ['amazon'] },
      { ...base, gl: 'us' },
      { ...base, hl: 'hi' },
      { ...base, currency: null },
      { ...base, pageToken: 'next-p2' },
      { ...base, start: 20 },
      { ...base, maxProducts: 20 },
      { ...base, maxSearchRequests: 2 },
      { ...base, maxProductLookups: 10 },
      { ...base, scope: 'SUPER_ADMIN' },
    ];

    for (const variant of variations) {
      expect(buildSerpApiPreviewFingerprint(variant)).not.toBe(fp1);
    }
  });

  it('4. handles preview cache hits, misses, TTL expiration, non-cacheable 429 runs, scope isolation, and Redis error fallback safely', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));

    const cache = new SerpApiPreviewCache({ ttlSeconds: 60 });
    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse(createDirectShoppingResponse())
    );
    vi.stubGlobal('fetch', fetchMock);

    const svc = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: cache,
    });

    const req = { query: 'Sony WH-1000XM5', categoryId: 'cat-electronics' };

    // Miss -> fetches once
    const r1 = await svc.previewDiscovery(req, { cacheScope: 'PRODUCT_MANAGER' });
    expect(r1.cache).toMatchObject({
      hit: false,
      keyVersion: 'v1',
      ttlSeconds: 60,
      ageSeconds: 0,
    });
    expect(r1.cache.cachedAt).toBe('2026-12-07T10:00:00.000Z');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Hit for same scope -> zero additional fetch calls and reflects elapsed age
    vi.advanceTimersByTime(15 * 1000);
    const r2 = await svc.previewDiscovery(req, { cacheScope: 'PRODUCT_MANAGER' });
    expect(r2.cache).toMatchObject({
      hit: true,
      keyVersion: 'v1',
      ttlSeconds: 60,
      cachedAt: '2026-12-07T10:00:00.000Z',
      ageSeconds: 15,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Different authorization scope does not reuse cache
    const rAdminScope = await svc.previewDiscovery(req, { cacheScope: 'SUPER_ADMIN' });
    expect(rAdminScope.cache.hit).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Expire TTL -> triggers fresh SerpAPI call
    vi.advanceTimersByTime(61 * 1000);
    const rExpired = await svc.previewDiscovery(req, { cacheScope: 'PRODUCT_MANAGER' });
    expect(rExpired.cache.hit).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Simulated Redis get/set errors fail open safely to fresh preview without throwing
    const failingRedis = {
      status: 'ready',
      get: vi.fn().mockRejectedValue(new Error('Redis GET ECONNRESET')),
      set: vi.fn().mockRejectedValue(new Error('Redis SET ECONNRESET')),
    } as any;
    vi.spyOn(redisModule, 'getRedisClient').mockReturnValue(failingRedis);

    const rRedisFail = await svc.previewDiscovery(
      { query: 'Sony Fallback Query', categoryId: 'cat-electronics' },
      { cacheScope: 'PRODUCT_MANAGER' }
    );
    expect(rRedisFail.dryRun).toBe(true);
    expect(rRedisFail.products).toHaveLength(1);
    expect(failingRedis.get).toHaveBeenCalled();
    expect(failingRedis.set).toHaveBeenCalled();

    // Never caches rateLimited / incomplete 429 responses
    vi.restoreAllMocks();
    const rateLimitedPayload: any = {
      ...createDirectShoppingResponse(),
      budget: {
        ...r1.budget,
        rateLimited: true,
        lookupRequestsSkippedRateLimit: 1,
      },
    };
    expect(cache.isCacheableResponse(rateLimitedPayload)).toBe(false);
    expect(await cache.set('cache:serpapi:preview:v1:ratelimited', rateLimitedPayload)).toBe(false);
  });

  it('5 & 6. deduplicates/controls concurrent identical previews and releases ownership locks cleanly even on failure', async () => {
    const cache = new SerpApiPreviewCache({ ttlSeconds: 120 });
    const locks = new DistributedLockManager();
    const releaseSpy = vi.spyOn(locks, 'releaseLock');

    let markFetchStarted!: () => void;
    let fetchStarted = new Promise<void>((r) => {
      markFetchStarted = r;
    });
    let resolveFetch!: (value: Response) => void;
    const delayedFetch = vi.fn().mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
          markFetchStarted();
        })
    );
    vi.stubGlobal('fetch', delayedFetch);

    // A: brief wait allows second concurrent caller to receive cached result from first caller
    const svcWait = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: cache,
      lockManager: locks,
      previewLockWaitMs: 2000,
      previewLockPollMs: 20,
    });

    const p1 = svcWait.previewDiscovery({ query: 'Concurrent Watch', categoryId: 'cat-electronics' });
    await fetchStarted;
    const p2 = svcWait.previewDiscovery({ query: 'concurrent   watch', categoryId: 'cat-electronics' });

    resolveFetch(mockJsonResponse(createDirectShoppingResponse()));
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(delayedFetch).toHaveBeenCalledTimes(1);
    expect(res1.cache.hit).toBe(false);
    expect(res2.cache.hit).toBe(true);
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // B: immediate lock contention (lockWaitMs: 0) returns 409 Conflict instead of burning credits
    cache.clearMemory();
    fetchStarted = new Promise<void>((r) => {
      markFetchStarted = r;
    });
    const svcFailFast = new SerpApiDiscoveryService({
      client: new SerpApiClient({ enabled: true, apiKey: TEST_SECRET_KEY }),
      previewCache: cache,
      lockManager: locks,
      previewLockWaitMs: 0,
    });

    const activePromise = svcFailFast.previewDiscovery({
      query: 'Busy Phone',
      categoryId: 'cat-electronics',
    });
    await fetchStarted;

    await expect(
      svcFailFast.previewDiscovery({ query: 'Busy Phone', categoryId: 'cat-electronics' })
    ).rejects.toMatchObject({ statusCode: 409 });

    resolveFetch(mockJsonResponse(createDirectShoppingResponse()));
    await activePromise;

    // C: wrong token cannot release another caller's lock, and lock releases on error
    const acquired = await locks.acquireLock('serpapi:preview:test-own', 30);
    expect(acquired.acquired).toBe(true);
    expect(await locks.releaseLock('serpapi:preview:test-own', 'wrong-token')).toBe(false);
    expect(await locks.isLocked('serpapi:preview:test-own')).toBe(true);
    expect(await locks.releaseLock('serpapi:preview:test-own', acquired.token!)).toBe(true);
    expect(await locks.isLocked('serpapi:preview:test-own')).toBe(false);

    // Error during upstream fetch still releases lock so subsequent call succeeds cleanly
    const errorThenSuccessFetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('Transient upstream failure'))
      .mockResolvedValueOnce(mockJsonResponse(createDirectShoppingResponse()));
    vi.stubGlobal('fetch', errorThenSuccessFetch);

    await expect(
      svcFailFast.previewDiscovery({ query: 'Recoverable Query', categoryId: 'cat-electronics' })
    ).rejects.toMatchObject({ statusCode: 502 });

    const recoveryRes = await svcFailFast.previewDiscovery({
      query: 'Recoverable Query',
      categoryId: 'cat-electronics',
    });
    expect(recoveryRes.products).toHaveLength(1);
  });

  it('7. exposes nextPageToken ONLY when a valid next page exists and search stopped at budget exhaustion', async () => {
    // Next page token present -> returned on budget exhaustion
    const withNextFetch = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        ...createDirectShoppingResponse(),
        serpapi_pagination: { next_page_token: 'serp-cursor-page-2' },
      })
    );
    vi.stubGlobal('fetch', withNextFetch);

    const resWithNext = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Paginated Item', categoryId: 'cat-electronics', maxSearchRequests: 1 });

    expect(resWithNext.status).toBe(200);
    expect(resWithNext.body.data.budget.paginationStoppedReason).toBe('search_budget_exhausted');
    expect(resWithNext.body.data.budget.nextPageToken).toBe('serp-cursor-page-2');

    // No next page token -> null (never fabricated)
    const noNextFetch = vi.fn().mockResolvedValueOnce(
      mockJsonResponse(createDirectShoppingResponse({ serpapi_pagination: {} }))
    );
    vi.stubGlobal('fetch', noNextFetch);

    const resNoNext = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Final Page Item', categoryId: 'cat-electronics', maxSearchRequests: 1 });

    expect(resNoNext.status).toBe(200);
    expect(resNoNext.body.data.budget.paginationStoppedReason).toBe('no_next_page');
    expect(resNoNext.body.data.budget.nextPageToken).toBeNull();
  });

  it('9, 10, 11 & 12. preserves null originalPrice, flags invalid/missing HTTPS images without placeholders, excludes unsupported currencies with zero DB writes', async () => {
    const writeSpies = spyOnAllWriteOperations();

    // Validator rejects explicit non-INR currency filter
    const invalidCurrencyFilterRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ query: 'Laptop', categoryId: 'cat-electronics', currency: 'USD' });
    expect(invalidCurrencyFilterRes.status).toBe(400);

    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 'search_safety_1', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Headphones Missing OldPrice And HTTP Image',
            price: '₹19,990',
            extracted_price: 19990,
            // No old_price / extracted_old_price -> must preserve null
            source: 'Amazon.in',
            link: 'https://www.amazon.in/dp/B0NOIMG001',
            thumbnail: 'http://insecure.example.com/item.jpg', // Invalid HTTP scheme -> rejected to null & flagged
          },
          {
            position: 2,
            title: 'Placeholder Image Keyboard',
            price: '₹4,500',
            extracted_price: 4500,
            source: 'Flipkart',
            link: 'https://www.flipkart.com/keyboard/p/itmkey01?pid=KEYP1',
            thumbnail: 'https://via.placeholder.com/300', // Blocked placeholder host -> rejected to null & flagged
          },
          {
            position: 3,
            title: 'Unsupported USD Monitor',
            price: '$299.00',
            extracted_price: 299,
            source: 'Amazon.in',
            link: 'https://www.amazon.in/dp/B0USDFILT1',
            thumbnail: 'https://m.media-amazon.com/images/I/monitor.jpg',
          },
          {
            position: 4,
            title: 'Unsupported EUR Speaker',
            price: '€149.00',
            extracted_price: 149,
            source: 'Flipkart',
            link: 'https://www.flipkart.com/speaker/p/itmspk01?pid=SPKP1',
            thumbnail: 'https://rukminim2.flixcart.com/image/speaker.jpg',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    // Note: No currency filter passed -> USD and EUR must still be rejected under INR-only policy!
    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        query: 'Electronics Safety Check',
        categoryId: 'cat-electronics',
      });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.dryRun).toBe(true);
    expect(data.databaseWritesPerformed).toBe(false);

    // USD and EUR items excluded with explicit INR-only reason
    expect(data.summary.excludedBeforeResolutionCount).toBe(2);
    expect(data.excludedItems).toHaveLength(2);
    for (const ex of data.excludedItems) {
      expect(ex.reasons[0]).toContain('INR only');
    }

    // Remaining 2 INR items preserved with originalPrice: null and flagged invalid images
    expect(data.products).toHaveLength(2);
    for (const group of data.products) {
      expect(group.proposedProduct.mainImage).toBeNull();
      expect(group.proposedProduct.hasValidMainImage).toBe(false);
      expect(group.proposedProduct.imageValidationReason).toContain('HTTPS / placeholder validation');
      expect(
        group.grouping.matchReasons.some((r: string) => r.includes('Missing valid HTTPS product image'))
      ).toBe(true);
      expect(group.offers[0].originalPrice).toBeNull();
      expect(group.offers[0].currency).toBe('INR');
    }

    // Confirm zero database or Cuelinks writes
    for (const spy of writeSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('exercises ready Redis fixed-window eval rate limiter and Redis EX cache hit/set paths with mocked client', async () => {
    const evalSpy = vi
      .fn()
      .mockResolvedValueOnce([1, 60000])
      .mockResolvedValueOnce([2, 59000])
      .mockResolvedValueOnce([3, 58000]);
    const getSpy = vi.fn().mockResolvedValueOnce(null);
    const setSpy = vi.fn().mockResolvedValueOnce('OK');

    const mockReadyRedis = {
      status: 'ready',
      eval: evalSpy,
      get: getSpy,
      set: setSpy,
    } as any;
    vi.spyOn(redisModule, 'getRedisClient').mockReturnValue(mockReadyRedis);

    const limiter = createSerpApiPreviewRateLimiter({ max: 2, windowMs: 60000 });
    const makeRes = () => {
      const headers: Record<string, string> = {};
      return {
        statusCode: 200,
        body: null as any,
        headers,
        setHeader: (k: string, v: string) => {
          headers[k.toLowerCase()] = v;
        },
        status: function (code: number) {
          this.statusCode = code;
          return this;
        },
        json: function (payload: any) {
          this.body = payload;
          return this;
        },
      };
    };

    const next1 = vi.fn();
    await limiter({ user: { id: 'pm-redis' }, ip: '127.0.0.1' } as any, makeRes() as any, next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const next2 = vi.fn();
    await limiter({ user: { id: 'pm-redis' }, ip: '127.0.0.1' } as any, makeRes() as any, next2);
    expect(next2).toHaveBeenCalledTimes(1);

    const res3 = makeRes();
    const next3 = vi.fn();
    await limiter({ user: { id: 'pm-redis' }, ip: '127.0.0.1' } as any, res3 as any, next3);
    expect(res3.statusCode).toBe(429);
    expect(res3.headers['retry-after']).toBe('58');
    expect(next3).not.toHaveBeenCalled();
    expect(evalSpy).toHaveBeenCalledTimes(3);

    const cache = new SerpApiPreviewCache({ ttlSeconds: 180 });
    const payload: any = {
      dryRun: true,
      databaseWritesPerformed: false,
      budget: { rateLimited: false, lookupRequestsSkippedRateLimit: 0 },
      query: 'mocked',
    };
    expect(await cache.get('cache:serpapi:preview:v1:abc')).toBeNull();
    expect(await cache.set('cache:serpapi:preview:v1:abc', payload)).toBe(true);
    expect(setSpy).toHaveBeenCalledWith('cache:serpapi:preview:v1:abc', JSON.stringify(payload), 'EX', 180);

    getSpy.mockResolvedValueOnce(JSON.stringify(payload));
    const hit = await cache.get('cache:serpapi:preview:v1:abc');
    expect(hit).toEqual(payload);
  });
});
