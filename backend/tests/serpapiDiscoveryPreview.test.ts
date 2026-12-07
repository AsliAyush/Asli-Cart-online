import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { serpApiGlobalBudget } from '../src/infra/cache/serpapiBudget.js';
import { serpApiPreviewCache } from '../src/infra/cache/serpapiPreviewCache.js';
import { resetSerpApiPreviewRateLimiterMemory } from '../src/middlewares/serpapiRateLimiter.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';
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

describe('Phase 3.2A — SerpAPI Discovery Service & Dry-Run Preview API', () => {
  let app: any;
  let store: any;
  let pmToken: string;
  let adminToken: string;
  let customerToken: string;
  let smmToken: string;

  const originalSerpApiEnabled = env.SERPAPI_ENABLED;
  const originalSerpApiKey = env.SERPAPI_API_KEY;
  const originalProcessSerpApiEnabled = process.env.SERPAPI_ENABLED;
  const originalProcessSerpApiKey = process.env.SERPAPI_API_KEY;
  const TEST_SECRET_KEY = 'serpapi-secret-test-key-xyz-999';

  beforeEach(async () => {
    resetSerpApiPreviewRateLimiterMemory();
    serpApiPreviewCache.clearMemory();
    serpApiGlobalBudget.clearMemory();
    const testEnv = await setupTestEnvironment();
    store = testEnv.store;
    pmToken = testEnv.productManagerToken;
    adminToken = testEnv.superAdminToken;
    customerToken = testEnv.customerToken;

    // Seed an active Social Media Manager user to verify RBAC exclusion
    const smmPasswordHash = await PasswordUtil.hash('SmmPass@2026!');
    const smmUser = {
      id: 'smm-1',
      fullName: 'Social Media Test',
      email: 'smm@aslicart.com',
      passwordHash: smmPasswordHash,
      roleId: 'role-social-media',
      isActive: true,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    store.users.push(smmUser);
    smmToken = JwtUtil.signAccessToken({
      userId: smmUser.id,
      email: smmUser.email,
      roleId: smmUser.roleId,
      roleName: ROLES.SOCIAL_MEDIA_MANAGER,
    });

    app = createApp();
    process.env.SERPAPI_ENABLED = 'true';
    process.env.SERPAPI_API_KEY = TEST_SECRET_KEY;
    (env as any).SERPAPI_ENABLED = true;
    (env as any).SERPAPI_API_KEY = TEST_SECRET_KEY;
  });

  afterEach(() => {
    if (originalProcessSerpApiEnabled === undefined) {
      delete process.env.SERPAPI_ENABLED;
    } else {
      process.env.SERPAPI_ENABLED = originalProcessSerpApiEnabled;
    }
    if (originalProcessSerpApiKey === undefined) {
      delete process.env.SERPAPI_API_KEY;
    } else {
      process.env.SERPAPI_API_KEY = originalProcessSerpApiKey;
    }
    (env as any).SERPAPI_ENABLED = originalSerpApiEnabled;
    (env as any).SERPAPI_API_KEY = originalSerpApiKey;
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
    const spies = [
      vi.spyOn(mockPrisma.product, 'create'),
      vi.spyOn(mockPrisma.product, 'update'),
      vi.spyOn(mockPrisma.offer, 'create'),
      vi.spyOn(mockPrisma.offer, 'update'),
      vi.spyOn(mockPrisma.discoveredProduct, 'create'),
      vi.spyOn(mockPrisma.discoveredProduct, 'update'),
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl'),
    ];
    return spies;
  }

  it('rejects requests when SERPAPI_ENABLED=false without making HTTP calls or DB writes', async () => {
    process.env.SERPAPI_ENABLED = 'false';
    (env as any).SERPAPI_ENABLED = false;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const writeSpies = spyOnAllWriteOperations();

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('disabled');
    expect(fetchMock).not.toHaveBeenCalled();
    for (const spy of writeSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('rejects requests when SERPAPI_API_KEY is missing without calling fetch', async () => {
    process.env.SERPAPI_ENABLED = 'true';
    process.env.SERPAPI_API_KEY = '';
    (env as any).SERPAPI_ENABLED = true;
    (env as any).SERPAPI_API_KEY = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', category: 'mobiles' });

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces RBAC: rejects unauthenticated (401), Customer (403), SMM (403), and allows PM & Super Admin', async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      mockJsonResponse({
        search_metadata: { id: 's-1', status: 'Success' },
        shopping_results: [],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const noAuthRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });
    expect(noAuthRes.status).toBe(401);

    const custRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });
    expect(custRes.status).toBe(403);

    const smmRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${smmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });
    expect(smmRes.status).toBe(403);

    expect(fetchMock).not.toHaveBeenCalled();

    const pmRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });
    expect(pmRes.status).toBe(200);
    expect(pmRes.body.data.dryRun).toBe(true);
    expect(pmRes.body.data.databaseWritesPerformed).toBe(false);

    const adminRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ query: 'iPhone 15', category: 'mobiles' });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.dryRun).toBe(true);
  });

  it('rejects missing, unknown, or inactive categories cleanly before calling SerpAPI', async () => {
    store.categories.push({
      id: 'cat-archived',
      name: 'Archived',
      slug: 'archived',
      isActive: false,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const missingCat = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15' });
    expect(missingCat.status).toBe(400);

    const inactiveCat = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-archived' });
    expect(inactiveCat.status).toBe(400);

    const unknownCat = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', category: 'nonexistent-category' });
    expect(unknownCat.status).toBe(400);

    const invalidRange = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles', minPrice: 50000, maxPrice: 10000 });
    expect(invalidRange.status).toBe(400);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves direct verified merchant URLs with zero follow-up lookups and zero DB mutations', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 'search-direct', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Apple iPhone 15 128GB Black',
            price: '₹69,999',
            extracted_price: 69999,
            old_price: '₹79,900',
            extracted_old_price: 79900,
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0CHX1W1XY?tag=affiliate-21',
            thumbnail: 'https://m.media-amazon.com/images/I/71657TiFeHL._SL1500_.jpg',
            rating: 4.6,
            reviews: 1200,
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const writeSpies = spyOnAllWriteOperations();

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const data = res.body.data;
    expect(data.dryRun).toBe(true);
    expect(data.databaseWritesPerformed).toBe(false);
    expect(data.budget.searchRequestsIssued).toBe(1);
    expect(data.budget.lookupRequestsIssued).toBe(0);
    expect(data.products).toHaveLength(1);
    expect(data.products[0].grouping.confidence).toBe('NEW_PRODUCT');
    expect(data.products[0].grouping.previewAction).toBe('CREATE_NEW_PRODUCT');
    expect(data.products[0].offers).toHaveLength(1);
    expect(data.products[0].offers[0]).toMatchObject({
      merchantSlug: 'amazon',
      canonicalKey: 'amazon:asin:B0CHX1W1XY',
      sellingPrice: 69999,
      currency: 'INR',
      previewAction: 'WOULD_CREATE_OFFER',
    });

    expect(store.products).toHaveLength(0);
    expect(store.offers).toHaveLength(0);
    expect(store.discoveredProducts).toHaveLength(0);
    for (const spy of writeSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('preserves multiple verified sellers from SerpAPI immersive lookup while excluding unsupported merchants', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-multi', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Sony WH-1000XM5 Wireless Headphones Black',
              price: '₹26,990',
              extracted_price: 26990,
              source: 'Google Shopping',
              product_link: 'https://www.google.com/shopping/product/1234567890',
              product_id: '1234567890',
              immersive_product_page_token: 'imm-tok-xm5',
              thumbnail: 'https://images.example-cdn.com/xm5.jpg',
              rating: 4.7,
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 'imm-1', status: 'Success' },
          product_results: {
            stores: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B09XS7JWHH',
                price: '₹26,990',
                extracted_price: 26990,
              },
              {
                name: 'Flipkart',
                link: 'https://www.flipkart.com/sony-wh-1000xm5/p/itm123?pid=ACCF123456',
                price: '₹27,499',
                extracted_price: 27499,
              },
              {
                name: 'Reliance Digital',
                link: 'https://www.reliancedigital.in/sony-xm5/p/492574636',
                price: '₹26,490',
                extracted_price: 26490,
              },
            ],
          },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Sony WH-1000XM5', categoryId: 'cat-electronics' });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.budget.lookupRequestsIssued).toBe(1);
    expect(data.products).toHaveLength(1);
    expect(data.products[0].offers).toHaveLength(2);
    expect(data.products[0].offers.map((o: any) => o.merchantSlug).sort()).toEqual([
      'amazon',
      'flipkart',
    ]);
    expect(data.summary.rejectedCandidatesCount).toBe(1);
    expect(data.products[0].offersSummary.lowestPrice).toBe(26990);
    expect(data.products[0].offersSummary.highestPrice).toBe(27499);
  });

  it('keeps variant-conflicting products and title-only uncorroborated items separate rather than false-merging', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-variants', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Apple iPhone 15 128GB Black',
            price: '₹69,999',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0CHX11111',
          },
          {
            position: 2,
            title: 'Apple iPhone 15 256GB Blue',
            price: '₹79,999',
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/iphone-15-256gb-blue/p/itm999?pid=MOB256BLUE',
          },
          {
            position: 3,
            title: 'Wireless Headphones',
            price: '₹1,999',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0GEN12345',
          },
          {
            position: 4,
            title: 'Wireless Headphones',
            price: '₹2,199',
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/wireless-headphones/p/itmgen2?pid=ACCGEN2',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15 & Headphones', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(200);
    const products = res.body.data.products;
    // All 4 must stay separate: 128GB Black vs 256GB Blue, plus 2 generic "Wireless Headphones" without brand/variant/GTIN
    expect(products).toHaveLength(4);
  });

  it('groups items sharing identical GTIN/brand/variants across verified sellers', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-gtin', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Samsung Galaxy S24 Ultra 256GB Titanium Gray',
            snippet: 'GTIN: 8806095432109',
            price: '₹1,19,999',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0CS123456',
          },
          {
            position: 2,
            title: 'Samsung Galaxy S24 Ultra 256GB Titanium Grey Smartphone',
            snippet: 'EAN 8806095432109',
            price: '₹1,18,499',
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/samsung-s24-ultra/p/itm555?pid=MOBS24ULT',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Samsung S24 Ultra', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(200);
    const products = res.body.data.products;
    expect(products).toHaveLength(1);
    expect(products[0].offers).toHaveLength(2);
    expect(products[0].grouping.matchReasons.some((r: string) => r.includes('GTIN'))).toBe(true);
  });

  it('matches confident existing catalog Product vs flags ambiguous catalog Product for manual review', async () => {
    store.products.push(
      {
        id: 'prod-confident',
        name: 'Apple iPhone 15 128GB Black',
        slug: 'apple-iphone-15-128gb-black',
        brand: 'Apple',
        categoryId: 'cat-mobiles',
        specifications: { storage: '128gb', color: 'black' },
        status: 'PUBLISHED',
      },
      {
        id: 'prod-ambiguous',
        name: 'OnePlus Buds 3',
        slug: 'oneplus-buds-3',
        brand: null,
        categoryId: 'cat-mobiles',
        specifications: null,
        status: 'PUBLISHED',
      }
    );

    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-cat-match', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Apple iPhone 15 128GB Black',
            price: '₹68,999',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0CHX99999',
          },
          {
            position: 2,
            title: 'OnePlus Buds 3 Blue',
            price: '₹4,999',
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/oneplus-buds-3/p/itmbuds?pid=ACCBUDS3B',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15 and Buds', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(200);
    const products = res.body.data.products;
    expect(products).toHaveLength(2);

    const confidentGroup = products.find((p: any) => p.proposedProduct.name.includes('iPhone 15'));
    expect(confidentGroup.grouping).toMatchObject({
      confidence: 'HIGH',
      requiresManualReview: false,
      previewAction: 'ATTACH_TO_EXISTING_PRODUCT',
      matchedCatalogProduct: {
        id: 'prod-confident',
        name: 'Apple iPhone 15 128GB Black',
      },
    });

    const ambiguousGroup = products.find((p: any) => p.proposedProduct.name.includes('OnePlus'));
    expect(ambiguousGroup.grouping).toMatchObject({
      confidence: 'MEDIUM_AMBIGUOUS',
      requiresManualReview: true,
      previewAction: 'MANUAL_REVIEW_REQUIRED',
    });
    expect(ambiguousGroup.grouping.candidateDuplicateCatalogProducts[0].id).toBe('prod-ambiguous');
  });

  it('detects active canonical duplicate offers vs allows REJECTED/EXPIRED resubmissions and reports DiscoveredProduct provenance', async () => {
    store.products.push({
      id: 'prod-existing',
      name: 'Apple iPhone 15 128GB Black',
      slug: 'apple-iphone-15-128gb-black',
      brand: 'Apple',
      categoryId: 'cat-mobiles',
      specifications: { storage: '128gb', color: 'black' },
      status: 'PUBLISHED',
    });
    store.offers.push(
      {
        id: 'offer-active-dup',
        productId: 'prod-existing',
        merchantId: 'merch-amazon',
        originalUrl: 'https://www.amazon.in/dp/B0ACTIVE01',
        canonicalKey: 'amazon:asin:B0ACTIVE01',
        canonicalUrl: 'https://www.amazon.in/dp/B0ACTIVE01',
        status: 'PUBLISHED',
      },
      {
        id: 'offer-rejected-ok',
        productId: 'prod-existing',
        merchantId: 'merch-flipkart',
        originalUrl: 'https://www.flipkart.com/iphone/p/itm1?pid=MOBREJ01',
        canonicalKey: 'flipkart:pid:MOBREJ01',
        canonicalUrl: 'https://www.flipkart.com/p/itm?pid=MOBREJ01',
        status: 'REJECTED',
      }
    );
    store.discoveredProducts.push({
      id: 'disc-hint-1',
      merchantId: 'merch-amazon',
      externalId: 'gp-existing-1',
      imported: true,
      importedProductId: 'prod-existing',
    });

    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-dups', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Apple iPhone 15 128GB Black',
            product_id: 'gp-existing-1',
            price: '₹69,999',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0ACTIVE01?utm_source=test',
          },
          {
            position: 2,
            title: 'Apple iPhone 15 128GB Black',
            product_id: 'gp-existing-1',
            price: '₹68,999',
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/iphone/p/itm1?pid=MOBREJ01',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'iPhone 15', categoryId: 'cat-mobiles' });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.products).toHaveLength(1);
    const group = data.products[0];
    expect(group.offersSummary.newEligibleOffersCount).toBe(1);
    expect(group.offersSummary.duplicateExistingOffersCount).toBe(1);

    const amazonOffer = group.offers.find((o: any) => o.merchantSlug === 'amazon');
    expect(amazonOffer.previewAction).toBe('SKIP_EXISTING_DUPLICATE_OFFER');
    expect(amazonOffer.duplicateOffer).toMatchObject({
      id: 'offer-active-dup',
      status: 'PUBLISHED',
    });
    expect(amazonOffer.discoveredProductHint).toMatchObject({
      id: 'disc-hint-1',
      imported: true,
      importedProductId: 'prod-existing',
    });

    const flipkartOffer = group.offers.find((o: any) => o.merchantSlug === 'flipkart');
    expect(flipkartOffer.previewAction).toBe('WOULD_CREATE_OFFER');
    expect(flipkartOffer.duplicateOffer).toBeNull();
  });

  it('enforces price, currency, rating, and allowedMerchants filters without inventing missing values', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-filters', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Pass Item Amazon',
            price: '₹15,000',
            rating: 4.5,
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0PASS0001',
          },
          {
            position: 2,
            title: 'Missing Rating Item',
            price: '₹15,000',
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0NORATING',
          },
          {
            position: 3,
            title: 'USD Currency Item',
            price: '$200',
            rating: 4.8,
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0USDCURR1',
          },
          {
            position: 4,
            title: 'Too Expensive Item',
            price: '₹95,000',
            rating: 4.9,
            source: 'Amazon.in',
            product_link: 'https://www.amazon.in/dp/B0EXPENSIV',
          },
          {
            position: 5,
            title: 'Filtered Out Merchant',
            price: '₹14,000',
            rating: 4.6,
            source: 'Flipkart',
            product_link: 'https://www.flipkart.com/item/p/itmfil?pid=MOBFILTER',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Headphones',
        categoryId: 'cat-electronics',
        minPrice: 5000,
        maxPrice: 30000,
        currency: 'INR',
        minRating: 4.2,
        allowedMerchants: ['amazon'],
      });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.products).toHaveLength(1);
    expect(data.products[0].proposedProduct.name).toBe('Pass Item Amazon');
    expect(data.summary.excludedBeforeResolutionCount).toBe(4);
    expect(data.excludedItems).toHaveLength(4);
  });

  it('excludes shorteners and unsupported merchants without follow-up lookups', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        search_metadata: { id: 's-excl', status: 'Success' },
        shopping_results: [
          {
            position: 1,
            title: 'Shortened Deal',
            price: '₹5,000',
            source: 'Amazon.in',
            product_link: 'https://bit.ly/fake-short',
          },
          {
            position: 2,
            title: 'Unsupported Store Deal',
            price: '₹5,000',
            source: 'RandomStore',
            product_link: 'https://www.randomstore.example/product/1',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Gadgets', categoryId: 'cat-electronics' });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.body.data.budget.lookupRequestsIssued).toBe(0);
    expect(res.body.data.products).toHaveLength(0);
    expect(res.body.data.excludedItems).toHaveLength(2);
    expect(res.body.data.summary.countsByUrlClassification).toMatchObject({
      SHORTENER_URL: 1,
      UNSUPPORTED_MERCHANT: 1,
    });
  });

  it('enforces search pagination and follow-up lookup budgets cleanly without infinite loops', async () => {
    const fetchMock = vi
      .fn()
      // Page 1 returns next_page_token
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-p1', status: 'Success' },
          serpapi_pagination: { next_page_token: 'page-2-token' },
          shopping_results: [
            {
              position: 1,
              title: 'Phone One',
              price: '₹20,000',
              product_id: 'gp-1',
              product_link: 'https://www.google.com/shopping/product/gp-1',
            },
          ],
        })
      )
      // Page 2 ALSO returns next_page_token, but maxSearchRequests=2 must stop pagination
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-p2', status: 'Success' },
          serpapi_pagination: { next_page_token: 'page-3-token' },
          shopping_results: [
            {
              position: 2,
              title: 'Phone Two',
              price: '₹22,000',
              product_id: 'gp-2',
              product_link: 'https://www.google.com/shopping/product/gp-2',
            },
            {
              position: 3,
              title: 'Phone Three',
              price: '₹25,000',
              product_id: 'gp-3',
              product_link: 'https://www.google.com/shopping/product/gp-3',
            },
          ],
        })
      )
      // Only 1 lookup allowed (maxProductLookups=1), so gp-1 runs and gp-2 & gp-3 are skipped
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 'lookup-gp-1', status: 'Success' },
          sellers_results: {
            online_sellers: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B0PHONE001',
                price: '₹20,000',
              },
            ],
          },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        query: 'Phone',
        categoryId: 'cat-mobiles',
        maxSearchRequests: 2,
        maxProductLookups: 1,
      });

    expect(res.status).toBe(200);
    // 2 searches + 1 lookup = 3 calls total
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const data = res.body.data;
    expect(data.budget).toMatchObject({
      maxSearchRequests: 2,
      searchRequestsIssued: 2,
      maxProductLookups: 1,
      lookupRequestsIssued: 1,
      lookupRequestsSkippedBudget: 2,
      paginationStoppedReason: 'search_budget_exhausted',
    });
    expect(data.products).toHaveLength(1);
    expect(data.excludedItems).toHaveLength(2);
    expect(data.excludedItems[0].reasons[0]).toContain('budget exhausted');
  });

  it('handles SerpAPI 429 rate-limit on follow-up lookup without leaking secrets and short-circuits remaining lookups', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-429', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Direct Amazon Item',
              price: '₹12,000',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0DIR00429',
            },
            {
              position: 2,
              title: 'Lookup Rate Limited Item',
              price: '₹14,000',
              product_id: 'gp-rl-1',
              product_link: 'https://www.google.com/shopping/product/gp-rl-1',
            },
            {
              position: 3,
              title: 'Second Lookup Must Short Circuit',
              price: '₹16,000',
              product_id: 'gp-rl-2',
              product_link: 'https://www.google.com/shopping/product/gp-rl-2',
            },
          ],
        })
      )
      .mockResolvedValueOnce(
        mockJsonResponse({ error: `Rate limit for api_key=${TEST_SECRET_KEY}` }, 429)
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Watches', categoryId: 'cat-electronics' });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const payloadString = JSON.stringify(res.body);
    expect(payloadString).not.toContain(TEST_SECRET_KEY);

    expect(res.body.data.budget.rateLimited).toBe(true);
    expect(res.body.data.budget.lookupRequestsSkippedRateLimit).toBe(1);
    expect(res.body.data.products).toHaveLength(1);
    expect(res.body.data.excludedItems).toHaveLength(2);
  });

  it('propagates 429 when primary Google Shopping search is rate-limited without leaking API key', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({ error: `Too many requests with key ${TEST_SECRET_KEY}` }, 429)
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Laptops', categoryId: 'cat-electronics' });

    expect(res.status).toBe(429);
    expect(JSON.stringify(res.body)).not.toContain(TEST_SECRET_KEY);
  });

  it('propagates database read failures cleanly rather than swallowing them', async () => {
    const mockPrisma = (globalThis as any).currentMockPrisma;
    vi.spyOn(mockPrisma.category, 'findUnique').mockRejectedValueOnce(
      new Error('Simulated DB read failure')
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/preview')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ query: 'Laptops', categoryId: 'cat-electronics' });

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('Phase 3.2A.1 — Hardened Grouping & Catalog Lookup Regression Tests', () => {
    it('prevents unspecified first item from allowing conflicting variants in the same googleProductId cluster to merge', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-gp-var', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Apple iPhone 15',
              product_id: 'gp-shared-1',
              price: '₹69,999',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0GP1BASE0',
            },
            {
              position: 2,
              title: 'Apple iPhone 15 128GB Black',
              product_id: 'gp-shared-1',
              price: '₹70,499',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/iphone-15/p/itm1?pid=MOBGP1128B',
            },
            {
              position: 3,
              title: 'Apple iPhone 15 256GB Blue',
              product_id: 'gp-shared-1',
              price: '₹80,499',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/iphone-15/p/itm2?pid=MOBGP1256L',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);
      const writeSpies = spyOnAllWriteOperations();

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'Apple iPhone 15', categoryId: 'cat-mobiles' });

      expect(res.status).toBe(200);
      const products = res.body.data.products;
      // 128GB Black and 256GB Blue MUST NOT be merged into the same group
      expect(products).toHaveLength(2);
      const storages = products.map((p: any) => p.proposedProduct.extractedAttributes.storage).sort();
      expect(storages).toEqual(['128gb', '256gb']);
      for (const spy of writeSpies) expect(spy).not.toHaveBeenCalled();
    });

    it('groups identical variant across multiple verified sellers cleanly', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-same-var', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Apple iPhone 15 128GB Black',
              price: '₹69,999',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0SAMEVAR1',
            },
            {
              position: 2,
              title: 'Apple iPhone 15 128GB Black',
              price: '₹70,299',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/iphone-15/p/itmsame?pid=MOBSAME128',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'Apple iPhone 15 128GB Black', categoryId: 'cat-mobiles' });

      expect(res.status).toBe(200);
      expect(res.body.data.products).toHaveLength(1);
      expect(res.body.data.products[0].offers).toHaveLength(2);
      expect(res.body.data.products[0].offersSummary.merchantSlugs.sort()).toEqual([
        'amazon',
        'flipkart',
      ]);
    });

    it('keeps items with conflicting explicit GTINs separate even when sharing a googleProductId or title', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-gtin-conflict', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Samsung Galaxy S24 Ultra 256GB Titanium Gray',
              snippet: 'GTIN: 8806095111111',
              product_id: 'gp-gtin-conf',
              price: '₹1,19,999',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0GTIN1111',
            },
            {
              position: 2,
              title: 'Samsung Galaxy S24 Ultra 256GB Titanium Gray',
              snippet: 'GTIN: 8806095222222',
              product_id: 'gp-gtin-conf',
              price: '₹1,18,999',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/samsung-s24/p/itmgtin2?pid=MOBGTIN222',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'Samsung S24 Ultra', categoryId: 'cat-mobiles' });

      expect(res.status).toBe(200);
      expect(res.body.data.products).toHaveLength(2);
    });

    it('finds existing catalog products beyond the newest 50 records via bounded token-based lookups', async () => {
      // Seed 55 filler products first so the target product (#56) sits beyond page 1 limit=50
      for (let i = 1; i <= 55; i += 1) {
        store.products.push({
          id: `prod-filler-${i}`,
          name: `Filler Smartphone Model ${i}`,
          slug: `filler-smartphone-model-${i}`,
          brand: 'GenericBrand',
          categoryId: 'cat-mobiles',
          specifications: null,
          status: 'PUBLISHED',
        });
      }
      store.products.push({
        id: 'prod-beyond-50',
        name: 'OnePlus Nord CE 4 Lite 5G',
        slug: 'oneplus-nord-ce-4-lite-5g',
        brand: 'OnePlus',
        categoryId: 'cat-mobiles',
        specifications: null,
        status: 'PUBLISHED',
      });

      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-beyond-50', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'OnePlus Nord CE 4 Lite 5G 128GB Blue',
              price: '₹19,999',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0NORDCE4L',
            },
            {
              position: 2,
              title: 'Samsung Galaxy Z Fold 6 512GB Silver',
              price: '₹1,64,999',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/z-fold-6/p/itmfold6?pid=MOBZFOLD6S',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);
      const writeSpies = spyOnAllWriteOperations();

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'OnePlus Nord CE 4 Lite', categoryId: 'cat-mobiles' });

      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data.summary.catalogLookup.categoryProductsTotal).toBe(56);
      expect(data.summary.catalogLookup.targetedSearchQueriesIssued).toBeGreaterThanOrEqual(1);
      expect(data.summary.catalogLookup.incompleteCatalogCoverage).toBe(true);
      expect(data.products).toHaveLength(2);

      const nordGroup = data.products.find((p: any) => p.proposedProduct.name.includes('Nord CE 4'));
      expect(nordGroup.grouping).toMatchObject({
        confidence: 'MEDIUM_AMBIGUOUS',
        requiresManualReview: true,
        previewAction: 'MANUAL_REVIEW_REQUIRED',
      });
      expect(
        nordGroup.grouping.candidateDuplicateCatalogProducts.some(
          (c: any) => c.id === 'prod-beyond-50'
        )
      ).toBe(true);

      const newGroup = data.products.find((p: any) => p.proposedProduct.name.includes('Fold 6'));
      expect(newGroup.grouping.confidence).toBe('NEW_PRODUCT');
      expect(
        newGroup.grouping.matchReasons.some((r: string) => r.includes('56 total products'))
      ).toBe(true);
      for (const spy of writeSpies) expect(spy).not.toHaveBeenCalled();
    });

    it('corroborates unlisted brands from catalog metadata while keeping unbranded generic titles requiring manual review', async () => {
      store.products.push(
        {
          id: 'prod-logitech',
          name: 'Logitech MX Master 3S Wireless Mouse',
          slug: 'logitech-mx-master-3s-wireless-mouse',
          brand: 'Logitech',
          categoryId: 'cat-electronics',
          specifications: null,
          status: 'PUBLISHED',
        },
        {
          id: 'prod-unbranded-mouse',
          name: 'Wireless Mouse',
          slug: 'wireless-mouse',
          brand: null,
          categoryId: 'cat-electronics',
          specifications: null,
          status: 'PUBLISHED',
        }
      );

      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-unlisted-brand', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Logitech MX Master 3S Wireless Mouse',
              price: '₹9,495',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B09HM94VDS',
            },
            {
              position: 2,
              title: 'Wireless Mouse',
              price: '₹499',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/wireless-mouse/p/itmwm1?pid=ACCWM0001',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'Wireless Mouse', categoryId: 'cat-electronics' });

      expect(res.status).toBe(200);
      const products = res.body.data.products;
      const logitechGroup = products.find((p: any) =>
        p.proposedProduct.name.includes('Logitech MX Master')
      );
      expect(logitechGroup.proposedProduct.brand).toBe('logitech');
      expect(logitechGroup.grouping).toMatchObject({
        confidence: 'HIGH',
        requiresManualReview: false,
        previewAction: 'ATTACH_TO_EXISTING_PRODUCT',
        matchedCatalogProduct: { id: 'prod-logitech' },
      });

      const genericGroup = products.find(
        (p: any) => p.proposedProduct.name === 'Wireless Mouse'
      );
      expect(genericGroup.grouping).toMatchObject({
        confidence: 'MEDIUM_AMBIGUOUS',
        requiresManualReview: true,
        previewAction: 'MANUAL_REVIEW_REQUIRED',
      });
    });

    it('extracts and isolates conflicting apparel and footwear sizes (XL, XXL, UK sizes, Size 32) without false merges', async () => {
      store.categories.push({
        id: 'cat-fashion',
        name: 'Fashion',
        slug: 'fashion',
        isActive: true,
      });
      store.products.push({
        id: 'prod-polo-m',
        name: 'Puma Men Cotton Polo T-Shirt (M)',
        slug: 'puma-men-cotton-polo-t-shirt-m',
        brand: 'Puma',
        categoryId: 'cat-fashion',
        specifications: { size: 'm' },
        status: 'PUBLISHED',
      });

      const fetchMock = vi.fn().mockResolvedValueOnce(
        mockJsonResponse({
          search_metadata: { id: 's-apparel', status: 'Success' },
          shopping_results: [
            {
              position: 1,
              title: 'Puma Men Cotton Polo T-Shirt XL',
              price: '₹1,299',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0POLOXL01',
            },
            {
              position: 2,
              title: 'Puma Men Cotton Polo T-Shirt XXL',
              price: '₹1,399',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/puma-polo-xxl/p/itmpoloxxl?pid=TSHPOLOXXL',
            },
            {
              position: 3,
              title: 'Nike Running Shoes UK 9',
              price: '₹4,499',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0NIKEUK09',
            },
            {
              position: 4,
              title: 'Nike Running Shoes UK 10',
              price: '₹4,499',
              source: 'Flipkart',
              product_link: 'https://www.flipkart.com/nike-shoes/p/itmnike10?pid=SHONIKUK10',
            },
            {
              position: 5,
              title: 'Levi Denim Jeans Size 32',
              price: '₹2,199',
              source: 'Amazon.in',
              product_link: 'https://www.amazon.in/dp/B0LEVIS032',
            },
          ],
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/serpapi/preview')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ query: 'Apparel & Shoes', categoryId: 'cat-fashion' });

      expect(res.status).toBe(200);
      const products = res.body.data.products;
      // All 5 items must remain separate products and NONE of XL/XXL may attach to catalog size (M)
      expect(products).toHaveLength(5);
      expect(
        products.map((p: any) => p.proposedProduct.extractedAttributes.size).sort()
      ).toEqual(['32', 'uk 10', 'uk 9', 'xl', 'xxl']);
      for (const p of products) {
        expect(p.grouping.matchedCatalogProduct).toBeNull();
      }
    });
  });
});
