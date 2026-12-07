import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { serpApiGlobalBudget } from '../src/infra/cache/serpapiBudget.js';
import { serpApiPreviewCache } from '../src/infra/cache/serpapiPreviewCache.js';
import { cuelinksClient } from '../src/infra/integrations/cuelinks/cuelinksClient.js';
import { resetSerpApiPreviewRateLimiterMemory } from '../src/middlewares/serpapiRateLimiter.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';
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

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Phase 2D.1 — Backend SerpAPI Discovery End-to-End API Workflows', () => {
  let app: any;
  let store: any;
  let pmToken: string;
  let adminToken: string;
  let customerToken: string;
  let amazonMerchant: any;
  let flipkartMerchant: any;
  let elecCategory: any;

  const originalRedisUrl = process.env.REDIS_URL;
  const originalSerpApiEnabled = process.env.SERPAPI_ENABLED;
  const originalSerpApiKey = process.env.SERPAPI_API_KEY;
  const originalRateMax = process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX;
  const originalDailyBudget = process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET;
  const originalEnvEnabled = env.SERPAPI_ENABLED;
  const originalEnvKey = env.SERPAPI_API_KEY;

  beforeEach(async () => {
    process.env.REDIS_URL = '';
    process.env.SERPAPI_ENABLED = 'true';
    process.env.SERPAPI_API_KEY = 'phase2d1-test-secret-key';
    delete process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX;
    delete process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET;
    (env as any).SERPAPI_ENABLED = true;
    (env as any).SERPAPI_API_KEY = 'phase2d1-test-secret-key';

    resetSerpApiPreviewRateLimiterMemory();
    serpApiPreviewCache.clearMemory();
    serpApiGlobalBudget.clearMemory();

    const testEnv = await setupTestEnvironment();
    store = testEnv.store;
    pmToken = testEnv.productManagerToken;
    adminToken = testEnv.superAdminToken;
    customerToken = testEnv.customerToken;

    amazonMerchant = store.merchants.find((m: any) => m.slug === 'amazon');
    flipkartMerchant = store.merchants.find((m: any) => m.slug === 'flipkart');
    elecCategory =
      store.categories.find((c: any) => c.slug === 'electronics') ?? store.categories[0];

    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();

    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;

    if (originalSerpApiEnabled === undefined) delete process.env.SERPAPI_ENABLED;
    else process.env.SERPAPI_ENABLED = originalSerpApiEnabled;

    if (originalSerpApiKey === undefined) delete process.env.SERPAPI_API_KEY;
    else process.env.SERPAPI_API_KEY = originalSerpApiKey;

    if (originalRateMax === undefined) delete process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX;
    else process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX = originalRateMax;

    if (originalDailyBudget === undefined) delete process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET;
    else process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET = originalDailyBudget;

    (env as any).SERPAPI_ENABLED = originalEnvEnabled;
    (env as any).SERPAPI_API_KEY = originalEnvKey;
  });

  function stubMultiSellerSerpApiFetch() {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      const engine = parsed.searchParams.get('engine');
      const pageToken = parsed.searchParams.get('page_token');

      if (engine === 'google_shopping' && !pageToken) {
        return mockJsonResponse({
          search_metadata: { id: 's_p1', status: 'Success' },
          serpapi_pagination: { next_page_token: 'tok_page_2' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony WH-1000XM5 Wireless Headphones Black',
              price: '₹24,990',
              old_price: '₹34,990',
              extracted_price: 24990,
              extracted_old_price: 34990,
              thumbnail: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
              product_id: 'gp-sony-xm5',
              product_link: 'https://www.google.co.in/shopping/product/gp-sony-xm5',
            },
          ],
        });
      }

      if (engine === 'google_shopping' && pageToken === 'tok_page_2') {
        return mockJsonResponse({
          search_metadata: { id: 's_p2', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Bose QuietComfort Ultra Headphones Black',
              source: 'Amazon.in',
              price: '₹29,900',
              extracted_price: 29900,
              thumbnail: 'https://m.media-amazon.com/images/I/51bqc-example.jpg',
              link: 'https://www.amazon.in/dp/B0CCZ26B5V',
            },
          ],
        });
      }

      if (engine === 'google_product' && parsed.searchParams.get('product_id') === 'gp-sony-xm5') {
        return mockJsonResponse({
          sellers_results: {
            online_sellers: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B09XS7JWHH?tag=serpapi_ref',
                extracted_price: 24990,
                price: '₹24,990',
                extracted_original_price: 34990,
                original_price: '₹34,990',
              },
              {
                name: 'Flipkart',
                link: 'https://www.flipkart.com/sony-wh-1000xm5/p/itm123?pid=SONYFK01',
                extracted_price: 23990,
                price: '₹23,990',
              },
            ],
          },
        });
      }

      return mockJsonResponse({ shopping_results: [] });
    });

    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('1. CREATE_NEW_PRODUCT E2E: preview -> explicit seller import -> DRAFT -> PM submit -> Admin approve/publish -> customer visible', async () => {
    const fetchMock = stubMultiSellerSerpApiFetch();
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
    vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockResolvedValueOnce({
      originalUrl: 'https://www.amazon.in/dp/B09XS7JWHH?tag=serpapi_ref',
      affiliateUrl: 'https://links.cuelinks.com/short/amz-xm5-e2e',
      affiliated: true,
      conversionStatus: 'CONVERTED',
    });

    // 1a. Preview returns 1 product group with 2 verified sellers (never writes DB)
    const previewRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Sony WH-1000XM5',
        categoryId: elecCategory.id,
        maxProductLookups: 5,
      });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.dryRun).toBe(true);
    expect(previewRes.body.data.databaseWritesPerformed).toBe(false);
    expect(previewRes.body.data.products).toHaveLength(1);
    expect(store.products).toHaveLength(0);

    const group = previewRes.body.data.products[0];
    expect(group.offers).toHaveLength(2);
    const amazonOffer = group.offers.find((o: any) => o.merchantSlug === 'amazon');
    expect(amazonOffer).toBeDefined();
    expect(amazonOffer.previewAction).toBe('WOULD_CREATE_OFFER');

    // 1b. Operator explicitly chooses Amazon offer in CREATE_NEW_PRODUCT mode
    const importRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'CREATE_NEW_PRODUCT',
        product: {
          name: group.proposedProduct.name,
          brand: group.proposedProduct.brand,
          categoryId: group.proposedProduct.categoryId,
          mainImage: group.proposedProduct.mainImage,
        },
        selectedOffer: {
          merchantId: amazonOffer.merchantId,
          merchantSlug: amazonOffer.merchantSlug,
          title: group.proposedProduct.name,
          resolvedUrl: amazonOffer.resolvedUrl,
          sellingPrice: amazonOffer.sellingPrice,
          originalPrice: amazonOffer.originalPrice,
          currency: 'INR',
          googleProductId: amazonOffer.googleProductId,
          resolutionSource: amazonOffer.resolutionSource,
        },
      });

    expect(importRes.status).toBe(201);
    const createdProdId = importRes.body.data.product.id;
    const createdOfferId = importRes.body.data.offer.id;
    expect(importRes.body.data.product.status).toBe('DRAFT');
    expect(importRes.body.data.offer.status).toBe('DRAFT');
    expect(importRes.body.data.affiliateConversion.affiliateUrl).toBe(
      'https://links.cuelinks.com/short/amz-xm5-e2e'
    );
    // No extra SerpAPI call during import
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 1c. DRAFT product/offer MUST remain hidden from public customer catalog
    const hiddenCatalogRes = await request(app)
      .get('/api/v1/customer/products?search=Sony')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(hiddenCatalogRes.status).toBe(200);
    expect(
      hiddenCatalogRes.body.data.items.some((p: any) => p.id === createdProdId)
    ).toBe(false);

    const hiddenDetailRes = await request(app).get(
      `/api/v1/customer/products/${createdProdId}`
    );
    expect(hiddenDetailRes.status).toBe(404);

    // 1d. PM cannot approve/publish directly (403); PM submits both -> PENDING_APPROVAL
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/products/${createdProdId}/approve`)
          .set('Authorization', `Bearer ${pmToken}`)
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .patch(`/api/v1/product-manager/products/${createdProdId}/submit-approval`)
          .set('Authorization', `Bearer ${pmToken}`)
      ).body.data.status
    ).toBe('PENDING_APPROVAL');

    expect(
      (
        await request(app)
          .patch(`/api/v1/product-manager/offers/${createdOfferId}/submit-approval`)
          .set('Authorization', `Bearer ${pmToken}`)
      ).body.data.status
    ).toBe('PENDING_APPROVAL');

    // Still hidden while PENDING_APPROVAL
    expect(
      (await request(app).get(`/api/v1/customer/products/${createdProdId}`)).status
    ).toBe(404);

    // 1e. Super Admin approves Product and Offer, publishes Offer first (product publishing requires >=1 eligible offer), then publishes Product
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/products/${createdProdId}/approve`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.data.status
    ).toBe('APPROVED');
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/offers/${createdOfferId}/approve`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.data.status
    ).toBe('APPROVED');
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/offers/${createdOfferId}/publish`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.data.status
    ).toBe('PUBLISHED');
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/products/${createdProdId}/publish`)
          .set('Authorization', `Bearer ${adminToken}`)
      ).body.data.status
    ).toBe('PUBLISHED');

    // 1f. Now visible on customer catalog with published Amazon offer
    const liveCatalogRes = await request(app).get('/api/v1/customer/products?search=Sony');
    expect(liveCatalogRes.status).toBe(200);
    expect(
      liveCatalogRes.body.data.items.some((p: any) => p.id === createdProdId)
    ).toBe(true);

    const liveDetailRes = await request(app).get(`/api/v1/customer/products/${createdProdId}`);
    expect(liveDetailRes.status).toBe(200);
    expect(liveDetailRes.body.data.offers).toHaveLength(1);
    expect(liveDetailRes.body.data.offers[0].merchant.slug).toBe('amazon');
  });

  it('2. ATTACH_TO_EXISTING_PRODUCT E2E: keeps existing PUBLISHED Product untouched while new Offer completes DRAFT -> publish workflow', async () => {
    stubMultiSellerSerpApiFetch();
    // Simulate Cuelinks failure during second seller import -> originalUrl must stay preserved
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
    vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockRejectedValueOnce(
      new Error('Cuelinks temporary outage')
    );

    // Seed an existing PUBLISHED product & PUBLISHED Amazon offer
    const publishedProduct = {
      id: 'prod-pub-e2e',
      name: 'Sony WH-1000XM5 Wireless Headphones Black',
      slug: 'sony-wh-1000xm5-wireless-headphones-black',
      brand: 'Sony',
      categoryId: elecCategory.id,
      mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
      additionalImages: [],
      specifications: {},
      status: 'PUBLISHED',
      isAssignedToSmm: true,
      createdById: store.users[0].id,
      updatedById: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const publishedAmazonOffer = {
      id: 'off-pub-amz-e2e',
      productId: publishedProduct.id,
      merchantId: amazonMerchant.id,
      title: 'Sony WH-1000XM5 Amazon',
      originalPrice: 34990,
      sellingPrice: 24990,
      discountPercentage: 28.58,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      canonicalKey: 'amazon:asin:B09XS7JWHH',
      canonicalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      availability: 'IN_STOCK',
      endDate: null,
      status: 'PUBLISHED',
      createdById: store.users[0].id,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    store.products.push(publishedProduct);
    store.offers.push(publishedAmazonOffer);

    // Preview detects Amazon as duplicate & Flipkart as eligible on existing Product
    const previewRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Sony WH-1000XM5',
        categoryId: elecCategory.id,
        maxProductLookups: 5,
      });

    expect(previewRes.status).toBe(200);
    const group = previewRes.body.data.products[0];
    expect(group.grouping.matchedCatalogProduct?.id).toBe(publishedProduct.id);
    const flipkartOffer = group.offers.find((o: any) => o.merchantSlug === 'flipkart');
    expect(flipkartOffer?.previewAction).toBe('WOULD_CREATE_OFFER');

    // Attach Flipkart offer to existing Product using opt-in originalPrice fallback
    const attachRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'ATTACH_TO_EXISTING_PRODUCT',
        existingProductId: publishedProduct.id,
        selectedOffer: {
          merchantId: flipkartOffer.merchantId,
          merchantSlug: flipkartOffer.merchantSlug,
          title: group.proposedProduct.name,
          resolvedUrl: flipkartOffer.resolvedUrl,
          sellingPrice: flipkartOffer.sellingPrice,
          originalPrice: null,
          useSellingPriceAsOriginalPrice: true,
          currency: 'INR',
        },
      });

    expect(attachRes.status).toBe(201);
    expect(attachRes.body.data.attachedToExistingProduct).toBe(true);
    expect(attachRes.body.data.offer.status).toBe('DRAFT');
    expect(attachRes.body.data.offer.conversionStatus).toBe('FAILED');
    expect(attachRes.body.data.offer.originalUrl).toBe(
      'https://www.flipkart.com/sony-wh-1000xm5/p/itm123?pid=SONYFK01'
    );
    // Parent product remains PUBLISHED and untouched
    expect(publishedProduct.status).toBe('PUBLISHED');

    // While new Flipkart offer is DRAFT, customer still sees only 1 published offer
    const beforePublishDetail = await request(app).get(
      `/api/v1/customer/products/${publishedProduct.id}`
    );
    expect(beforePublishDetail.body.data.offers).toHaveLength(1);

    // PM submits -> Admin approves & publishes Flipkart offer
    const newOfferId = attachRes.body.data.offer.id;
    await request(app)
      .patch(`/api/v1/product-manager/offers/${newOfferId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`)
      .expect(200);
    await request(app)
      .patch(`/api/v1/admin/offers/${newOfferId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    await request(app)
      .patch(`/api/v1/admin/offers/${newOfferId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const afterPublishDetail = await request(app).get(
      `/api/v1/customer/products/${publishedProduct.id}`
    );
    expect(afterPublishDetail.body.data.offers).toHaveLength(2);
  });

  it('3. Duplicate E2E workflow: import -> fresh preview surfaces duplicate warning -> subsequent duplicate import returns 409', async () => {
    stubMultiSellerSerpApiFetch();
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

    // 3a. Preview & import Amazon offer
    const p1 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony WH-1000XM5', categoryId: elecCategory.id, maxProductLookups: 5 });
    expect(p1.status).toBe(200);

    const group1 = p1.body.data.products[0];
    const amz1 = group1.offers.find((o: any) => o.merchantSlug === 'amazon');
    expect(amz1.previewAction).toBe('WOULD_CREATE_OFFER');

    const impRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'CREATE_NEW_PRODUCT',
        product: {
          name: group1.proposedProduct.name,
          categoryId: group1.proposedProduct.categoryId,
          mainImage: group1.proposedProduct.mainImage,
        },
        selectedOffer: {
          merchantId: amz1.merchantId,
          merchantSlug: 'amazon',
          title: group1.proposedProduct.name,
          resolvedUrl: amz1.resolvedUrl,
          sellingPrice: amz1.sellingPrice,
          originalPrice: amz1.originalPrice,
          currency: 'INR',
        },
      });
    expect(impRes.status).toBe(201);

    // 3b. Simulate cache TTL expiry / cache clear before refreshed preview
    serpApiPreviewCache.clearMemory();

    const p2 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony WH-1000XM5', categoryId: elecCategory.id, maxProductLookups: 5 });
    expect(p2.status).toBe(200);
    expect(p2.body.data.summary.duplicateExistingOffersCount).toBe(1);

    const refreshedAmz = p2.body.data.products[0].offers.find(
      (o: any) => o.merchantSlug === 'amazon'
    );
    expect(refreshedAmz.previewAction).toBe('SKIP_EXISTING_DUPLICATE_OFFER');
    expect(refreshedAmz.duplicateOffer).toMatchObject({
      id: impRes.body.data.offer.id,
      productId: impRes.body.data.product.id,
      status: 'DRAFT',
    });

    // 3c. Subsequent import of same canonical ASIN with altered tracking URL returns 409 Conflict
    const dupImportRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'CREATE_NEW_PRODUCT',
        product: {
          name: 'Sony WH-1000XM5 Duplicate Attempt',
          categoryId: elecCategory.id,
          mainImage: group1.proposedProduct.mainImage,
        },
        selectedOffer: {
          merchantId: amazonMerchant.id,
          merchantSlug: 'amazon',
          title: 'Sony WH-1000XM5 Refreshed URL',
          resolvedUrl: 'https://amazon.in/gp/product/B09XS7JWHH?utm_source=repeat',
          sellingPrice: 24990,
          originalPrice: 34990,
          currency: 'INR',
        },
      });
    expect(dupImportRes.status).toBe(409);
    expect(store.products).toHaveLength(1);
    expect(store.offers).toHaveLength(1);
  });

  it('4. Verifies pagination (nextPageToken), cache hits (0 budget), rate limiter (429), and global daily budget exhaustion (429)', async () => {
    const fetchMock = stubMultiSellerSerpApiFetch();
    process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET = '3';
    process.env.SERPAPI_PREVIEW_RATE_LIMIT_MAX = '4';

    // Page 1 consumes 2 calls (1 search + 1 lookup) and emits nextPageToken
    const page1 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Headphones',
        categoryId: elecCategory.id,
        maxSearchRequests: 1,
        maxProductLookups: 1,
      });
    expect(page1.status).toBe(200);
    expect(page1.body.data.cache.hit).toBe(false);
    expect(page1.body.data.budget.paginationStoppedReason).toBe('search_budget_exhausted');
    expect(page1.body.data.budget.nextPageToken).toBe('tok_page_2');
    expect(serpApiGlobalBudget.getMemoryUsageSnapshot().dailyUsed).toBe(2);

    // Repeating Page 1 hits cache -> consumes 0 global budget and 0 fetch calls
    const cachedPage1 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Headphones',
        categoryId: elecCategory.id,
        maxSearchRequests: 1,
        maxProductLookups: 1,
      });
    expect(cachedPage1.status).toBe(200);
    expect(cachedPage1.body.data.cache.hit).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(serpApiGlobalBudget.getMemoryUsageSnapshot().dailyUsed).toBe(2);

    // Page 2 using nextPageToken consumes 1 more call (total dailyUsed = 3 / 3)
    const page2 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Headphones',
        categoryId: elecCategory.id,
        pageToken: 'tok_page_2',
        maxSearchRequests: 1,
        maxProductLookups: 0,
      });
    expect(page2.status).toBe(200);
    expect(page2.body.data.products[0].proposedProduct.name).toContain('Bose QuietComfort');
    expect(serpApiGlobalBudget.getMemoryUsageSnapshot().dailyUsed).toBe(3);

    // 4th request (unique query) hits global daily budget exhaustion -> 429 before fetch
    const budgetExhausted = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Unique Query Over Budget',
        categoryId: elecCategory.id,
        maxSearchRequests: 1,
        maxProductLookups: 0,
      });
    expect(budgetExhausted.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 5th request hits per-user rate limit middleware (max 4) -> 429 with RateLimit headers
    const rateLimited = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Rate Limit Check',
        categoryId: elecCategory.id,
      });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers['ratelimit-limit']).toBe('4');
    expect(rateLimited.headers['ratelimit-remaining']).toBe('0');
    expect(rateLimited.headers['retry-after']).toBeDefined();
  });

  it('5. Legacy Demo Feed regression: GET /discovery, GET /discovery/:externalId, and POST /discovery/import remain fully functional', async () => {
    // Even if SerpAPI is disabled, legacy Demo Feed remains operational
    process.env.SERPAPI_ENABLED = 'false';
    (env as any).SERPAPI_ENABLED = false;
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

    const listRes = await request(app)
      .get('/api/v1/product-manager/discovery?keyword=Sony')
      .set('Authorization', `Bearer ${pmToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(1);

    const targetExternalId = listRes.body.data[0].externalId;
    const detailRes = await request(app)
      .get(`/api/v1/product-manager/discovery/${encodeURIComponent(targetExternalId)}`)
      .set('Authorization', `Bearer ${pmToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.externalId).toBe(targetExternalId);

    const importRes = await request(app)
      .post('/api/v1/product-manager/discovery/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ externalId: targetExternalId });
    expect(importRes.status).toBe(201);
    expect(importRes.body.data.product.status).toBe('DRAFT');
    expect(importRes.body.data.offer.status).toBe('DRAFT');
  });
});
