import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { setupTestEnvironment } from './testHelper.js';

let app: any;
let pmToken: string;
let custToken: string;
let adminToken: string;
let testStore: any;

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

describe('Super Admin Product Approval, Rejection, and Publishing Module', () => {
  beforeEach(async () => {
    const env = await setupTestEnvironment();
    pmToken = env.productManagerToken;
    custToken = env.customerToken;
    adminToken = env.superAdminToken;
    testStore = env.store;
    app = createApp();
  });

  async function createDraftProduct(name = 'Apple iPad Air M2') {
    const res = await request(app)
      .post('/api/v1/product-manager/products')
      .set('Authorization', `Bearer ${pmToken}`)
      .send({
        name,
        categoryId: 'cat-electronics',
        mainImage: 'https://m.media-amazon.com/images/I/71ipad.jpg',
        brand: 'Apple',
      });
    return res.body.data.id;
  }

  async function createPublishedOfferForProduct(productId: string) {
    const offer = {
      id: `offer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      productId,
      merchantId: 'merch-amazon',
      title: 'Test Published Offer',
      originalPrice: 60000,
      sellingPrice: 54900,
      discountPercentage: 8.5,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B0TESTPROD1',
      affiliateUrl: null,
      conversionStatus: 'NOT_CONVERTED',
      isAffiliated: false,
      availability: 'IN_STOCK',
      status: 'PUBLISHED',
      endDate: null,
      createdById: 'pm-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    testStore.offers.push(offer);
    return offer.id;
  }

  it('1. Super Admin can list and view products via /api/v1/admin/products', async () => {
    const productId = await createDraftProduct('Admin List Product');

    const listRes = await request(app)
      .get('/api/v1/admin/products')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.success).toBe(true);
    expect(listRes.body.data.items.some((p: any) => p.id === productId)).toBe(true);

    const getRes = await request(app)
      .get(`/api/v1/admin/products/${productId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.body.success).toBe(true);
    expect(getRes.body.data.id).toBe(productId);
  });

  it('2. Super Admin can approve a PENDING_APPROVAL Product without auto-publishing', async () => {
    const productId = await createDraftProduct('Eligible Product Approval');

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    const approveRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.success).toBe(true);
    expect(approveRes.body.data.status).toBe('APPROVED');
    expect(approveRes.body.data.status).not.toBe('PUBLISHED');
  });

  it('3. Super Admin can reject a Product with a mandatory reason; empty reason fails', async () => {
    const productId = await createDraftProduct('Rejection Reason Test');

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    const missingReasonRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(missingReasonRes.status).toBe(400);

    const whitespaceReasonRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: '   ' });
    expect(whitespaceReasonRes.status).toBe(400);

    const rejectRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Image quality is too low for catalog.' });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.success).toBe(true);
    expect(rejectRes.body.data.status).toBe('REJECTED');
  });

  it('4. Super Admin can publish an APPROVED Product', async () => {
    const productId = await createDraftProduct('Publish Flow Product');
    await createPublishedOfferForProduct(productId);

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    const publishRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(publishRes.status).toBe(200);
    expect(publishRes.body.success).toBe(true);
    expect(publishRes.body.data.status).toBe('PUBLISHED');
  });

  it('5. Invalid state transitions fail and repeated approve/publish does not create duplicate audit logs', async () => {
    const productId = await createDraftProduct('Invalid Transition Product');
    await createPublishedOfferForProduct(productId);

    // Cannot approve DRAFT directly
    const approveDraftRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(approveDraftRes.status).toBe(400);

    // Cannot publish DRAFT directly
    const publishDraftRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(publishDraftRes.status).toBe(400);

    // Cannot reject DRAFT directly
    const rejectDraftRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Not submitted yet' });
    expect(rejectDraftRes.status).toBe(400);

    // Submit -> Approve -> Repeat Approve
    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    // Cannot publish PENDING_APPROVAL directly
    const publishPendingRes = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(publishPendingRes.status).toBe(400);

    const firstApprove = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(firstApprove.status).toBe(200);

    const secondApprove = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(secondApprove.status).toBe(400);

    const firstPublish = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(firstPublish.status).toBe(200);

    const secondPublish = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(secondPublish.status).toBe(400);

    // Cannot resubmit PUBLISHED product
    const resubmitPublished = await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);
    expect(resubmitPublished.status).toBe(400);

    const approveLogs = testStore.auditLogs.filter(
      (l: any) => l.entityId === productId && l.action === 'product.approve'
    );
    const publishLogs = testStore.auditLogs.filter(
      (l: any) => l.entityId === productId && l.action === 'product.publish'
    );
    expect(approveLogs).toHaveLength(1);
    expect(publishLogs).toHaveLength(1);
  });

  it('6. RBAC Guard - Product Manager, Customer, and Guests cannot approve, reject, or publish Products', async () => {
    const productId = await createDraftProduct('RBAC Product');

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    // PM blocked from approving own product
    const pmApprove = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${pmToken}`);
    expect(pmApprove.status).toBe(403);

    // PM blocked from rejecting
    const pmReject = await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${pmToken}`)
      .send({ reason: 'Self reject attempt' });
    expect(pmReject.status).toBe(403);

    // PM blocked from publishing
    const pmPublish = await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${pmToken}`);
    expect(pmPublish.status).toBe(403);

    // Customer blocked
    const custApprove = await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${custToken}`);
    expect(custApprove.status).toBe(403);

    // Unauthenticated blocked
    const guestList = await request(app).get('/api/v1/admin/products');
    expect(guestList.status).toBe(401);
  });

  it('7. AuditLog events record actor, entity, states, and rejectionReason accurately', async () => {
    const productId = await createDraftProduct('Audit Trail Product');
    await createPublishedOfferForProduct(productId);

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    await request(app)
      .patch(`/api/v1/admin/products/${productId}/reject`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Missing specifications' });

    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);

    await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);

    await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);

    const productLogs = testStore.auditLogs.filter((l: any) => l.entityId === productId);
    const rejectLog = productLogs.find((l: any) => l.action === 'product.reject');
    const approveLog = productLogs.find((l: any) => l.action === 'product.approve');
    const publishLog = productLogs.find((l: any) => l.action === 'product.publish');

    expect(rejectLog).toBeDefined();
    expect(rejectLog.actorUserId).toBe('admin-1');
    expect(rejectLog.metadata).toEqual({
      previousStatus: 'PENDING_APPROVAL',
      newStatus: 'REJECTED',
      rejectionReason: 'Missing specifications',
    });

    expect(approveLog).toBeDefined();
    expect(approveLog.actorUserId).toBe('admin-1');
    expect(approveLog.metadata).toEqual({
      previousStatus: 'PENDING_APPROVAL',
      newStatus: 'APPROVED',
    });

    expect(publishLog).toBeDefined();
    expect(publishLog.actorUserId).toBe('admin-1');
    expect(publishLog.metadata).toEqual({
      previousStatus: 'APPROVED',
      newStatus: 'PUBLISHED',
    });
  });

  it('8. Customer visibility - DRAFT, PENDING_APPROVAL, APPROVED, REJECTED Products remain hidden until PUBLISHED', async () => {
    const productId = await createDraftProduct('Visibility Gating Laptop');
    await createPublishedOfferForProduct(productId);

    // 1. DRAFT -> hidden
    let listRes = await request(app).get('/api/v1/customer/products?search=Visibility');
    expect(listRes.body.data.items.some((p: any) => p.id === productId)).toBe(false);
    let detailRes = await request(app).get(`/api/v1/customer/products/${productId}`);
    expect(detailRes.status).toBe(404);

    // 2. PENDING_APPROVAL -> hidden
    await request(app)
      .patch(`/api/v1/product-manager/products/${productId}/submit-approval`)
      .set('Authorization', `Bearer ${pmToken}`);
    listRes = await request(app).get('/api/v1/customer/products?search=Visibility');
    expect(listRes.body.data.items.some((p: any) => p.id === productId)).toBe(false);

    // 3. APPROVED -> still hidden until PUBLISHED
    await request(app)
      .patch(`/api/v1/admin/products/${productId}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    listRes = await request(app).get('/api/v1/customer/products?search=Visibility');
    expect(listRes.body.data.items.some((p: any) => p.id === productId)).toBe(false);
    detailRes = await request(app).get(`/api/v1/customer/products/${productId}`);
    expect(detailRes.status).toBe(404);

    // 4. PUBLISHED -> visible to customers
    await request(app)
      .patch(`/api/v1/admin/products/${productId}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    listRes = await request(app).get('/api/v1/customer/products?search=Visibility');
    expect(listRes.body.data.items.some((p: any) => p.id === productId)).toBe(true);
    detailRes = await request(app).get(`/api/v1/customer/products/${productId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.id).toBe(productId);
  });

  it('9. Phase 2.4 Publishing Gate - blocks publishing without at least one valid active in-stock offer', async () => {
    const approveProduct = async (name: string) => {
      const pid = await createDraftProduct(name);
      await request(app)
        .patch(`/api/v1/product-manager/products/${pid}/submit-approval`)
        .set('Authorization', `Bearer ${pmToken}`);
      await request(app)
        .patch(`/api/v1/admin/products/${pid}/approve`)
        .set('Authorization', `Bearer ${adminToken}`);
      return pid;
    };

    // a. Zero offers
    const noOfferPid = await approveProduct('No Offer Product');
    const noOfferRes = await request(app)
      .patch(`/api/v1/admin/products/${noOfferPid}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(noOfferRes.status).toBe(400);
    expect(noOfferRes.body.message).toContain('active, in-stock published merchant offer');

    // b. Only DRAFT offer
    const draftOfferPid = await approveProduct('Draft Offer Only Product');
    testStore.offers.push({
      id: 'offer-draft-only',
      productId: draftOfferPid,
      merchantId: 'merch-amazon',
      title: 'Draft Offer',
      originalPrice: 10000,
      sellingPrice: 8000,
      discountPercentage: 20,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B0DRAFTOFF',
      availability: 'IN_STOCK',
      status: 'DRAFT',
      endDate: null,
      createdById: 'pm-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const draftOfferRes = await request(app)
      .patch(`/api/v1/admin/products/${draftOfferPid}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(draftOfferRes.status).toBe(400);

    // c. Only expired offer
    const expiredOfferPid = await approveProduct('Expired Offer Only Product');
    testStore.offers.push({
      id: 'offer-expired-only',
      productId: expiredOfferPid,
      merchantId: 'merch-amazon',
      title: 'Expired Offer',
      originalPrice: 10000,
      sellingPrice: 8000,
      discountPercentage: 20,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B0EXPIREDOFF',
      availability: 'IN_STOCK',
      status: 'PUBLISHED',
      endDate: new Date(Date.now() - 60 * 60 * 1000),
      createdById: 'pm-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const expiredOfferRes = await request(app)
      .patch(`/api/v1/admin/products/${expiredOfferPid}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(expiredOfferRes.status).toBe(400);

    // d. Only OUT_OF_STOCK offer
    const oosOfferPid = await approveProduct('OOS Offer Only Product');
    testStore.offers.push({
      id: 'offer-oos-only',
      productId: oosOfferPid,
      merchantId: 'merch-amazon',
      title: 'OOS Offer',
      originalPrice: 10000,
      sellingPrice: 8000,
      discountPercentage: 20,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B0OOSOFFER',
      availability: 'OUT_OF_STOCK',
      status: 'PUBLISHED',
      endDate: null,
      createdById: 'pm-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const oosOfferRes = await request(app)
      .patch(`/api/v1/admin/products/${oosOfferPid}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(oosOfferRes.status).toBe(400);

    // e. At least one valid PUBLISHED in-stock offer -> succeeds without auto-publishing DRAFT offer
    const validPid = await approveProduct('Mixed Offer Eligible Product');
    testStore.offers.push(
      {
        id: 'offer-mixed-draft',
        productId: validPid,
        merchantId: 'merch-flipkart',
        title: 'Still Draft Offer',
        originalPrice: 12000,
        sellingPrice: 9500,
        discountPercentage: 20.8,
        currency: 'INR',
        originalUrl: 'https://www.flipkart.com/item/p/123',
        availability: 'IN_STOCK',
        status: 'DRAFT',
        endDate: null,
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'offer-mixed-published',
        productId: validPid,
        merchantId: 'merch-amazon',
        title: 'Valid Published Offer',
        originalPrice: 12000,
        sellingPrice: 9000,
        discountPercentage: 25,
        currency: 'INR',
        originalUrl: 'https://www.amazon.in/dp/B0VALIDMIX',
        availability: 'IN_STOCK',
        status: 'PUBLISHED',
        endDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
        createdById: 'pm-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    );
    const validPublishRes = await request(app)
      .patch(`/api/v1/admin/products/${validPid}/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(validPublishRes.status).toBe(200);
    expect(validPublishRes.body.data.status).toBe('PUBLISHED');

    // Draft offer must NOT be auto-published
    const stillDraft = testStore.offers.find((o: any) => o.id === 'offer-mixed-draft');
    expect(stillDraft.status).toBe('DRAFT');
  });
});
