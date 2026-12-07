import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { setupTestEnvironment } from './testHelper.js';
import { MockProductDiscoveryProvider } from '../src/infra/integrations/discovery/mockDiscovery.provider.js';
import type { DiscoveredItem } from '../src/infra/integrations/discovery/discovery.interface.js';
import { distributedLock } from '../src/infra/lock/distributedLock.js';
import { closeRedisConnection } from '../src/infra/redis/redis.js';
import { cuelinksClient } from '../src/infra/integrations/cuelinks/cuelinksClient.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';

let app: any;
let pmToken: string;
let testStore: any;

vi.mock('../src/infra/database/prisma.js', () => {
  const getMock = () => (globalThis as any).currentMockPrisma;
  return {
    default: new Proxy({}, {
      get: (_target, prop) => {
        const mock = getMock();
        return mock[prop];
      },
    }),
    prisma: new Proxy({}, {
      get: (_target, prop) => {
        const mock = getMock();
        return mock[prop];
      },
    }),
  };
});

describe('Product Discovery Module', () => {
  beforeEach(async () => {
    const env = await setupTestEnvironment();
    pmToken = env.productManagerToken;
    testStore = env.store;
    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const makeItem = (overrides: Partial<DiscoveredItem> = {}): DiscoveredItem => ({
    externalId: 'TEST-DISC-ITEM',
    merchantSlug: 'amazon',
    merchantName: 'Amazon India',
    title: 'Apple AirPods Pro (2nd Generation)',
    brand: 'Apple',
    category: 'Electronics',
    originalPrice: 24900,
    sellingPrice: 18990,
    discountPercentage: 23.73,
    currency: 'INR',
    imageUrl: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
    productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
    specifications: { Driver: 'Custom Apple', ANC: true },
    ...overrides,
  });

  it('GET /api/v1/product-manager/discovery - should search discovered products feed', async () => {
    const res = await request(app)
      .get('/api/v1/product-manager/discovery?keyword=Sony')
      .set('Authorization', `Bearer ${pmToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeInstanceOf(Array);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].title).toContain('Sony');
  });

  it('GET /api/v1/product-manager/discovery/:externalId - should get discovered item details', async () => {
    const res = await request(app)
      .get('/api/v1/product-manager/discovery/DISC-AMZ-001')
      .set('Authorization', `Bearer ${pmToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.externalId).toBe('DISC-AMZ-001');
    expect(res.body.data.merchantSlug).toBe('amazon');
    expect(res.body.data.discountPercentage).toBeGreaterThan(0);
  });

  it('POST /api/v1/product-manager/discovery/import - should import discovered product into catalog', async () => {
    const res = await request(app)
      .post('/api/v1/product-manager/discovery/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ externalId: 'DISC-AMZ-001' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.product).toBeDefined();
    expect(res.body.data.offer).toBeDefined();
    expect(res.body.data.product.name).toContain('Sony');

    // Duplicate import attempt must fail
    const duplicateRes = await request(app)
      .post('/api/v1/product-manager/discovery/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ externalId: 'DISC-AMZ-001' });

    expect(duplicateRes.status).toBe(409);
    expect(duplicateRes.body.success).toBe(false);
    expect(duplicateRes.body.message).toContain('already been imported');
  });

  it('Production Isolation - should NOT return mock data when in production without explicit flag', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalEnableMock = process.env.ENABLE_MOCK_DISCOVERY;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_MOCK_DISCOVERY;

      // In production without ENABLE_MOCK_DISCOVERY=true, search returns empty list
      const searchRes = await request(app)
        .get('/api/v1/product-manager/discovery?keyword=Sony')
        .set('Authorization', `Bearer ${pmToken}`);

      expect(searchRes.status).toBe(200);
      expect(searchRes.body.data).toEqual([]); // Zero mock items served

      // Querying by ID returns 404 Not Found
      const getRes = await request(app)
        .get('/api/v1/product-manager/discovery/DISC-AMZ-001')
        .set('Authorization', `Bearer ${pmToken}`);

      expect(getRes.status).toBe(404);
      expect(getRes.body.message).toContain('not found');
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
      if (originalEnableMock !== undefined) {
        process.env.ENABLE_MOCK_DISCOVERY = originalEnableMock;
      } else {
        delete process.env.ENABLE_MOCK_DISCOVERY;
      }
    }
  });

  it('Demo Product Safety - imported demo products always start in DRAFT and cannot be auto-published', async () => {
    const res = await request(app)
      .post('/api/v1/product-manager/discovery/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ externalId: 'DISC-FLP-002' });

    expect(res.status).toBe(201);
    expect(res.body.data.product.status).toBe('DRAFT');
    expect(res.body.data.offer.status).toBe('DRAFT');

    // Customer catalog search should NOT expose this freshly imported product
    const publicRes = await request(app)
      .get('/api/v1/customer/products?search=iPhone');

    // If any items are returned, verify the freshly imported draft product is not amongst published items
    const matches = (publicRes.body.data?.items || []).filter(
      (item: any) => item.id === res.body.data.product.id
    );
    expect(matches).toHaveLength(0);
  });

  describe('Phase 2 Discovery Import Safety & Duplicate Detection', () => {
    it('should resolve known active merchant via alias/name and import strictly as DRAFT', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'KNOWN-AMZ-ALIAS',
          merchantSlug: '',
          merchantName: 'Amazon.in',
          category: 'Audio',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'KNOWN-AMZ-ALIAS' });

      expect(res.status).toBe(201);
      expect(res.body.data.product.status).toBe('DRAFT');
      expect(res.body.data.offer.status).toBe('DRAFT');
      expect(res.body.data.offer.merchantId).toBe('merch-amazon');
    });

    it('should reject/skip unknown merchant without falling back to Amazon or creating a merchant', async () => {
      const initialMerchantCount = testStore.merchants.length;

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'UNKNOWN-MERCH-1',
          merchantSlug: 'randomstore',
          merchantName: 'Random Unverified Store',
          productUrl: 'https://www.randomstore.in/product/123',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'UNKNOWN-MERCH-1' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('verified merchant');
      expect(testStore.merchants.length).toBe(initialMerchantCount);
      expect(testStore.products).toHaveLength(0);
    });

    it('should reject/skip inactive merchant', async () => {
      testStore.merchants.push({
        id: 'merch-croma',
        name: 'Croma',
        slug: 'croma',
        websiteUrl: 'https://www.croma.com',
        affiliateNetwork: 'CUELINKS',
        isActive: false,
      });

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'INACTIVE-MERCH-1',
          merchantSlug: 'croma',
          merchantName: 'Croma',
          productUrl: 'https://www.croma.com/apple-airpods/p/123',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'INACTIVE-MERCH-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('unavailable or inactive');
      expect(testStore.products).toHaveLength(0);
    });

    it('should reject unknown or inactive category without falling back to categories[0]', async () => {
      const initialCategoryCount = testStore.categories.length;

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'UNKNOWN-CAT-1',
          category: 'Automotive Industrial Parts',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'UNKNOWN-CAT-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('category');
      expect(testStore.categories.length).toBe(initialCategoryCount);
      expect(testStore.products).toHaveLength(0);

      // Inactive category test
      testStore.categories.push({
        id: 'cat-inactive',
        name: 'Fashion',
        slug: 'fashion',
        isActive: false,
      });

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'INACTIVE-CAT-1',
          category: 'Fashion',
        })
      );

      const inactiveRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'INACTIVE-CAT-1' });

      expect(inactiveRes.status).toBe(400);
      expect(testStore.products).toHaveLength(0);
    });

    it('should reject missing, HTTP, unsafe, or placeholder image URLs', async () => {
      const badImages = [
        undefined,
        '',
        'http://m.media-amazon.com/images/I/test.jpg',
        'javascript:alert(1)',
        'https://via.placeholder.com/600x600',
      ];

      for (const badImage of badImages) {
        vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
          makeItem({
            externalId: `BAD-IMG-${String(badImage)}`,
            imageUrl: badImage,
          })
        );

        const res = await request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: `BAD-IMG-${String(badImage)}` });

        expect(res.status).toBe(400);
      }

      expect(testStore.products).toHaveLength(0);
    });

    it('should reject unsafe protocols and Google Shopping wrapper merchant URLs', async () => {
      const badUrls = [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'file:///etc/passwd',
        'https://www.google.co.in/shopping/product/123456',
        'https://shopping.google.com/product/999',
      ];

      for (const badUrl of badUrls) {
        vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
          makeItem({
            externalId: `BAD-URL-${badUrl.slice(0, 10)}`,
            productUrl: badUrl,
          })
        );

        const res = await request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: `BAD-URL-${badUrl.slice(0, 10)}` });

        expect(res.status).toBe(400);
      }

      expect(testStore.offers).toHaveLength(0);
    });

    it('should prevent duplicate offers when canonical merchant URL already exists', async () => {
      // First import succeeds
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'DUP-URL-1',
          productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
        })
      );

      const firstRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'DUP-URL-1' });
      expect(firstRes.status).toBe(201);

      // Second import with different externalId and tracking query params resolves to same canonical URL
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'DUP-URL-2',
          productUrl: 'https://amazon.in/dp/B0CHWRXH8B/?utm_source=google&srsltid=abc123',
        })
      );

      const dupRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'DUP-URL-2' });

      expect(dupRes.status).toBe(409);
      expect(dupRes.body.message).toContain('canonical merchant URL already exists');
      expect(testStore.offers).toHaveLength(1);
    });

    it('should attach offer to existing Product on confident canonical match without duplicating Product', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'MULTI-AMZ-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
        })
      );

      const firstRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'MULTI-AMZ-1' });
      expect(firstRes.status).toBe(201);

      // Import from Flipkart for the exact same canonical product
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'MULTI-FLP-1',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
          sellingPrice: 18499,
          productUrl: 'https://www.flipkart.com/apple-airpods-pro-2/p/itm123',
        })
      );

      const secondRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'MULTI-FLP-1' });

      expect(secondRes.status).toBe(201);
      expect(secondRes.body.data.product.id).toBe(firstRes.body.data.product.id);
      expect(secondRes.body.data.product.status).toBe('DRAFT');
      expect(secondRes.body.data.offer.status).toBe('DRAFT');
      expect(testStore.products).toHaveLength(1);
      expect(testStore.offers).toHaveLength(2);
    });
  });

  describe('Phase 2.2 Merchant Domain Ownership Enforcement', () => {
    it('should allow Amazon merchant with amazon.in URL', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-AMZ-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-AMZ-1' });

      expect(res.status).toBe(201);
      expect(res.body.data.offer.merchantId).toBe('merch-amazon');
    });

    it('should allow Flipkart merchant with flipkart.com subdomain URL', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-FLP-1',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
          productUrl: 'https://dl.flipkart.com/s/apple-airpods-pro-2/p/itm123',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-FLP-1' });

      expect(res.status).toBe(201);
      expect(res.body.data.offer.merchantId).toBe('merch-flipkart');
    });

    it('should allow Myntra, Ajio, Tata CLiQ, and Croma only with their respective verified domains', async () => {
      const supportedMerchants = [
        { id: 'merch-myntra', slug: 'myntra', name: 'Myntra', url: 'https://www.myntra.com/watches/sony/123/buy', ext: 'OWN-MYN-1' },
        { id: 'merch-ajio', slug: 'ajio', name: 'Ajio', url: 'https://www.ajio.com/sony-watch/p/456', ext: 'OWN-AJI-1' },
        { id: 'merch-tatacliq', slug: 'tatacliq', name: 'Tata CLiQ', url: 'https://www.tatacliq.com/sony-audio/p-mp000001', ext: 'OWN-TAT-1' },
        { id: 'merch-croma', slug: 'croma', name: 'Croma', url: 'https://www.croma.com/sony-audio/p/789', ext: 'OWN-CRO-1' },
      ];

      for (const m of supportedMerchants) {
        testStore.merchants.push({
          id: m.id,
          name: m.name,
          slug: m.slug,
          logoUrl: null,
          websiteUrl: m.url,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
          makeItem({
            externalId: m.ext,
            merchantSlug: m.slug,
            merchantName: m.name,
            productUrl: m.url,
            title: `${m.name} Test Product ${m.ext}`,
          })
        );

        const res = await request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: m.ext });

        expect(res.status).toBe(201);
        expect(res.body.data.offer.merchantId).toBe(m.id);
      }
    });

    it('should reject Amazon merchant with flipkart.com URL', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-MISMATCH-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://www.flipkart.com/apple-airpods-pro-2/p/itm123',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-MISMATCH-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('not an authorized domain for merchant "amazon"');
      expect(testStore.products).toHaveLength(0);
      expect(testStore.offers).toHaveLength(0);
    });

    it('should reject Flipkart merchant with amazon.in URL', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-MISMATCH-2',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
          productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-MISMATCH-2' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('not an authorized domain for merchant "flipkart"');
      expect(testStore.products).toHaveLength(0);
      expect(testStore.offers).toHaveLength(0);
    });

    it('should reject deceptive lookalike domain amazon.in.fake-example.com for Amazon merchant', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-DECEPTIVE-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://amazon.in.fake-example.com/dp/B0CHWRXH8B',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-DECEPTIVE-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('not an authorized domain for merchant "amazon"');
      expect(testStore.products).toHaveLength(0);
      expect(testStore.offers).toHaveLength(0);
    });

    it('should reject URL shortener bit.ly and third-party redirectors', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-SHORTENER-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://bit.ly/3fakeOffer',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-SHORTENER-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('not an authorized domain for merchant "amazon"');
      expect(testStore.products).toHaveLength(0);
    });

    it('should reject Google Shopping and Google redirect URLs', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-GOOG-1',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://www.google.com/shopping/product/123456',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-GOOG-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('Google Shopping');
      expect(testStore.products).toHaveLength(0);
    });

    it('should reject missing or unknown merchant metadata even if productUrl is valid amazon.in', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OWN-NOMERCH-1',
          merchantSlug: '',
          merchantName: '',
          productUrl: 'https://www.amazon.in/dp/B0CHWRXH8B',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OWN-NOMERCH-1' });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('verified merchant');
      expect(testStore.products).toHaveLength(0);
    });
  });

  describe('Phase 2.2 Duplicate Scale, Concurrency, Variant Isolation & Rollback', () => {
    it('should detect duplicate canonical URL even when merchant has >1,000 existing offers', async () => {
      const oldestCreatedAt = new Date('2025-01-01T00:00:00.000Z');
      testStore.offers.push({
        id: 'offer-oldest-target',
        productId: 'prod-existing-old',
        merchantId: 'merch-amazon',
        sellingPrice: 18999,
        originalPrice: 24900,
        discountPercent: 24,
        stockStatus: 'IN_STOCK',
        originalUrl: 'https://www.amazon.in/dp/B0OLDER101',
        affiliateStatus: 'PENDING_CONVERSION',
        affiliateUrl: null,
        affiliateNetwork: null,
        affiliateError: null,
        isAffiliated: false,
        status: 'PUBLISHED',
        createdBy: 'pm-1',
        createdAt: oldestCreatedAt,
        updatedAt: oldestCreatedAt,
      });

      // Seed 1,100 newer Amazon offers so target sits past a 1,000-row cap
      for (let i = 0; i < 1100; i++) {
        const ts = new Date(oldestCreatedAt.getTime() + (i + 1) * 1000);
        testStore.offers.push({
          id: `offer-seed-${i}`,
          productId: `prod-seed-${i}`,
          merchantId: 'merch-amazon',
          sellingPrice: 1000 + i,
          originalPrice: 2000 + i,
          discountPercent: 50,
          stockStatus: 'IN_STOCK',
          originalUrl: `https://www.amazon.in/dp/B0SED${String(i).padStart(5, '0')}`,
          affiliateStatus: 'NOT_AFFILIATED',
          affiliateUrl: null,
          affiliateNetwork: null,
          affiliateError: null,
          isAffiliated: false,
          status: 'PUBLISHED',
          createdBy: 'pm-1',
          createdAt: ts,
          updatedAt: ts,
        });
      }

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'OVER-1000-DUP',
          productUrl: 'https://amazon.in/dp/B0OLDER101/?utm_source=serpapi&tag=foo',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'OVER-1000-DUP' });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('canonical merchant URL already exists');
      expect(testStore.offers).toHaveLength(1101);
      expect(testStore.products).toHaveLength(0);
    });

    it('should keep distinct storage and colour variants as separate Product records', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'VAR-128-BLK',
          title: 'Apple iPhone 15 (128GB, Black)',
          brand: 'Apple',
          merchantSlug: 'amazon',
          merchantName: 'Amazon India',
          productUrl: 'https://www.amazon.in/dp/B0CHX1W1XY',
          specifications: { storage: '128GB', color: 'Black' },
        })
      );

      const res1 = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'VAR-128-BLK' });
      expect(res1.status).toBe(201);

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'VAR-256-BLU',
          title: 'Apple iPhone 15 (256GB, Blue)',
          brand: 'Apple',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
          productUrl: 'https://www.flipkart.com/apple-iphone-15-blue-256-gb/p/itmvar256',
          specifications: { storage: '256GB', color: 'Blue' },
        })
      );

      const res2 = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'VAR-256-BLU' });
      expect(res2.status).toBe(201);

      // Different storage/color specs must NOT merge even if title starts similarly
      expect(res2.body.data.product.id).not.toBe(res1.body.data.product.id);
      expect(testStore.products).toHaveLength(2);
      expect(testStore.offers).toHaveLength(2);
    });

    it('should protect concurrent imports for the same externalId cleanly', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockImplementation(async (extId) =>
        makeItem({
          externalId: extId,
          productUrl: 'https://www.amazon.in/dp/B0CONCEXT1',
        })
      );

      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: 'CONC-EXT-1' }),
        request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: 'CONC-EXT-1' }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(testStore.products).toHaveLength(1);
      expect(testStore.offers).toHaveLength(1);
      expect(testStore.discoveredProducts).toHaveLength(1);
    });

    it('should protect concurrent imports with different externalIds for the same canonical merchant URL', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockImplementation(async (extId) =>
        makeItem({
          externalId: extId,
          productUrl:
            extId === 'CONC-URL-1'
              ? 'https://www.amazon.in/dp/B0CONCURL1'
              : 'https://amazon.in/dp/B0CONCURL1/?utm_source=google',
        })
      );

      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: 'CONC-URL-1' }),
        request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: 'CONC-URL-2' }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(testStore.products).toHaveLength(1);
      expect(testStore.offers).toHaveLength(1);
      expect(testStore.discoveredProducts).toHaveLength(1);
    });

    it('should fail safely without creating orphan records when distributed lock cannot be acquired', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'LOCK-BUSY-1',
          productUrl: 'https://www.amazon.in/dp/B0LOCKBSY1',
        })
      );
      vi.spyOn(distributedLock, 'acquireLock').mockResolvedValueOnce({
        acquired: false,
        token: null,
        ttlSeconds: 60,
        resourceKey: 'discovery:import:ext:merch-amazon:LOCK-BUSY-1',
      });

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'LOCK-BUSY-1' });

      expect(res.status).toBe(409);
      expect(res.body.message).toContain('already in progress');
      expect(testStore.products).toHaveLength(0);
      expect(testStore.offers).toHaveLength(0);
      expect(testStore.discoveredProducts).toHaveLength(0);
    });

    it('should fail closed (503) in production when Redis distributed lock backend is unavailable', async () => {
      const originalNodeEnv = process.env.NODE_ENV;
      const originalEnableMock = process.env.ENABLE_MOCK_DISCOVERY;
      const originalRedisUrl = process.env.REDIS_URL;
      try {
        process.env.NODE_ENV = 'production';
        process.env.ENABLE_MOCK_DISCOVERY = 'true';
        process.env.REDIS_URL = '';
        await closeRedisConnection();

        vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
          makeItem({
            externalId: 'PROD-NOREDIS-1',
            productUrl: 'https://www.amazon.in/dp/B0PRODNOR1',
          })
        );

        const res = await request(app)
          .post('/api/v1/product-manager/discovery/import')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({ externalId: 'PROD-NOREDIS-1' });

        expect(res.status).toBe(503);
        expect(res.body.message).toContain('Distributed lock service (Redis) is required in production');
        expect(testStore.products).toHaveLength(0);
        expect(testStore.offers).toHaveLength(0);
      } finally {
        process.env.NODE_ENV = originalNodeEnv;
        if (originalEnableMock === undefined) {
          delete process.env.ENABLE_MOCK_DISCOVERY;
        } else {
          process.env.ENABLE_MOCK_DISCOVERY = originalEnableMock;
        }
        if (originalRedisUrl === undefined) {
          delete process.env.REDIS_URL;
        } else {
          process.env.REDIS_URL = originalRedisUrl;
        }
        await closeRedisConnection();
      }
    });

    it('should roll back Product and Offer cleanly if transaction fails mid-import and release locks', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'ROLLBACK-MID-1',
          productUrl: 'https://www.amazon.in/dp/B0ROLLBCK1',
        })
      );

      const releaseSpy = vi.spyOn(distributedLock, 'releaseLock');
      const mockPrisma = (globalThis as any).currentMockPrisma;
      vi.spyOn(mockPrisma.discoveredProduct, 'create').mockRejectedValueOnce(
        Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'ROLLBACK-MID-1' });

      expect(res.status).toBe(409);
      expect(testStore.products).toHaveLength(0);
      expect(testStore.offers).toHaveLength(0);
      expect(testStore.discoveredProducts).toHaveLength(0);
      expect(releaseSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('Phase 2.5.2 Cross-Path Canonical Identity & Duplicate Protection', () => {
    it('should reject discovery import (409) when matching canonical identity was already created manually via /offers', async () => {
      const prodRes = await request(app)
        .post('/api/v1/product-manager/products')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          name: 'Sony WH-1000XM5 Headphones',
          categoryId: 'cat-electronics',
          mainImage: 'https://example.com/sony-xm5.jpg',
          brand: 'Sony',
        });
      expect(prodRes.status).toBe(201);

      const manualOfferRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: prodRes.body.data.id,
          merchantId: 'merch-amazon',
          title: 'Manual Sony Deal',
          originalPrice: 29990,
          sellingPrice: 24990,
          originalUrl: 'https://www.amazon.in/Sony-Headphones/dp/B0CROSS001?tag=manual',
        });
      expect(manualOfferRes.status).toBe(201);

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'DISC-CROSS-DUP',
          title: 'Sony WH-1000XM5 Headphones',
          brand: 'Sony',
          productUrl: 'https://amazon.in/gp/product/B0CROSS001?utm_source=serpapi',
        })
      );

      const importRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'DISC-CROSS-DUP' });

      expect(importRes.status).toBe(409);
      expect(importRes.body.message).toContain('canonical merchant URL already exists');
      expect(testStore.offers).toHaveLength(1);
    });

    it('should reject manual offer creation (409) when matching canonical identity was already imported via discovery', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'DISC-FIRST-1',
          title: 'Bose QuietComfort Ultra',
          brand: 'Bose',
          productUrl: 'https://www.flipkart.com/bose-qc-ultra/p/itm99887766?pid=HEADBOSE01&utm_medium=cpc',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
        })
      );

      const importRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'DISC-FIRST-1' });
      expect(importRes.status).toBe(201);

      const manualRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: importRes.body.data.product.id,
          merchantId: 'merch-flipkart',
          title: 'Manual Duplicate Flipkart Bose',
          originalPrice: 35900,
          sellingPrice: 29900,
          originalUrl: 'https://flipkart.com/different-title/p/itm99887766?pid=HEADBOSE01&otracker=hp',
        });

      expect(manualRes.status).toBe(409);
      expect(testStore.offers).toHaveLength(1);
    });

    it('should allow discovery import on a different merchant (201) and different Flipkart pid variant (201)', async () => {
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById')
        .mockResolvedValueOnce(
          makeItem({
            externalId: 'MULTI-MERCH-AMZ',
            title: 'OnePlus 12R 5G (128GB, Blue)',
            brand: 'OnePlus',
            merchantSlug: 'amazon',
            merchantName: 'Amazon India',
            productUrl: 'https://www.amazon.in/dp/B01PLUS12R',
          })
        )
        .mockResolvedValueOnce(
          makeItem({
            externalId: 'MULTI-MERCH-FK1',
            title: 'OnePlus 12R 5G (128GB, Blue)',
            brand: 'OnePlus',
            merchantSlug: 'flipkart',
            merchantName: 'Flipkart',
            productUrl: 'https://www.flipkart.com/oneplus-12r/p/itmoplus12r?pid=MOB128BLU',
          })
        )
        .mockResolvedValueOnce(
          makeItem({
            externalId: 'MULTI-MERCH-FK2',
            title: 'OnePlus 12R 5G (256GB, Iron Gray)',
            brand: 'OnePlus',
            merchantSlug: 'flipkart',
            merchantName: 'Flipkart',
            productUrl: 'https://www.flipkart.com/oneplus-12r/p/itmoplus12r?pid=MOB256GRY',
          })
        );

      const r1 = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'MULTI-MERCH-AMZ' });
      expect(r1.status).toBe(201);

      const r2 = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'MULTI-MERCH-FK1' });
      expect(r2.status).toBe(201);

      const r3 = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'MULTI-MERCH-FK2' });
      expect(r3.status).toBe(201);

      expect(testStore.offers).toHaveLength(3);
    });

    it('should acquire shared offer:canonical lock and preserve originalUrl when affiliate conversion fails during discovery import', async () => {
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockRejectedValueOnce(
        new Error('Cuelinks timeout')
      );
      const acquireSpy = vi.spyOn(distributedLock, 'acquireLock');

      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'AFF-FAIL-PRESERVE',
          productUrl: 'https://www.amazon.in/dp/B0AFFFAIL1?tag=test',
        })
      );

      const res = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'AFF-FAIL-PRESERVE' });

      expect(res.status).toBe(201);
      expect(res.body.data.offer.originalUrl).toBe('https://www.amazon.in/dp/B0AFFFAIL1?tag=test');
      expect(res.body.data.offer.conversionStatus).toBe('FAILED');
      expect(res.body.data.offer.isAffiliated).toBe(false);
      expect(res.body.data.offer.affiliateUrl).toBeNull();
      expect(acquireSpy.mock.calls.map((c) => c[0])).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^discovery:import:ext:merch-amazon:/),
          expect.stringMatching(/^offer:canonical:merch-amazon:/),
        ])
      );
    });
  });

  describe('Phase 2.5.4 Discovery Canonical Identity Persistence Parity', () => {
    it('discovery import persists the exact same canonicalKey and canonicalUrl as manual Offer creation', async () => {
      const discoveryUrl = 'https://www.amazon.in/gp/product/B0PARITY01?utm_source=serpapi&tag=disc';
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'PARITY-DISC-01',
          title: 'Parity Comparison Headphones',
          brand: 'Sony',
          productUrl: discoveryUrl,
        })
      );

      const discRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'PARITY-DISC-01' });
      expect(discRes.status).toBe(201);

      const discOffer = discRes.body.data.offer;
      expect(discOffer.originalUrl).toBe(discoveryUrl);
      expect(discOffer.canonicalKey).toBe('amazon:asin:B0PARITY01');
      expect(discOffer.canonicalUrl).toBe('https://www.amazon.in/dp/B0PARITY01');

      // Manual creation for a different item via /offers produces the same canonical format
      const manualUrl = 'https://amazon.in/Some-Slug/dp/B0PARITY02?ref_=nav';
      const manRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: discRes.body.data.product.id,
          merchantId: 'merch-amazon',
          title: 'Parity Manual Offer',
          originalPrice: 20000,
          sellingPrice: 18000,
          originalUrl: manualUrl,
        });
      expect(manRes.status).toBe(201);
      expect(manRes.body.data.canonicalKey).toBe('amazon:asin:B0PARITY02');
      expect(manRes.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0PARITY02');

      // Cross-check Flipkart discovery import preserves pid distinction in persisted canonicalKey
      vi.spyOn(MockProductDiscoveryProvider.prototype, 'getDiscoveredById').mockResolvedValueOnce(
        makeItem({
          externalId: 'PARITY-FK-01',
          title: 'Parity Flipkart Device',
          merchantSlug: 'flipkart',
          merchantName: 'Flipkart',
          productUrl: 'https://www.flipkart.com/device/p/itmpar0001?pid=FKVAR99&otracker=search',
        })
      );
      const fkDiscRes = await request(app)
        .post('/api/v1/product-manager/discovery/import')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ externalId: 'PARITY-FK-01' });
      expect(fkDiscRes.status).toBe(201);
      expect(fkDiscRes.body.data.offer.canonicalKey).toBe('flipkart:item:itmpar0001:pid:FKVAR99');
      expect(fkDiscRes.body.data.offer.canonicalUrl).toBe('https://www.flipkart.com/p/itmpar0001?pid=FKVAR99');
    });
  });
});

