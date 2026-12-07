import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { setupTestEnvironment } from './testHelper.js';
import { cuelinksClient } from '../src/infra/integrations/cuelinks/cuelinksClient.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';
import { distributedLock } from '../src/infra/lock/distributedLock.js';

let app: any;
let pmToken: string;
let custToken: string;
let adminToken: string;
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

describe('Product Manager Offer Management Module', () => {
  let createdProductId: string;

  beforeEach(async () => {
    const env = await setupTestEnvironment();
    testStore = env.store;
    pmToken = env.productManagerToken;
    custToken = env.customerToken;
    adminToken = env.superAdminToken;
    app = createApp();

    // Create a product to attach offers to
    const prodRes = await request(app)
      .post('/api/v1/product-manager/products')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        name: 'Apple MacBook Air 13 M3',
        categoryId: 'cat-electronics',
        mainImage: 'https://example.com/macbook.jpg',
        brand: 'Apple',
      });

    createdProductId = prodRes.body.data.id;

    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
    vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockImplementation(async (rawUrl) => ({
      originalUrl: rawUrl,
      affiliateUrl: `https://linksredirect.com/?cid=mock&url=${encodeURIComponent(rawUrl)}`,
      affiliated: true,
      conversionStatus: 'CONVERTED',
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST /api/v1/product-manager/offers - should create an offer in DRAFT status and auto-calculate discount', async () => {
    const res = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'MacBook Air M3 Amazon Deal',
        originalPrice: 114900,
        sellingPrice: 99990,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0CX234567',
        couponCode: 'SAVE15000',
        availability: 'IN_STOCK',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBeDefined();
    expect(res.body.data.title).toBe('MacBook Air M3 Amazon Deal');
    expect(res.body.data.status).toBe('DRAFT');
    expect(res.body.data.originalPrice).toBe(114900);
    expect(res.body.data.sellingPrice).toBe(99990);
    expect(res.body.data.discountPercentage).toBeCloseTo(12.98, 1);
    expect(res.body.data.affiliateUrl).toBeDefined();
    expect(res.body.data.affiliateUrl).toContain('linksredirect.com');
  });

  it('POST /api/v1/product-manager/offers - should reject invalid pricing where selling > original', async () => {
    const res = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Invalid High Price Deal',
        originalPrice: 1000,
        sellingPrice: 1500,
        originalUrl: 'https://www.amazon.in/dp/B0CX999999',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('Selling price cannot be greater than original price');
  });

  it('GET /api/v1/product-manager/offers - should list offers with filters and pagination', async () => {
    // Create an offer first
    await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Offer Listing Test',
        originalPrice: 2000,
        sellingPrice: 1500,
        originalUrl: 'https://www.amazon.in/dp/B0CX111111',
      });

    const res = await request(app)
      .get('/api/v1/product-manager/offers?page=1&limit=10&merchantId=merch-amazon')
      .set('Authorization', `Bearer ${pmToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toBeInstanceOf(Array);
    expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.pagination).toBeDefined();
  });

  it('GET /api/v1/product-manager/offers/:id - should get offer details', async () => {
    const createRes = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Single Offer Details Test',
        originalPrice: 5000,
        sellingPrice: 4000,
        originalUrl: 'https://www.amazon.in/dp/B0CX222222',
      });

    const offerId = createRes.body.data.id;

    const res = await request(app)
      .get(`/api/v1/product-manager/offers/${offerId}`)
      .set('Authorization', `Bearer ${pmToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe(offerId);
    expect(res.body.data.title).toBe('Single Offer Details Test');
  });

  it('PATCH /api/v1/product-manager/offers/:id - should update offer price and recalculate discount', async () => {
    const createRes = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Price Update Offer Test',
        originalPrice: 10000,
        sellingPrice: 8000,
        originalUrl: 'https://www.amazon.in/dp/B0CX333333',
      });

    const offerId = createRes.body.data.id;

    const updateRes = await request(app)
      .patch(`/api/v1/product-manager/offers/${offerId}`)
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        sellingPrice: 7000,
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.success).toBe(true);
    expect(updateRes.body.data.sellingPrice).toBe(7000);
    expect(updateRes.body.data.discountPercentage).toBe(30);
  });

  it('PATCH /api/v1/product-manager/offers/:id/submit-approval - should transition offer to PENDING_APPROVAL', async () => {
    const createRes = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Submit Approval Test',
        originalPrice: 8000,
        sellingPrice: 6000,
        originalUrl: 'https://www.amazon.in/dp/B0CX444444',
      });

    const offerId = createRes.body.data.id;

    const submitRes = await request(app)
      .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.success).toBe(true);
    expect(submitRes.body.data.status).toBe('PENDING_APPROVAL');
  });

  it('PATCH /api/v1/product-manager/offers/:id/status - should allow PM to pause or expire offer', async () => {
    const createRes = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Status Transition Test',
        originalPrice: 4000,
        sellingPrice: 3000,
        originalUrl: 'https://www.amazon.in/dp/B0CX555555',
      });

    const offerId = createRes.body.data.id;

    const pauseRes = await request(app)
      .patch(`/api/v1/product-manager/offers/${offerId}/status`)
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ status: 'PAUSED' });

    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.success).toBe(true);
    expect(pauseRes.body.data.status).toBe('PAUSED');
  });

  it('PATCH /api/v1/product-manager/offers/:id/status - should REJECT direct publishing by Product Manager', async () => {
    const createRes = await request(app)
      .post('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Direct Publish Block Test',
        originalPrice: 4000,
        sellingPrice: 3000,
        originalUrl: 'https://www.amazon.in/dp/B0CX666666',
      });

    const offerId = createRes.body.data.id;

    const publishRes = await request(app)
      .patch(`/api/v1/product-manager/offers/${offerId}/status`)
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ status: 'PUBLISHED' });

    // Zod validation blocks non-PAUSED/EXPIRED statuses for this endpoint
    expect(publishRes.status).toBe(400);
    expect(publishRes.body.success).toBe(false);
  });

  it('RBAC - should reject unauthenticated requests to offers', async () => {
    const res = await request(app).get('/api/v1/product-manager/offers');
    expect(res.status).toBe(401);
  });

  it('RBAC - should reject customer access to product manager offers', async () => {
    const res = await request(app)
      .get('/api/v1/product-manager/offers')
      .set('Authorization', `Bearer ${custToken}`);

    expect(res.status).toBe(403);
  });

  describe('Phase 2.5.2 Manual Offer Creation & Update Canonical Identity Protection', () => {
    it('POST /api/v1/product-manager/offers - creates offer for valid confirmed product URL', async () => {
      const acquireSpy = vi.spyOn(distributedLock, 'acquireLock');
      const renewSpy = vi.spyOn(distributedLock, 'renewLock');
      const releaseSpy = vi.spyOn(distributedLock, 'releaseLock');

      const res = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'MacBook Air M3 Canonical Offer',
          originalPrice: 114900,
          sellingPrice: 99990,
          originalUrl: 'https://www.amazon.in/Apple-MacBook-Air-13-inch/dp/B0CX999001?tag=abc',
        });

      expect(res.status).toBe(201);
      expect(acquireSpy).toHaveBeenCalledTimes(1);
      expect(acquireSpy.mock.calls[0][0]).toMatch(/^offer:canonical:merch-amazon:/);
      expect(renewSpy).toHaveBeenCalledTimes(1);
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });

    it('POST /api/v1/product-manager/offers - rejects duplicate URL differing only in tracking parameters (409)', async () => {
      const first = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'MacBook Amazon Offer 1',
          originalPrice: 114900,
          sellingPrice: 99990,
          originalUrl: 'https://www.amazon.in/dp/B0CXDUP001?utm_source=meta&tag=asli-21',
        });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'MacBook Amazon Offer Duplicate Tracking',
          originalPrice: 114900,
          sellingPrice: 98990,
          originalUrl: 'https://www.amazon.in/dp/B0CXDUP001?ref=pd_sl_123&gclid=abc999',
        });

      expect(second.status).toBe(409);
      expect(second.body.success).toBe(false);
    });

    it('POST /api/v1/product-manager/offers - rejects duplicate Amazon URL with different URL format (/gp/product/ vs /dp/) (409)', async () => {
      const first = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Amazon GP Format Offer',
          originalPrice: 114900,
          sellingPrice: 99990,
          originalUrl: 'https://www.amazon.in/gp/product/B0CXFMT001/ref=ox_sc_act_title_1',
        });
      expect(first.status).toBe(201);

      const second = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Amazon DP Format Duplicate',
          originalPrice: 114900,
          sellingPrice: 97990,
          originalUrl: 'https://amazon.in/Apple-MacBook-Air/dp/B0CXFMT001',
        });

      expect(second.status).toBe(409);
    });

    it('POST /api/v1/product-manager/offers - allows Flipkart URLs with same item ID when pid differs, and distinguishes pid present vs absent', async () => {
      const resPidA = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart 128GB Variant',
          originalPrice: 79900,
          sellingPrice: 69900,
          originalUrl: 'https://www.flipkart.com/apple-iphone-15/p/itm1234567890?pid=MOB128BLK',
        });
      expect(resPidA.status).toBe(201);

      const resPidB = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart 256GB Variant',
          originalPrice: 89900,
          sellingPrice: 79900,
          originalUrl: 'https://www.flipkart.com/apple-iphone-15/p/itm1234567890?pid=MOB256BLU',
        });
      expect(resPidB.status).toBe(201);

      const resNoPid = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart No-PID Canonical',
          originalPrice: 79900,
          sellingPrice: 68900,
          originalUrl: 'https://www.flipkart.com/apple-iphone-15/p/itm1234567890?marketplace=FLIPKART&ppt=hp',
        });
      expect(resNoPid.status).toBe(201);

      const resDupNoPid = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart Duplicate No-PID',
          originalPrice: 79900,
          sellingPrice: 67900,
          originalUrl: 'https://www.flipkart.com/other-seo-slug/p/itm1234567890?otracker=search',
        });
      expect(resDupNoPid.status).toBe(409);
    });

    it('POST /api/v1/product-manager/offers - rejects cross-merchant URLs (400)', async () => {
      const res = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Wrong Domain For Amazon',
          originalPrice: 50000,
          sellingPrice: 45000,
          originalUrl: 'https://www.flipkart.com/apple-macbook/p/itm99887766',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('POST /api/v1/product-manager/offers - rejects category, search, homepage, promo, and unrecognized fallback URLs (400)', async () => {
      const badUrls = [
        'https://www.amazon.in/',
        'https://www.amazon.in/s?k=macbook+air',
        'https://www.amazon.in/gp/bestsellers/electronics',
        'https://www.amazon.in/deals?ref=nav_cs_gb',
        'https://www.amazon.in/some-unrecognized-custom-landing-article',
      ];

      for (const badUrl of badUrls) {
        const res = await request(app)
          .post('/api/v1/product-manager/offers')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({
            productId: createdProductId,
            merchantId: 'merch-amazon',
            title: 'Invalid Non-Product URL',
            originalPrice: 50000,
            sellingPrice: 45000,
            originalUrl: badUrl,
          });

        expect(res.status).toBe(400);
      }
    });

    it('POST /api/v1/product-manager/offers - handles concurrent duplicate creation cleanly with lock protection', async () => {
      const [resA, resB] = await Promise.all([
        request(app)
          .post('/api/v1/product-manager/offers')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({
            productId: createdProductId,
            merchantId: 'merch-amazon',
            title: 'Concurrent Manual Offer A',
            originalPrice: 50000,
            sellingPrice: 42000,
            originalUrl: 'https://www.amazon.in/dp/B0CXCONC01?tag=one',
          }),
        request(app)
          .post('/api/v1/product-manager/offers')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({
            productId: createdProductId,
            merchantId: 'merch-amazon',
            title: 'Concurrent Manual Offer B',
            originalPrice: 50000,
            sellingPrice: 41000,
            originalUrl: 'https://www.amazon.in/gp/product/B0CXCONC01?tag=two',
          }),
      ]);

      expect([resA.status, resB.status].sort()).toEqual([201, 409]);
      expect(testStore.offers).toHaveLength(1);
    });

    it('PATCH /api/v1/product-manager/offers/:id - updates URL to another valid product URL and detects collision with existing offer (409)', async () => {
      const offer1 = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Offer One',
          originalPrice: 20000,
          sellingPrice: 15000,
          originalUrl: 'https://www.amazon.in/dp/B0CXUPD001',
        });
      const offer2 = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Offer Two',
          originalPrice: 25000,
          sellingPrice: 20000,
          originalUrl: 'https://www.amazon.in/dp/B0CXUPD002',
        });
      expect(offer1.status).toBe(201);
      expect(offer2.status).toBe(201);

      const collideRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offer2.body.data.id}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          originalUrl: 'https://www.amazon.in/gp/product/B0CXUPD001?tag=collide',
        });
      expect(collideRes.status).toBe(409);

      const validMoveRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offer2.body.data.id}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          originalUrl: 'https://www.amazon.in/dp/B0CXUPD003',
        });
      expect(validMoveRes.status).toBe(200);
      expect(validMoveRes.body.data.originalUrl).toBe('https://www.amazon.in/dp/B0CXUPD003');
    });

    it('PATCH /api/v1/product-manager/offers/:id - allows updating same offer URL with changed tracking params without self-collision and preserves existing status', async () => {
      const created = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Self Update Offer',
          originalPrice: 30000,
          sellingPrice: 25000,
          originalUrl: 'https://www.amazon.in/old-title/dp/B0CXSELF01?tag=old',
        });
      const offerId = created.body.data.id;

      // Simulate an already-approved PUBLISHED offer updated in-place
      const storedOffer = testStore.offers.find((o: any) => o.id === offerId);
      storedOffer.status = 'PUBLISHED';

      const res = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          originalUrl: 'https://www.amazon.in/new-seo-slug/dp/B0CXSELF01?utm_source=refresh',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.originalUrl).toBe('https://www.amazon.in/new-seo-slug/dp/B0CXSELF01?utm_source=refresh');
      expect(res.body.data.status).toBe('PUBLISHED');
    });

    it('PATCH /api/v1/product-manager/offers/:id - supports merchantId + originalUrl update together and skips lock/Cuelinks when URL and merchant unchanged', async () => {
      const created = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Merchant Move Offer',
          originalPrice: 40000,
          sellingPrice: 35000,
          originalUrl: 'https://www.amazon.in/dp/B0CXMOVE01',
        });
      const offerId = created.body.data.id;

      const acquireSpy = vi.spyOn(distributedLock, 'acquireLock');
      const convertSpy = vi.spyOn(cuelinksLinkConversionService, 'convertUrl');

      const priceOnlyRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ sellingPrice: 34000 });
      expect(priceOnlyRes.status).toBe(200);
      expect(acquireSpy).not.toHaveBeenCalled();
      expect(convertSpy).not.toHaveBeenCalled();

      const moveRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          merchantId: 'merch-flipkart',
          originalUrl: 'https://www.flipkart.com/macbook-air/p/itmmove00001?pid=LAPMOV01',
        });
      expect(moveRes.status).toBe(200);
      expect(moveRes.body.data.merchantId).toBe('merch-flipkart');
      expect(moveRes.body.data.originalUrl).toBe('https://www.flipkart.com/macbook-air/p/itmmove00001?pid=LAPMOV01');
      expect(acquireSpy).toHaveBeenCalledTimes(1);
      expect(acquireSpy.mock.calls[0][0]).toMatch(/^offer:canonical:merch-flipkart:/);
    });
  });

  describe('Phase 2.5.3.1 Rejected Offer Resubmission & Lifecycle Consistency', () => {
    it('allows resubmission of REJECTED offer when no active competing offer exists and preserves ID, product, and rejection audit logs', async () => {
      const createRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Resubmit Valid Deal',
          originalPrice: 50000,
          sellingPrice: 42000,
          originalUrl: 'https://www.amazon.in/dp/B0RESUB001',
        });
      const offerId = createRes.body.data.id;

      await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);

      await request(app)
        .patch(`/api/v1/admin/offers/${offerId}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Price verification needed' });

      // Another historical REJECTED/EXPIRED offer for same canonical ASIN must NOT block resubmission
      testStore.offers.push({
        id: 'offer-hist-expired',
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Old Expired Offer',
        originalPrice: 50000,
        sellingPrice: 40000,
        discountPercentage: 20,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/gp/product/B0RESUB001?tag=hist',
        status: 'EXPIRED',
        availability: 'IN_STOCK',
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const acquireSpy = vi.spyOn(distributedLock, 'acquireLock');
      const releaseSpy = vi.spyOn(distributedLock, 'releaseLock');

      const resubmitRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);

      expect(resubmitRes.status).toBe(200);
      expect(resubmitRes.body.data.id).toBe(offerId);
      expect(resubmitRes.body.data.productId).toBe(createdProductId);
      expect(resubmitRes.body.data.status).toBe('PENDING_APPROVAL');
      expect(acquireSpy.mock.calls.some((c) => /^offer:canonical:merch-amazon:/.test(c[0]))).toBe(true);
      expect(releaseSpy).toHaveBeenCalledTimes(1);

      const rejectAudit = testStore.auditLogs.find(
        (l: any) => l.entityId === offerId && l.action === 'offer.reject'
      );
      expect(rejectAudit).toBeTruthy();
      expect(rejectAudit.metadata.rejectionReason).toBe('Price verification needed');
    });

    it('rejects REJECTED offer resubmission (409) when another active offer holds the same canonical identity', async () => {
      const createRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'First Deal Rejected',
          originalPrice: 60000,
          sellingPrice: 50000,
          originalUrl: 'https://www.amazon.in/dp/B0RESUB002',
        });
      const offerId = createRes.body.data.id;

      await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);
      await request(app)
        .patch(`/api/v1/admin/offers/${offerId}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Temporary mismatch' });

      // While Offer #1 is REJECTED, creating a new active Offer for B0RESUB002 succeeds
      const replacementRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Replacement Active Deal',
          originalPrice: 60000,
          sellingPrice: 48000,
          originalUrl: 'https://amazon.in/gp/product/B0RESUB002?tag=replace',
        });
      expect(replacementRes.status).toBe(201);

      // Now resubmitting the original REJECTED offer must collide (409)
      const resubmitRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);

      expect(resubmitRes.status).toBe(409);
      const storedOriginal = testStore.offers.find((o: any) => o.id === offerId);
      expect(storedOriginal.status).toBe('REJECTED');
    });

    it('rejects REJECTED offer resubmission when stored URL is invalid or unrecognized (400)', async () => {
      testStore.offers.push({
        id: 'offer-rej-bad-url',
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Legacy Unrecognized Rejected Offer',
        originalPrice: 10000,
        sellingPrice: 8000,
        discountPercentage: 20,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/custom-legacy-unrecognized-page',
        status: 'REJECTED',
        rejectionReason: 'Legacy bad link',
        availability: 'IN_STOCK',
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await request(app)
        .patch('/api/v1/product-manager/offers/offer-rej-bad-url/submit-approval')
        .set('Authorization', `Bearer ${pmToken}`);

      expect(res.status).toBe(400);
      expect(testStore.offers.find((o: any) => o.id === 'offer-rej-bad-url').status).toBe('REJECTED');
    });

    it('fails cleanly (409) when lock acquisition fails during REJECTED offer resubmission', async () => {
      testStore.offers.push({
        id: 'offer-rej-lock-busy',
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Locked Rejected Offer',
        originalPrice: 15000,
        sellingPrice: 12000,
        discountPercentage: 20,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0REJLOCK1',
        status: 'REJECTED',
        availability: 'IN_STOCK',
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.spyOn(distributedLock, 'acquireLock').mockResolvedValueOnce({
        acquired: false,
        token: null,
        ttlSeconds: 60,
        resourceKey: 'offer:canonical:merch-amazon:mock',
      });

      const res = await request(app)
        .patch('/api/v1/product-manager/offers/offer-rej-lock-busy/submit-approval')
        .set('Authorization', `Bearer ${pmToken}`);

      expect(res.status).toBe(409);
      expect(testStore.offers.find((o: any) => o.id === 'offer-rej-lock-busy').status).toBe('REJECTED');
    });

    it('rolls back REJECTED offer resubmission cleanly on transaction error and releases lock', async () => {
      testStore.offers.push({
        id: 'offer-rej-tx-fail',
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Rollback Rejected Offer',
        originalPrice: 15000,
        sellingPrice: 12000,
        discountPercentage: 20,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0REJROLL1',
        status: 'REJECTED',
        availability: 'IN_STOCK',
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const releaseSpy = vi.spyOn(distributedLock, 'releaseLock');
      const mockPrisma = (globalThis as any).currentMockPrisma;
      vi.spyOn(mockPrisma.auditLog, 'create').mockRejectedValueOnce(
        Object.assign(new Error('Simulated DB constraint'), { code: 'P2002' })
      );

      const res = await request(app)
        .patch('/api/v1/product-manager/offers/offer-rej-tx-fail/submit-approval')
        .set('Authorization', `Bearer ${pmToken}`);

      expect(res.status).toBe(409);
      expect(testStore.offers.find((o: any) => o.id === 'offer-rej-tx-fail').status).toBe('REJECTED');
      expect(releaseSpy).toHaveBeenCalledTimes(1);
    });

    it('serializes concurrent REJECTED offer resubmission and manual Offer creation on same canonical identity', async () => {
      testStore.offers.push({
        id: 'offer-rej-race',
        productId: createdProductId,
        merchantId: 'merch-amazon',
        title: 'Race Rejected Offer',
        originalPrice: 25000,
        sellingPrice: 20000,
        discountPercentage: 20,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0REJRACE1',
        status: 'REJECTED',
        availability: 'IN_STOCK',
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const [resubmitRes, createRes] = await Promise.all([
        request(app)
          .patch('/api/v1/product-manager/offers/offer-rej-race/submit-approval')
          .set('Authorization', `Bearer ${pmToken}`),
        request(app)
          .post('/api/v1/product-manager/offers')
          .set('Authorization', `Bearer ${pmToken}`)
          .send({
            productId: createdProductId,
            merchantId: 'merch-amazon',
            title: 'Race Manual Create Offer',
            originalPrice: 25000,
            sellingPrice: 19500,
            originalUrl: 'https://www.amazon.in/gp/product/B0REJRACE1?tag=race',
          }),
      ]);

      const statuses = [resubmitRes.status, createRes.status];
      const activeCount = testStore.offers.filter(
        (o: any) => !['REJECTED', 'EXPIRED'].includes(o.status)
      ).length;

      expect(statuses.includes(409)).toBe(true);
      expect([200, 201].some((code) => statuses.includes(code))).toBe(true);
      expect(activeCount).toBe(1);
    });

    it('blocks reactivating REJECTED or EXPIRED offers to PAUSED via PATCH /status', async () => {
      testStore.offers.push(
        {
          id: 'offer-status-rej',
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Rejected Cannot Pause',
          originalPrice: 10000,
          sellingPrice: 8000,
          discountPercentage: 20,
          currency: 'INR',
          originalUrl: 'https://www.amazon.in/dp/B0STATREJ1',
          status: 'REJECTED',
          availability: 'IN_STOCK',
          createdById: 'pm-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'offer-status-exp',
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Expired Cannot Pause',
          originalPrice: 10000,
          sellingPrice: 8000,
          discountPercentage: 20,
          currency: 'INR',
          originalUrl: 'https://www.amazon.in/dp/B0STATEXP1',
          status: 'EXPIRED',
          availability: 'IN_STOCK',
          createdById: 'pm-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      );

      const rejPause = await request(app)
        .patch('/api/v1/product-manager/offers/offer-status-rej/status')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ status: 'PAUSED' });
      expect(rejPause.status).toBe(400);

      const expPause = await request(app)
        .patch('/api/v1/product-manager/offers/offer-status-exp/status')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ status: 'PAUSED' });
      expect(expPause.status).toBe(400);
    });
  });

  describe('Phase 2.5.4 Canonical Identity Persistence', () => {
    it('manual creation persists canonicalKey and canonicalUrl while preserving submitted originalUrl', async () => {
      const submittedUrl = 'https://amazon.in/gp/product/B0PERSIST1?utm_source=meta&tag=aslicart-21';
      const res = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Persisted Identity Offer',
          originalPrice: 50000,
          sellingPrice: 44000,
          originalUrl: submittedUrl,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.originalUrl).toBe(submittedUrl);
      expect(res.body.data.canonicalKey).toBe('amazon:asin:B0PERSIST1');
      expect(res.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0PERSIST1');
    });

    it('Amazon URL variations produce identical persisted canonicalKey/canonicalUrl and Flipkart PID variants remain distinct', async () => {
      const amzAw = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Amazon AW Format',
          originalPrice: 40000,
          sellingPrice: 35000,
          originalUrl: 'https://www.amazon.in/gp/aw/d/b0fmtvar01?ref=aw',
        });
      expect(amzAw.status).toBe(201);
      expect(amzAw.body.data.canonicalKey).toBe('amazon:asin:B0FMTVAR01');
      expect(amzAw.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0FMTVAR01');

      const fk1 = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart PID 1',
          originalPrice: 30000,
          sellingPrice: 25000,
          originalUrl: 'https://www.flipkart.com/item-slug/p/itmfkp0001?pid=PIDBLACK01',
        });
      const fk2 = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-flipkart',
          title: 'Flipkart PID 2',
          originalPrice: 30000,
          sellingPrice: 26000,
          originalUrl: 'https://www.flipkart.com/item-slug/p/itmfkp0001?pid=PIDBLUE002',
        });
      expect(fk1.status).toBe(201);
      expect(fk2.status).toBe(201);
      expect(fk1.body.data.canonicalKey).toBe('flipkart:item:itmfkp0001:pid:PIDBLACK01');
      expect(fk2.body.data.canonicalKey).toBe('flipkart:item:itmfkp0001:pid:PIDBLUE002');
      expect(fk1.body.data.canonicalUrl).not.toBe(fk2.body.data.canonicalUrl);
    });

    it('recomputes canonicalKey/canonicalUrl on URL or merchant update and preserves them on unrelated updates', async () => {
      const created = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Updatable Identity Offer',
          originalPrice: 20000,
          sellingPrice: 17000,
          originalUrl: 'https://www.amazon.in/dp/B0UPDCAN01',
        });
      const offerId = created.body.data.id;

      // Unrelated update (price + title) preserves canonical identity intact
      const unrelatedUpdate = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ title: 'Updated Title Only', sellingPrice: 16500 });
      expect(unrelatedUpdate.status).toBe(200);
      expect(unrelatedUpdate.body.data.canonicalKey).toBe('amazon:asin:B0UPDCAN01');
      expect(unrelatedUpdate.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0UPDCAN01');

      // URL update recomputes canonical identity
      const urlUpdate = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ originalUrl: 'https://amazon.in/gp/product/B0UPDCAN02?tag=ref' });
      expect(urlUpdate.status).toBe(200);
      expect(urlUpdate.body.data.originalUrl).toBe('https://amazon.in/gp/product/B0UPDCAN02?tag=ref');
      expect(urlUpdate.body.data.canonicalKey).toBe('amazon:asin:B0UPDCAN02');
      expect(urlUpdate.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0UPDCAN02');

      // Merchant + compatible URL update recomputes to new merchant canonical identity
      const merchantMove = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          merchantId: 'merch-flipkart',
          originalUrl: 'https://www.flipkart.com/moved/p/itmupd0003?pid=FKPID3',
        });
      expect(merchantMove.status).toBe(200);
      expect(merchantMove.body.data.canonicalKey).toBe('flipkart:item:itmupd0003:pid:FKPID3');
      expect(merchantMove.body.data.canonicalUrl).toBe('https://www.flipkart.com/p/itmupd0003?pid=FKPID3');
    });

    it('preserves canonicalKey/canonicalUrl on REJECTED resubmission and blocks invalid/fallback URLs from persisting', async () => {
      const created = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Resubmit Preserve Identity',
          originalPrice: 20000,
          sellingPrice: 17000,
          originalUrl: 'https://www.amazon.in/dp/B0REJPRSV1',
        });
      const offerId = created.body.data.id;

      await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);
      await request(app)
        .patch(`/api/v1/admin/offers/${offerId}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ reason: 'Check pricing' });

      const resubRes = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);
      expect(resubRes.status).toBe(200);
      expect(resubRes.body.data.canonicalKey).toBe('amazon:asin:B0REJPRSV1');
      expect(resubRes.body.data.canonicalUrl).toBe('https://www.amazon.in/dp/B0REJPRSV1');

      // Invalid / fallback URL never persists an Offer
      const countBefore = testStore.offers.length;
      const fallbackRes = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Fallback Unrecognized Rejected',
          originalPrice: 15000,
          sellingPrice: 12000,
          originalUrl: 'https://www.amazon.in/unrecognized-fallback-path-xyz',
        });
      expect(fallbackRes.status).toBe(400);
      expect(testStore.offers.length).toBe(countBefore);
    });

    it('rolls back Offer creation and update cleanly without leaving partially persisted canonical identity', async () => {
      const mockPrisma = (globalThis as any).currentMockPrisma;
      vi.spyOn(mockPrisma.auditLog, 'create').mockRejectedValueOnce(new Error('DB write failure'));

      const createFail = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Rollback Create Identity',
          originalPrice: 15000,
          sellingPrice: 12000,
          originalUrl: 'https://www.amazon.in/dp/B0RBCREATE',
        });
      expect(createFail.status).toBe(500);
      expect(testStore.offers.find((o: any) => o.canonicalKey === 'amazon:asin:B0RBCREATE')).toBeUndefined();

      // Update rollback preserves pre-update canonicalKey/canonicalUrl
      const validCreate = await request(app)
        .post('/api/v1/product-manager/offers')
        .set('Authorization', `Bearer ${pmToken}`)
        .send({
          productId: createdProductId,
          merchantId: 'merch-amazon',
          title: 'Rollback Update Base',
          originalPrice: 15000,
          sellingPrice: 12000,
          originalUrl: 'https://www.amazon.in/dp/B0RBUPDBAS',
        });
      const offerId = validCreate.body.data.id;

      vi.spyOn(mockPrisma.auditLog, 'create').mockRejectedValueOnce(new Error('Audit insert failed'));
      const updateFail = await request(app)
        .patch(`/api/v1/product-manager/offers/${offerId}`)
        .set('Authorization', `Bearer ${pmToken}`)
        .send({ originalUrl: 'https://www.amazon.in/dp/B0RBUPDNEW' });

      expect(updateFail.status).toBe(500);
      const afterRollback = testStore.offers.find((o: any) => o.id === offerId);
      expect(afterRollback.originalUrl).toBe('https://www.amazon.in/dp/B0RBUPDBAS');
      expect(afterRollback.canonicalKey).toBe('amazon:asin:B0RBUPDBAS');
      expect(afterRollback.canonicalUrl).toBe('https://www.amazon.in/dp/B0RBUPDBAS');
    });
  });
});

