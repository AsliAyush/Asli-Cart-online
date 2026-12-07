import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OfferRepository } from '../src/repositories/offer.repository.js';
import { extractMerchantCanonicalIdentity } from '../src/utils/merchantCanonicalIdentity.js';
import { buildMockPrisma, createMockStore, type MockStore } from './mockPrisma.js';

describe('Phase 2.5.3.1 OfferRepository Keyset Pagination & Lifecycle Duplicate Detection', () => {
  let store: MockStore;
  let mockPrisma: any;
  let repo: OfferRepository;

  beforeEach(() => {
    store = createMockStore();
    mockPrisma = buildMockPrisma(store);
    repo = new OfferRepository();
  });

  function pushOffer(overrides: Record<string, any>) {
    const index = store.offers.length;
    const id = overrides.id ?? `offer-${String(index).padStart(5, '0')}`;
    store.offers.push({
      id,
      productId: overrides.productId ?? `prod-${index}`,
      merchantId: overrides.merchantId ?? 'merch-amazon',
      title: overrides.title ?? `Offer ${index}`,
      originalPrice: 10000,
      sellingPrice: 8000,
      discountPercentage: 20,
      currency: 'INR',
      originalUrl: overrides.originalUrl ?? `https://www.amazon.in/dp/B0PAG${String(index).padStart(5, '0')}`,
      status: overrides.status ?? 'DRAFT',
      availability: 'IN_STOCK',
      createdById: 'pm-1',
      createdAt: new Date(Date.now() + index * 1000),
      updatedAt: new Date(Date.now() + index * 1000),
    });
  }

  it('finds canonical duplicate beyond 200+ candidate rows via keyset batches without false skips', async () => {
    // Seed 450 Amazon offers containing '%' so every row enters the broad batch scan
    for (let i = 0; i < 450; i++) {
      pushOffer({
        id: `offer-${String(i).padStart(5, '0')}`,
        originalUrl:
          i === 445
            ? 'https://www.amazon.in/dp/B0TARGET45?utm_source=legacy%20feed'
            : `https://www.amazon.in/dp/B0NOISE${String(i).padStart(3, '0')}?utm_source=legacy%20feed`,
      });
    }

    const findManySpy = vi.spyOn(mockPrisma.offer, 'findMany');
    const identity = extractMerchantCanonicalIdentity(
      'https://amazon.in/gp/product/B0TARGET45?tag=new-check',
      'amazon'
    );

    const found = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: identity,
      rawUrl: 'https://amazon.in/gp/product/B0TARGET45?tag=new-check',
      db: mockPrisma,
    });

    expect(found).not.toBeNull();
    expect(found!.id).toBe('offer-00445');
    expect(findManySpy).toHaveBeenCalledTimes(3); // batches: 0..199, 200..399, 400..449
  });

  it('does not skip row at position 200 when an earlier candidate row is deleted between batches', async () => {
    for (let i = 0; i < 250; i++) {
      pushOffer({
        id: `offer-${String(i).padStart(5, '0')}`,
        originalUrl:
          i === 200
            ? 'https://www.amazon.in/dp/B0BOUND200?utm_source=percent%20tag'
            : `https://www.amazon.in/dp/B0ITEM${String(i).padStart(4, '0')}?utm_source=percent%20tag`,
      });
    }

    const origFindMany = mockPrisma.offer.findMany;
    let callNum = 0;
    mockPrisma.offer.findMany = async (args: any) => {
      const result = await origFindMany(args);
      callNum += 1;
      if (callNum === 1) {
        // Delete 5 earlier rows including batch-end anchor row (#10 and #199) between Batch 1 and Batch 2
        store.offers = store.offers.filter(
          (o) => !['offer-00010', 'offer-00020', 'offer-00050', 'offer-00100', 'offer-00199'].includes(o.id)
        );
      }
      return result;
    };

    const identity = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0BOUND200', 'amazon');
    const found = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: identity,
      rawUrl: 'https://www.amazon.in/dp/B0BOUND200',
      db: mockPrisma,
    });

    expect(found).not.toBeNull();
    expect(found!.id).toBe('offer-00200');
  });

  it('does not skip target when an earlier candidate URL is mutated between batches', async () => {
    for (let i = 0; i < 230; i++) {
      pushOffer({
        id: `offer-${String(i).padStart(5, '0')}`,
        originalUrl:
          i === 205
            ? 'https://www.amazon.in/dp/B0EDITB205?utm_source=percent%20tag'
            : `https://www.amazon.in/dp/B0EDN${String(i).padStart(5, '0')}?utm_source=percent%20tag`,
      });
    }

    const origFindMany = mockPrisma.offer.findMany;
    let callNum = 0;
    mockPrisma.offer.findMany = async (args: any) => {
      const result = await origFindMany(args);
      callNum += 1;
      if (callNum === 1) {
        // Mutate earlier candidate so it drops out of the filter between batches
        const row = store.offers.find((o) => o.id === 'offer-00005');
        if (row) row.originalUrl = 'https://www.amazon.in/dp/B0MOVEDOUT';
      }
      return result;
    };

    const identity = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0EDITB205', 'amazon');
    const found = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: identity,
      rawUrl: 'https://www.amazon.in/dp/B0EDITB205',
      db: mockPrisma,
    });

    expect(found).not.toBeNull();
    expect(found!.id).toBe('offer-00205');
  });

  it('matches Amazon URL formats and tracking variations while respecting Flipkart PID and merchant isolation', async () => {
    pushOffer({
      id: 'amz-gp-aw',
      merchantId: 'merch-amazon',
      originalUrl: 'https://www.amazon.in/gp/aw/d/B0VARFMT01?tag=partner-21&utm_campaign=fall',
      status: 'PUBLISHED',
    });
    pushOffer({
      id: 'fk-pid-a',
      merchantId: 'merch-flipkart',
      originalUrl: 'https://www.flipkart.com/phone/p/itmfk00001?pid=MOBPID0001',
      status: 'APPROVED',
    });

    const amzCheck = extractMerchantCanonicalIdentity('https://amazon.in/dp/B0VARFMT01?gclid=abc', 'amazon');
    const amzFound = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: amzCheck,
      db: mockPrisma,
    });
    expect(amzFound?.id).toBe('amz-gp-aw');

    // Different Flipkart PID does not collide
    const fkPidB = extractMerchantCanonicalIdentity(
      'https://www.flipkart.com/phone/p/itmfk00001?pid=MOBPID0002',
      'flipkart'
    );
    expect(
      await repo.findDuplicateByCanonicalIdentity({
        merchantId: 'merch-flipkart',
        merchantSlug: 'flipkart',
        canonicalIdentity: fkPidB,
        db: mockPrisma,
      })
    ).toBeNull();

    // Same Flipkart PID collides
    const fkPidASame = extractMerchantCanonicalIdentity(
      'https://www.flipkart.com/renamed-slug/p/itmfk00001?pid=MOBPID0001&otracker=browse',
      'flipkart'
    );
    expect(
      (
        await repo.findDuplicateByCanonicalIdentity({
          merchantId: 'merch-flipkart',
          merchantSlug: 'flipkart',
          canonicalIdentity: fkPidASame,
          db: mockPrisma,
        })
      )?.id
    ).toBe('fk-pid-a');
  });

  it('participates DRAFT/PENDING_APPROVAL/APPROVED/PUBLISHED/PAUSED in duplicate prevention while excluding REJECTED and EXPIRED', async () => {
    // Non-blocking statuses
    pushOffer({
      id: 'offer-rejected',
      merchantId: 'merch-amazon',
      originalUrl: 'https://www.amazon.in/dp/B0LIFE0001',
      status: 'REJECTED',
    });
    pushOffer({
      id: 'offer-expired',
      merchantId: 'merch-amazon',
      originalUrl: 'https://www.amazon.in/dp/B0LIFE0001?tag=exp',
      status: 'EXPIRED',
    });

    const lifeIdentity = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0LIFE0001', 'amazon');
    expect(
      await repo.findDuplicateByCanonicalIdentity({
        merchantId: 'merch-amazon',
        merchantSlug: 'amazon',
        canonicalIdentity: lifeIdentity,
        db: mockPrisma,
      })
    ).toBeNull();

    // Every active lifecycle status must block duplicates
    for (const activeStatus of ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PUBLISHED', 'PAUSED'] as const) {
      store.offers = [];
      pushOffer({
        id: `offer-${activeStatus.toLowerCase()}`,
        merchantId: 'merch-amazon',
        originalUrl: 'https://www.amazon.in/dp/B0LIFE0002',
        status: activeStatus,
      });

      const id2 = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0LIFE0002', 'amazon');
      const match = await repo.findDuplicateByCanonicalIdentity({
        merchantId: 'merch-amazon',
        merchantSlug: 'amazon',
        canonicalIdentity: id2,
        db: mockPrisma,
      });
      expect(match?.status).toBe(activeStatus);
    }
  });

  it('uses indexed canonicalKey findFirst fast-path without keyset scan when populated, while retaining NULL legacy fallback', async () => {
    pushOffer({
      id: 'offer-indexed',
      merchantId: 'merch-amazon',
      originalUrl: 'https://www.amazon.in/dp/B0IDXFAST1',
      status: 'PUBLISHED',
    });
    store.offers[0].canonicalKey = 'amazon:asin:B0IDXFAST1';
    store.offers[0].canonicalUrl = 'https://www.amazon.in/dp/B0IDXFAST1';

    const findFirstSpy = vi.spyOn(mockPrisma.offer, 'findFirst');
    const findManySpy = vi.spyOn(mockPrisma.offer, 'findMany');

    const indexedIdentity = extractMerchantCanonicalIdentity(
      'https://amazon.in/gp/product/B0IDXFAST1?tag=test',
      'amazon'
    );
    const indexedMatch = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: indexedIdentity,
      db: mockPrisma,
    });

    expect(indexedMatch?.id).toBe('offer-indexed');
    expect(findFirstSpy).toHaveBeenCalledTimes(1);
    expect(findManySpy).not.toHaveBeenCalled();

    // Legacy row with canonicalKey: null still gets caught safely via fallback scan
    store.offers.push({
      id: 'offer-legacy-null',
      productId: 'prod-leg',
      merchantId: 'merch-amazon',
      title: 'Legacy Null Offer',
      originalPrice: 10000,
      sellingPrice: 8000,
      discountPercentage: 20,
      currency: 'INR',
      originalUrl: 'https://www.amazon.in/dp/B0LEGNULL1?tag=old',
      canonicalKey: null,
      canonicalUrl: null,
      status: 'APPROVED',
      availability: 'IN_STOCK',
      createdById: 'pm-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const legacyIdentity = extractMerchantCanonicalIdentity('https://amazon.in/dp/B0LEGNULL1', 'amazon');
    const legacyMatch = await repo.findDuplicateByCanonicalIdentity({
      merchantId: 'merch-amazon',
      merchantSlug: 'amazon',
      canonicalIdentity: legacyIdentity,
      db: mockPrisma,
    });

    expect(legacyMatch?.id).toBe('offer-legacy-null');
    expect(findFirstSpy).toHaveBeenCalledTimes(2);
    expect(findManySpy).toHaveBeenCalledTimes(1);
  });
});
