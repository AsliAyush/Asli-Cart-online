import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { setupTestEnvironment } from './testHelper.js';

let app: any;
let store: any;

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

describe('Customer Public Product Browsing Module', () => {
  let publishedProdId: string;
  let draftProdId: string;

  beforeEach(async () => {
    const env = await setupTestEnvironment();
    store = env.store;
    app = createApp();

    // 1. Seed a PUBLISHED product
    publishedProdId = 'prod-published-1';
    store.products.push({
      id: publishedProdId,
      name: 'Sony WH-1000XM5 Noise Cancelling Headphones',
      slug: 'sony-wh-1000xm5-headphones',
      description: 'Industry leading noise cancelling headphones',
      brand: 'Sony',
      categoryId: 'cat-electronics',
      mainImage: 'https://example.com/sony.jpg',
      additionalImages: [],
      specifications: { color: 'Black' },
      status: 'PUBLISHED',
      isAssignedToSmm: false,
      createdById: 'admin-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 2. Attach a PUBLISHED active offer to the published product
    store.offers.push({
      id: 'offer-sony-amazon',
      productId: publishedProdId,
      merchantId: 'merch-amazon',
      title: 'Sony WH-1000XM5 Amazon Deal',
      originalPrice: 29990,
      sellingPrice: 24990,
      discountPercentage: 16.67,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B09XS7JWHH',
      affiliateUrl: 'https://linksredirect.com/?cid=mock&url=https%3A%2F%2Fwww.amazon.in%2Fdp%2FB09XS7JWHH',
      availability: 'IN_STOCK',
      status: 'PUBLISHED',
      priceVerifiedAt: new Date(),
      createdById: 'admin-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 3. Seed a DRAFT product (must remain hidden from public)
    draftProdId = 'prod-draft-secret';
    store.products.push({
      id: draftProdId,
      name: 'Unreleased Secret Prototype Phone',
      slug: 'secret-prototype-phone',
      brand: 'SecretBrand',
      categoryId: 'cat-mobiles',
      mainImage: 'https://example.com/secret.jpg',
      status: 'DRAFT',
      createdById: 'admin-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it('GET /api/v1/customer/products - should list published products with best offer price', async () => {
    const res = await request(app).get('/api/v1/customer/products?page=1&limit=10');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toBeInstanceOf(Array);
    expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);

    const sony = res.body.data.items.find((i: any) => i.id === publishedProdId);
    expect(sony).toBeDefined();
    expect(sony.bestPrice).toBe(24990);
    expect(sony.originalPrice).toBe(29990);

    // DRAFT products must NOT appear in public catalog
    const draft = res.body.data.items.find((i: any) => i.id === draftProdId);
    expect(draft).toBeUndefined();
  });

  it('GET /api/v1/customer/products/search - should search products by keyword', async () => {
    const res = await request(app).get('/api/v1/customer/products/search?q=Sony');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.items[0].name).toContain('Sony');
  });

  it('GET /api/v1/customer/products/categories - should list categories with product counts', async () => {
    const res = await request(app).get('/api/v1/customer/products/categories');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeInstanceOf(Array);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].slug).toBeDefined();
  });

  it('GET /api/v1/customer/products/:id - should return single product details with active offers', async () => {
    const res = await request(app).get(`/api/v1/customer/products/${publishedProdId}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe(publishedProdId);
    expect(res.body.data.name).toContain('Sony WH-1000XM5');
    expect(res.body.data.offers).toBeInstanceOf(Array);
    expect(res.body.data.offers.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.offers[0].sellingPrice).toBe(24990);
  });

  it('GET /api/v1/customer/products/:id - should return 404 for draft or unavailable products', async () => {
    const res = await request(app).get(`/api/v1/customer/products/${draftProdId}`);
    expect(res.status).toBe(404);
  });

  describe('Phase 2.4 Customer Catalog, Detail & Category Visibility Integrity', () => {
    it('hides PUBLISHED products with zero eligible offers from listing, details, and category counts', async () => {
      // Seed three broken PUBLISHED products under cat-mobiles: no offers, expired offer, OUT_OF_STOCK offer
      store.products.push(
        {
          id: 'prod-pub-no-offers',
          name: 'Published Without Offers',
          slug: 'published-without-offers',
          brand: 'Apple',
          categoryId: 'cat-mobiles',
          mainImage: 'https://example.com/no-offer.jpg',
          status: 'PUBLISHED',
          createdById: 'admin-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'prod-pub-expired',
          name: 'Published With Expired Offer',
          slug: 'published-with-expired-offer',
          brand: 'Samsung',
          categoryId: 'cat-mobiles',
          mainImage: 'https://example.com/expired.jpg',
          status: 'PUBLISHED',
          createdById: 'admin-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'prod-pub-oos',
          name: 'Published Out Of Stock',
          slug: 'published-out-of-stock',
          brand: 'OnePlus',
          categoryId: 'cat-mobiles',
          mainImage: 'https://example.com/oos.jpg',
          status: 'PUBLISHED',
          createdById: 'admin-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      );

      store.offers.push(
        {
          id: 'offer-expired-mob',
          productId: 'prod-pub-expired',
          merchantId: 'merch-amazon',
          title: 'Expired Mobile Deal',
          originalPrice: 50000,
          sellingPrice: 40000,
          discountPercentage: 20,
          currency: 'INR',
          originalUrl: 'https://www.amazon.in/dp/B0EXPMOB1',
          availability: 'IN_STOCK',
          status: 'PUBLISHED',
          endDate: new Date(Date.now() - 3600 * 1000),
          createdById: 'admin-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'offer-oos-mob',
          productId: 'prod-pub-oos',
          merchantId: 'merch-flipkart',
          title: 'OOS Mobile Deal',
          originalPrice: 50000,
          sellingPrice: 42000,
          discountPercentage: 16,
          currency: 'INR',
          originalUrl: 'https://www.flipkart.com/oneplus/p/oos1',
          availability: 'OUT_OF_STOCK',
          status: 'PUBLISHED',
          endDate: null,
          createdById: 'admin-1',
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      );

      const listRes = await request(app).get('/api/v1/customer/products?page=1&limit=20');
      expect(listRes.status).toBe(200);
      const ids = listRes.body.data.items.map((i: any) => i.id);
      expect(ids).toContain(publishedProdId);
      expect(ids).not.toContain('prod-pub-no-offers');
      expect(ids).not.toContain('prod-pub-expired');
      expect(ids).not.toContain('prod-pub-oos');

      // Direct detail requests must NOT return HTTP 200 with empty offers
      for (const hiddenId of ['prod-pub-no-offers', 'prod-pub-expired', 'prod-pub-oos', draftProdId]) {
        const detailRes = await request(app).get(`/api/v1/customer/products/${hiddenId}`);
        expect(detailRes.status).toBe(404);
      }

      // Non-published APPROVED product with published offer must also return 404
      store.products.push({
        id: 'prod-approved-only',
        name: 'Approved Only Product',
        slug: 'approved-only-product',
        brand: 'Sony',
        categoryId: 'cat-electronics',
        mainImage: 'https://example.com/approved.jpg',
        status: 'APPROVED',
        createdById: 'admin-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      store.offers.push({
        id: 'offer-approved-prod',
        productId: 'prod-approved-only',
        merchantId: 'merch-amazon',
        title: 'Published Offer on Unpub Product',
        originalPrice: 20000,
        sellingPrice: 15000,
        discountPercentage: 25,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0UNPUB1',
        availability: 'IN_STOCK',
        status: 'PUBLISHED',
        endDate: null,
        createdById: 'admin-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const unpubDetailRes = await request(app).get('/api/v1/customer/products/prod-approved-only');
      expect(unpubDetailRes.status).toBe(404);

      // Category counts must reflect only browseable products (Electronics=1, Mobiles=0)
      const catRes = await request(app).get('/api/v1/customer/products/categories');
      expect(catRes.status).toBe(200);
      const electronicsCat = catRes.body.data.find((c: any) => c.id === 'cat-electronics');
      const mobilesCat = catRes.body.data.find((c: any) => c.id === 'cat-mobiles');
      expect(electronicsCat._count.products).toBe(1);
      expect(mobilesCat._count.products).toBe(0);
    });

    it('immediately hides product when its last eligible offer is paused, expires, or becomes OUT_OF_STOCK', async () => {
      // Initially visible
      let detailRes = await request(app).get(`/api/v1/customer/products/${publishedProdId}`);
      expect(detailRes.status).toBe(200);

      // Add a second offer that is PAUSED and ensure it is excluded from offers list
      store.offers.push({
        id: 'offer-sony-paused',
        productId: publishedProdId,
        merchantId: 'merch-flipkart',
        title: 'Paused Flipkart Deal',
        originalPrice: 29990,
        sellingPrice: 21990,
        discountPercentage: 26.67,
        currency: 'INR',
        originalUrl: 'https://www.flipkart.com/sony/p/paused1',
        availability: 'IN_STOCK',
        status: 'PAUSED',
        endDate: null,
        createdById: 'admin-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      detailRes = await request(app).get(`/api/v1/customer/products/${publishedProdId}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.offers).toHaveLength(1);
      expect(detailRes.body.data.offers[0].id).toBe('offer-sony-amazon');

      // Pause the last active offer -> product disappears immediately
      const activeOffer = store.offers.find((o: any) => o.id === 'offer-sony-amazon');
      activeOffer.status = 'PAUSED';

      const listAfterPause = await request(app).get('/api/v1/customer/products');
      expect(listAfterPause.body.data.items.some((p: any) => p.id === publishedProdId)).toBe(false);
      const detailAfterPause = await request(app).get(`/api/v1/customer/products/${publishedProdId}`);
      expect(detailAfterPause.status).toBe(404);

      const catsAfterPause = await request(app).get('/api/v1/customer/products/categories');
      const electronicsCat = catsAfterPause.body.data.find((c: any) => c.id === 'cat-electronics');
      expect(electronicsCat._count.products).toBe(0);

      // Restore to PUBLISHED, then make OUT_OF_STOCK -> hidden immediately
      activeOffer.status = 'PUBLISHED';
      activeOffer.availability = 'OUT_OF_STOCK';
      expect((await request(app).get(`/api/v1/customer/products/${publishedProdId}`)).status).toBe(404);

      // Restore IN_STOCK, then expire -> hidden immediately
      activeOffer.availability = 'IN_STOCK';
      activeOffer.endDate = new Date(Date.now() - 1000);
      expect((await request(app).get(`/api/v1/customer/products/${publishedProdId}`)).status).toBe(404);
    });
  });
});

