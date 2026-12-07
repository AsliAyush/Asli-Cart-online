import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { distributedLock } from '../src/infra/lock/distributedLock.js';
import { cuelinksClient } from '../src/infra/integrations/cuelinks/cuelinksClient.js';
import { cuelinksLinkConversionService } from '../src/services/cuelinksLinkConversion.service.js';
import { serpApiDiscoveryService } from '../src/services/serpapiDiscovery.service.js';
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

describe('Phase 2B — SerpAPI Discovery Import Endpoint & Workflow', () => {
  let app: any;
  let store: any;
  let pmToken: string;
  let adminToken: string;
  let customerToken: string;
  let smmToken: string;
  let amazonMerchant: any;
  let flipkartMerchant: any;
  let elecCategory: any;

  const originalRedisUrl = process.env.REDIS_URL;

  beforeEach(async () => {
    process.env.REDIS_URL = '';
    const testEnv = await setupTestEnvironment();
    store = testEnv.store;
    pmToken = testEnv.productManagerToken;
    adminToken = testEnv.superAdminToken;
    customerToken = testEnv.customerToken;

    const smmHash = await PasswordUtil.hash('SmmPass@2026!');
    const smmUser = {
      id: 'smm-2b',
      fullName: 'Social Media Test',
      email: 'smm2b@aslicart.com',
      passwordHash: smmHash,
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

    amazonMerchant = store.merchants.find((m: any) => m.slug === 'amazon');
    flipkartMerchant = store.merchants.find((m: any) => m.slug === 'flipkart');
    elecCategory = store.categories.find((c: any) => c.slug === 'electronics') ?? store.categories[0];

    app = createApp();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalRedisUrl;
    }
  });

  function buildNewProductPayload(overrides: Record<string, any> = {}) {
    return {
      mode: 'CREATE_NEW_PRODUCT',
      product: {
        name: 'Sony WH-1000XM5 Wireless Headphones',
        brand: 'Sony',
        categoryId: elecCategory.id,
        mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
        specifications: { color: 'Black', connectivity: 'Bluetooth 5.2' },
      },
      selectedOffer: {
        merchantId: amazonMerchant.id,
        merchantSlug: 'amazon',
        title: 'Sony WH-1000XM5 Wireless Headphones',
        resolvedUrl: 'https://www.amazon.in/dp/B09XS7JWHH?tag=ref123',
        sellingPrice: 24990,
        originalPrice: 34990,
        currency: 'INR',
        googleProductId: 'gp-xm5-1',
        resolutionSource: 'google_product_api',
      },
      ...overrides,
    };
  }

  it('1. enforces authentication & RBAC on POST /api/v1/product-manager/discovery/serpapi/import', async () => {
    const payload = buildNewProductPayload();

    const unauth = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .send(payload);
    expect(unauth.status).toBe(401);

    const cust = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${customerToken}`)
      .send(payload);
    expect(cust.status).toBe(403);

    const smm = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${smmToken}`)
      .send(payload);
    expect(smm.status).toBe(403);

    const admin = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(payload);
    expect(admin.status).toBe(201);
  });

  it('2. creates new Product and Offer in strict DRAFT status without calling SerpAPI and writes PriceHistory & AuditLog', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(buildNewProductPayload());

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.mode).toBe('CREATE_NEW_PRODUCT');
    expect(res.body.data.createdNewProduct).toBe(true);
    expect(res.body.data.attachedToExistingProduct).toBe(false);

    const createdProduct = res.body.data.product;
    const createdOffer = res.body.data.offer;
    expect(createdProduct.status).toBe('DRAFT');
    expect(createdProduct.isAssignedToSmm).toBe(false);
    expect(createdOffer.status).toBe('DRAFT');
    expect(createdOffer.priceSource).toBe('serpapi_discovery');
    expect(createdOffer.currency).toBe('INR');
    expect(createdOffer.canonicalKey).toBe('amazon:asin:B09XS7JWHH');
    expect(createdOffer.canonicalUrl).toBe('https://www.amazon.in/dp/B09XS7JWHH');
    expect(createdOffer.originalUrl).toBe('https://www.amazon.in/dp/B09XS7JWHH?tag=ref123');
    expect(createdOffer.affiliateUrl).toBeNull();
    expect(createdOffer.isAffiliated).toBe(false);
    expect(createdOffer.conversionStatus).toBe('NOT_CONVERTED');

    // Never calls live SerpAPI during import
    expect(fetchMock).not.toHaveBeenCalled();

    // PriceHistory & AuditLogs persisted cleanly
    expect(store.priceHistories.some((p: any) => p.offerId === createdOffer.id)).toBe(true);
    expect(
      store.auditLogs.some(
        (a: any) => a.action === 'discovery.serpapi_import' && a.entityId === createdOffer.id
      )
    ).toBe(true);
  });

  it('3. allows explicit ATTACH_TO_EXISTING_PRODUCT without mutating existing PUBLISHED product status and supports Super Admin approval flow', async () => {
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

    // Seed an existing PUBLISHED product
    const existingProd = {
      id: 'prod-existing-2b',
      name: 'Sony WH-1000XM5 Wireless Headphones',
      slug: 'sony-wh-1000xm5-wireless-headphones',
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
    store.products.push(existingProd);

    const attachPayload = {
      mode: 'ATTACH_TO_EXISTING_PRODUCT',
      existingProductId: existingProd.id,
      selectedOffer: {
        merchantId: flipkartMerchant.id,
        merchantSlug: 'flipkart',
        title: 'Sony WH-1000XM5 Wireless Headphones (Flipkart)',
        resolvedUrl: 'https://www.flipkart.com/sony-xm5/p/itm123456789?pid=SONY123XYZ&otracker=pp',
        sellingPrice: 23990,
        useSellingPriceAsOriginalPrice: true,
        currency: 'INR',
      },
    };

    const res = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(attachPayload);

    expect(res.status).toBe(201);
    expect(res.body.data.mode).toBe('ATTACH_TO_EXISTING_PRODUCT');
    expect(res.body.data.createdNewProduct).toBe(false);
    expect(res.body.data.attachedToExistingProduct).toBe(true);
    expect(res.body.data.product.id).toBe(existingProd.id);
    // Existing product status MUST NOT be downgraded or modified
    expect(existingProd.status).toBe('PUBLISHED');

    // Attached offer starts strictly in DRAFT with explicit fallback originalPrice == sellingPrice
    const offer = res.body.data.offer;
    expect(offer.status).toBe('DRAFT');
    expect(Number(offer.originalPrice)).toBe(23990);
    expect(Number(offer.sellingPrice)).toBe(23990);
    expect(Number(offer.discountPercentage)).toBe(0);

    // Compatible with existing approval workflow: PM submits Offer -> Super Admin approves & publishes Offer
    const submitRes = await request(app)
      .patch(`/api/v1/product-manager/offers/${offer.id}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe('PENDING_APPROVAL');

    const approveRes = await request(app)
      .patch(`/api/v1/admin/offers/${offer.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe('APPROVED');
  });

  it('4. integrates Cuelinks conversion when configured and preserves originalUrl cleanly when conversion fails', async () => {
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);

    // 4a. Successful Cuelinks conversion sets affiliateUrl + creates AffiliateLink while keeping originalUrl
    vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockResolvedValueOnce({
      originalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      affiliateUrl: 'https://links.cuelinks.com/short/amz-xm5',
      affiliated: true,
      conversionStatus: 'CONVERTED',
    });

    const convRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(buildNewProductPayload());

    expect(convRes.status).toBe(201);
    expect(convRes.body.data.affiliateConversion).toEqual({
      conversionStatus: 'CONVERTED',
      isAffiliated: true,
      affiliateUrl: 'https://links.cuelinks.com/short/amz-xm5',
      originalUrlPreserved: 'https://www.amazon.in/dp/B09XS7JWHH?tag=ref123',
    });
    expect(store.affiliateLinks).toHaveLength(1);
    expect(store.affiliateLinks[0].affiliateUrl).toBe('https://links.cuelinks.com/short/amz-xm5');

    // 4b. Failed / error Cuelinks conversion MUST NOT fail import and preserves originalUrl
    vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockRejectedValueOnce(
      new Error('Cuelinks timeout')
    );

    const fallbackRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(
        buildNewProductPayload({
          selectedOffer: {
            merchantId: flipkartMerchant.id,
            merchantSlug: 'flipkart',
            title: 'Sony XM5 Flipkart',
            resolvedUrl: 'https://www.flipkart.com/sony/p/itm99887766?pid=SONYFLIP01',
            sellingPrice: 24990,
            originalPrice: 34990,
            currency: 'INR',
          },
        })
      );

    expect(fallbackRes.status).toBe(201);
    expect(fallbackRes.body.data.offer.originalUrl).toBe(
      'https://www.flipkart.com/sony/p/itm99887766?pid=SONYFLIP01'
    );
    expect(fallbackRes.body.data.offer.affiliateUrl).toBeNull();
    expect(fallbackRes.body.data.offer.isAffiliated).toBe(false);
    expect(fallbackRes.body.data.offer.conversionStatus).toBe('FAILED');
  });

  it('5. rejects invalid inputs, missing originalPrice without opt-in, mismatched merchant/URL, unsafe images, and non-INR currencies', async () => {
    // Missing originalPrice without useSellingPriceAsOriginalPrice=true
    const noOrig = buildNewProductPayload({
      selectedOffer: {
        ...buildNewProductPayload().selectedOffer,
        originalPrice: undefined,
      },
    });
    const r1 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(noOrig);
    expect(r1.status).toBe(400);

    // Non-INR currency
    const usdPayload = buildNewProductPayload({
      selectedOffer: { ...buildNewProductPayload().selectedOffer, currency: 'USD' },
    });
    const r2 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(usdPayload);
    expect(r2.status).toBe(400);

    // Google Shopping URL wrapper rejected
    const googleUrlPayload = buildNewProductPayload({
      selectedOffer: {
        ...buildNewProductPayload().selectedOffer,
        resolvedUrl: 'https://www.google.co.in/shopping/product/123456',
      },
    });
    const r3 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(googleUrlPayload);
    expect(r3.status).toBe(400);

    // Mismatched merchant domain ownership (Flipkart URL under Amazon merchantId)
    const wrongOwnerPayload = buildNewProductPayload({
      selectedOffer: {
        ...buildNewProductPayload().selectedOffer,
        merchantId: amazonMerchant.id,
        merchantSlug: 'amazon',
        resolvedUrl: 'https://www.flipkart.com/p/itm1234567?pid=FKTEST12',
      },
    });
    const r4 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(wrongOwnerPayload);
    expect(r4.status).toBe(400);

    // Placeholder / http image URL rejected
    const badImagePayload = buildNewProductPayload({
      product: {
        ...buildNewProductPayload().product,
        mainImage: 'https://via.placeholder.com/300',
      },
    });
    const r5 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(badImagePayload);
    expect(r5.status).toBe(400);

    // Missing existingProductId when attaching
    const r6 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'ATTACH_TO_EXISTING_PRODUCT',
        selectedOffer: buildNewProductPayload().selectedOffer,
      });
    expect(r6.status).toBe(400);

    // Non-existent existing product ID
    const r7 = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        mode: 'ATTACH_TO_EXISTING_PRODUCT',
        existingProductId: 'missing-prod-999',
        selectedOffer: buildNewProductPayload().selectedOffer,
      });
    expect(r7.status).toBe(404);
  });

  it('6. enforces canonical duplicate protection and handles concurrent import lock contention safely', async () => {
    vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

    // 1st import succeeds
    const first = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(buildNewProductPayload());
    expect(first.status).toBe(201);
    const productCountAfterFirst = store.products.length;
    const offerCountAfterFirst = store.offers.length;

    // Duplicate with different tracking query params for same ASIN is blocked with 409 Conflict
    const dupPayload = buildNewProductPayload({
      selectedOffer: {
        ...buildNewProductPayload().selectedOffer,
        resolvedUrl: 'https://amazon.in/gp/product/B09XS7JWHH?utm_source=test&ref=sr_1_2',
      },
    });
    const dupRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(dupPayload);
    expect(dupRes.status).toBe(409);
    expect(store.products.length).toBe(productCountAfterFirst);
    expect(store.offers.length).toBe(offerCountAfterFirst);

    // Simulate concurrent distributed lock contention -> 409 Conflict with 0 writes & lock release verified
    vi.spyOn(distributedLock, 'acquireLock').mockResolvedValueOnce({
      acquired: false,
      token: null,
      ttlSeconds: 60,
      resourceKey: 'mock',
    });

    const lockContentionPayload = buildNewProductPayload({
      selectedOffer: {
        ...buildNewProductPayload().selectedOffer,
        resolvedUrl: 'https://www.amazon.in/dp/B07Y8J4K9M',
      },
    });
    const contendedRes = await request(app)
      .post('/api/v1/product-manager/discovery/serpapi/import')
      .set('Authorization', `Bearer ${pmToken}`)
      .send(lockContentionPayload);
    expect(contendedRes.status).toBe(409);
    expect(store.products.length).toBe(productCountAfterFirst);
    expect(store.offers.length).toBe(offerCountAfterFirst);

    // Simulate lock expiration during external Cuelinks check (renewLock -> false) -> aborts safely before TX
    const releaseSpy = vi.spyOn(distributedLock, 'releaseLock');
    vi.spyOn(distributedLock, 'renewLock').mockResolvedValueOnce(false);

    await expect(
      serpApiDiscoveryService.importDiscovery(lockContentionPayload as any, store.users[0].id)
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(releaseSpy).toHaveBeenCalled();
    expect(store.products.length).toBe(productCountAfterFirst);
    expect(store.offers.length).toBe(offerCountAfterFirst);
  });
});
