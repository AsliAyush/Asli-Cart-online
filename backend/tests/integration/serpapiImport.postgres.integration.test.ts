import { execFileSync } from 'child_process';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { SerpApiDiscoveryService } from '../../src/services/serpapiDiscovery.service.js';
import { ProductRepository } from '../../src/repositories/product.repository.js';
import { OfferRepository } from '../../src/repositories/offer.repository.js';
import { CategoryRepository } from '../../src/repositories/category.repository.js';
import { MerchantRepository } from '../../src/repositories/merchant.repository.js';
import { AuditLogRepository } from '../../src/repositories/auditLog.repository.js';
import { PriceHistoryRepository } from '../../src/repositories/priceHistory.repository.js';
import { AffiliateLinkRepository } from '../../src/repositories/affiliateLink.repository.js';
import { ProductService } from '../../src/services/product.service.js';
import { OfferService } from '../../src/services/offer.service.js';
import { PricingService } from '../../src/services/pricing.service.js';
import { DistributedLockManager } from '../../src/infra/lock/distributedLock.js';
import { cuelinksClient } from '../../src/infra/integrations/cuelinks/cuelinksClient.js';
import { cuelinksLinkConversionService } from '../../src/services/cuelinksLinkConversion.service.js';

function isVerifiedIsolatedLocalPostgresUrl(rawUrl?: string): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host.includes('neon.tech')) return false;
    return ['localhost', '127.0.0.1', '::1', 'postgres-test'].includes(host);
  } catch {
    return false;
  }
}

function buildSchemaScopedUrl(baseUrl: string, schemaName: string): string {
  const parsed = new URL(baseUrl);
  parsed.searchParams.set('schema', schemaName);
  return parsed.toString();
}

const rawTestPgUrl = process.env.TEST_POSTGRES_URL;
const canRunPostgresIntegration = isVerifiedIsolatedLocalPostgresUrl(rawTestPgUrl);

describe.skipIf(!canRunPostgresIntegration)(
  'Phase 2B Real PostgreSQL Integration Suite (Isolated Ephemeral Schema)',
  () => {
    const ephemeralSchema = `aslicart_serpapi_2b_${Date.now()}`;
    let pgClient: PrismaClient;
    let service: SerpApiDiscoveryService;
    let lockManager: DistributedLockManager;
    const savedRedisUrl = process.env.REDIS_URL;

    beforeAll(async () => {
      const schemaUrl = buildSchemaScopedUrl(rawTestPgUrl!, ephemeralSchema);
      pgClient = new PrismaClient({
        datasources: { db: { url: schemaUrl } },
      });

      await pgClient.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${ephemeralSchema}"`);

      const prismaCliEntry = path.resolve(process.cwd(), 'node_modules/prisma/build/index.js');
      const schemaPath = path.resolve(process.cwd(), 'prisma/schema.prisma');
      execFileSync(
        process.execPath,
        [prismaCliEntry, 'migrate', 'deploy', `--schema=${schemaPath}`],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATABASE_URL: schemaUrl,
            DIRECT_URL: schemaUrl,
          },
          encoding: 'utf8',
        }
      );

      // Seed roles, user, category, and verified active merchants
      const seedSql = `
        INSERT INTO "roles" ("id", "name", "isSystem", "updatedAt")
        VALUES ('role-pm-2b', 'PRODUCT_MANAGER', false, NOW());
        INSERT INTO "users" ("id", "fullName", "email", "passwordHash", "roleId", "updatedAt")
        VALUES ('user-pm-2b', 'PM Import Integration', 'pm2b-pg@aslicart.local', 'hash', 'role-pm-2b', NOW());
        INSERT INTO "categories" ("id", "name", "slug", "isActive", "updatedAt")
        VALUES ('cat-2b-elec', 'Electronics', 'electronics', true, NOW());
        INSERT INTO "merchants" ("id", "name", "slug", "websiteUrl", "isActive", "updatedAt")
        VALUES
          ('merch-2b-amz', 'Amazon India', 'amazon', 'https://www.amazon.in', true, NOW()),
          ('merch-2b-fk', 'Flipkart', 'flipkart', 'https://www.flipkart.com', true, NOW());
      `;
      for (const stmt of seedSql
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)) {
        await pgClient.$executeRawUnsafe(stmt);
      }

      const productRepo = new ProductRepository();
      const offerRepo = new OfferRepository();
      const categoryRepo = new CategoryRepository();
      const merchantRepo = new MerchantRepository();
      const auditRepo = new AuditLogRepository();
      const priceHistoryRepo = new PriceHistoryRepository();
      const affiliateRepo = new AffiliateLinkRepository();
      const pricingSvc = new PricingService(priceHistoryRepo, productRepo, offerRepo);
      lockManager = new DistributedLockManager();

      const productSvc = new ProductService(productRepo, categoryRepo, auditRepo);
      const offerSvc = new OfferService(
        offerRepo,
        productRepo,
        merchantRepo,
        priceHistoryRepo,
        affiliateRepo,
        auditRepo,
        pricingSvc,
        lockManager
      );

      service = new SerpApiDiscoveryService({
        categoryRepo,
        merchantRepo,
        productRepo,
        offerRepo,
        productSvc,
        offerSvc,
        auditRepo,
        db: pgClient,
        lockManager,
      });
    }, 30000);

    beforeEach(() => {
      process.env.REDIS_URL = '';
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      if (savedRedisUrl === undefined) {
        delete process.env.REDIS_URL;
      } else {
        process.env.REDIS_URL = savedRedisUrl;
      }
      if (pgClient) {
        await pgClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${ephemeralSchema}" CASCADE`);
        await pgClient.$disconnect();
      }
    });

    it('1. atomically persists CREATE_NEW_PRODUCT + DRAFT Offer + PriceHistory + AuditLog and rejects canonical duplicates', async () => {
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

      const imported = await service.importDiscovery(
        {
          mode: 'CREATE_NEW_PRODUCT',
          product: {
            name: 'Sony WH-1000XM5 PG Test',
            brand: 'Sony',
            categoryId: 'cat-2b-elec',
            mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
            specifications: { color: 'Black' },
          },
          selectedOffer: {
            merchantId: 'merch-2b-amz',
            merchantSlug: 'amazon',
            title: 'Sony WH-1000XM5 Amazon Offer',
            resolvedUrl: 'https://www.amazon.in/dp/B0PGIMP001?tag=testref',
            sellingPrice: 24990,
            originalPrice: 34990,
            currency: 'INR',
          },
        },
        'user-pm-2b'
      );

      expect(imported.createdNewProduct).toBe(true);
      expect(imported.product.status).toBe('DRAFT');
      expect(imported.offer.status).toBe('DRAFT');
      expect(imported.offer.canonicalKey).toBe('amazon:asin:B0PGIMP001');
      expect(imported.offer.originalUrl).toBe('https://www.amazon.in/dp/B0PGIMP001?tag=testref');
      expect(imported.offer.affiliateUrl).toBeNull();

      const phRows = await pgClient.priceHistory.findMany({
        where: { offerId: imported.offer.id },
      });
      expect(phRows).toHaveLength(1);
      expect(phRows[0].source).toBe('serpapi_discovery');

      const auditRows = await pgClient.auditLog.findMany({
        where: { entityId: imported.offer.id, action: 'discovery.serpapi_import' },
      });
      expect(auditRows).toHaveLength(1);

      // Re-importing same canonical ASIN with different query parameters fails with 409
      await expect(
        service.importDiscovery(
          {
            mode: 'CREATE_NEW_PRODUCT',
            product: {
              name: 'Sony WH-1000XM5 Duplicate Attempt',
              categoryId: 'cat-2b-elec',
              mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
            },
            selectedOffer: {
              merchantId: 'merch-2b-amz',
              merchantSlug: 'amazon',
              title: 'Duplicate ASIN Offer',
              resolvedUrl: 'https://amazon.in/gp/product/B0PGIMP001?utm_source=dup',
              sellingPrice: 23990,
              useSellingPriceAsOriginalPrice: true,
              currency: 'INR',
            },
          },
          'user-pm-2b'
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      // Ensure failed duplicate did NOT leave behind an orphaned Product
      const orphan = await pgClient.product.findFirst({
        where: { name: 'Sony WH-1000XM5 Duplicate Attempt' },
      });
      expect(orphan).toBeNull();
    });

    it('2. attaches DRAFT Offer with AffiliateLink to existing PUBLISHED Product without altering Product status', async () => {
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockResolvedValueOnce({
        originalUrl: 'https://www.flipkart.com/xm5/p/itm99?pid=FKPGIMP002',
        affiliateUrl: 'https://links.cuelinks.com/short/fk-pg-2b',
        affiliated: true,
        conversionStatus: 'CONVERTED',
      });

      const publishedProd = await pgClient.product.create({
        data: {
          name: 'Published Target Phone PG',
          slug: 'published-target-phone-pg',
          categoryId: 'cat-2b-elec',
          mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
          status: 'PUBLISHED',
          createdById: 'user-pm-2b',
        },
      });

      const attached = await service.importDiscovery(
        {
          mode: 'ATTACH_TO_EXISTING_PRODUCT',
          existingProductId: publishedProd.id,
          selectedOffer: {
            merchantId: 'merch-2b-fk',
            merchantSlug: 'flipkart',
            title: 'Flipkart Offer on Published Phone',
            resolvedUrl: 'https://www.flipkart.com/xm5/p/itm99?pid=FKPGIMP002&otracker=s',
            sellingPrice: 49999,
            useSellingPriceAsOriginalPrice: true,
            currency: 'INR',
          },
        },
        'user-pm-2b'
      );

      expect(attached.attachedToExistingProduct).toBe(true);
      expect(attached.offer.status).toBe('DRAFT');
      expect(attached.offer.affiliateUrl).toBe('https://links.cuelinks.com/short/fk-pg-2b');
      expect(attached.offer.originalUrl).toBe(
        'https://www.flipkart.com/xm5/p/itm99?pid=FKPGIMP002&otracker=s'
      );

      const refreshedProd = await pgClient.product.findUnique({ where: { id: publishedProd.id } });
      expect(refreshedProd?.status).toBe('PUBLISHED');

      const affiliateRows = await pgClient.affiliateLink.findMany({
        where: { offerId: attached.offer.id },
      });
      expect(affiliateRows).toHaveLength(1);
      expect(affiliateRows[0].affiliateUrl).toBe('https://links.cuelinks.com/short/fk-pg-2b');
    });

    it('3. allows re-import after REJECTED offer and enforces partial unique index under concurrent DB races', async () => {
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

      const first = await service.importDiscovery(
        {
          mode: 'CREATE_NEW_PRODUCT',
          product: {
            name: 'Reimportable Product PG',
            categoryId: 'cat-2b-elec',
            mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
          },
          selectedOffer: {
            merchantId: 'merch-2b-amz',
            title: 'First Draft Offer',
            resolvedUrl: 'https://www.amazon.in/dp/B0PGRMP003',
            sellingPrice: 12000,
            originalPrice: 15000,
            currency: 'INR',
          },
        },
        'user-pm-2b'
      );

      // Mark first offer REJECTED (historical lifecycle)
      await pgClient.offer.update({
        where: { id: first.offer.id },
        data: { status: 'REJECTED', rejectionReason: 'Price mismatch' },
      });

      // Re-importing same canonical ASIN succeeds cleanly while REJECTED row remains preserved
      const reimported = await service.importDiscovery(
        {
          mode: 'ATTACH_TO_EXISTING_PRODUCT',
          existingProductId: first.product.id,
          selectedOffer: {
            merchantId: 'merch-2b-amz',
            title: 'Fresh Draft Offer After Rejection',
            resolvedUrl: 'https://www.amazon.in/dp/B0PGRMP003?tag=reimport',
            sellingPrice: 11500,
            originalPrice: 15000,
            currency: 'INR',
          },
        },
        'user-pm-2b'
      );
      expect(reimported.offer.status).toBe('DRAFT');

      // Simulate concurrent race on distinct new ASIN bypassing app lock
      const altLockMgr = new DistributedLockManager();
      const raceServiceB = new SerpApiDiscoveryService({
        categoryRepo: new CategoryRepository(),
        merchantRepo: new MerchantRepository(),
        productRepo: new ProductRepository(),
        offerRepo: new OfferRepository(),
        productSvc: new ProductService(
          new ProductRepository(),
          new CategoryRepository(),
          new AuditLogRepository()
        ),
        offerSvc: new OfferService(
          new OfferRepository(),
          new ProductRepository(),
          new MerchantRepository(),
          new PriceHistoryRepository(),
          new AffiliateLinkRepository(),
          new AuditLogRepository(),
          new PricingService(),
          altLockMgr
        ),
        auditRepo: new AuditLogRepository(),
        db: pgClient,
        lockManager: altLockMgr,
      });

      const racePayload = {
        mode: 'CREATE_NEW_PRODUCT' as const,
        product: {
          name: 'Concurrent Race Product PG',
          categoryId: 'cat-2b-elec',
          mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
        },
        selectedOffer: {
          merchantId: 'merch-2b-amz',
          title: 'Concurrent ASIN Offer',
          resolvedUrl: 'https://www.amazon.in/dp/B0PGRACE04',
          sellingPrice: 9999,
          originalPrice: 12999,
          currency: 'INR',
        },
      };

      const [resA, resB] = await Promise.allSettled([
        service.importDiscovery(racePayload, 'user-pm-2b'),
        raceServiceB.importDiscovery(racePayload, 'user-pm-2b'),
      ]);

      const successes = [resA, resB].filter((r) => r.status === 'fulfilled');
      const failures = [resA, resB].filter((r) => r.status === 'rejected');
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect((failures[0] as PromiseRejectedResult).reason?.statusCode).toBe(409);

      const committedOffers = await pgClient.offer.findMany({
        where: { canonicalKey: 'amazon:asin:B0PGRACE04' },
      });
      const committedProducts = await pgClient.product.findMany({
        where: { name: 'Concurrent Race Product PG' },
      });
      expect(committedOffers).toHaveLength(1);
      expect(committedProducts).toHaveLength(1);
      expect(committedOffers[0].productId).toBe(committedProducts[0].id);
    });

    it('4. rolls back newly created Product, Offer, PriceHistory, and AuditLog when Offer creation fails inside Prisma transaction', async () => {
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);

      // Snapshot exact table counts prior to failed transactional imports
      const countsBefore = {
        products: await pgClient.product.count(),
        offers: await pgClient.offer.count(),
        priceHistories: await pgClient.priceHistory.count(),
        auditLogs: await pgClient.auditLog.count(),
      };

      // 4a. Force offerRepo.create() to fail AFTER Product + product.create AuditLog insert inside tx
      const failingOfferRepo = new OfferRepository();
      vi.spyOn(failingOfferRepo, 'create').mockRejectedValueOnce(
        new Error('Simulated DB error during Offer insert')
      );
      const failingLockMgr = new DistributedLockManager();
      const failingSvc = new SerpApiDiscoveryService({
        categoryRepo: new CategoryRepository(),
        merchantRepo: new MerchantRepository(),
        productRepo: new ProductRepository(),
        offerRepo: failingOfferRepo,
        productSvc: new ProductService(
          new ProductRepository(),
          new CategoryRepository(),
          new AuditLogRepository()
        ),
        offerSvc: new OfferService(
          failingOfferRepo,
          new ProductRepository(),
          new MerchantRepository(),
          new PriceHistoryRepository(),
          new AffiliateLinkRepository(),
          new AuditLogRepository(),
          new PricingService(),
          failingLockMgr
        ),
        auditRepo: new AuditLogRepository(),
        db: pgClient,
        lockManager: failingLockMgr,
      });

      await expect(
        failingSvc.importDiscovery(
          {
            mode: 'CREATE_NEW_PRODUCT',
            product: {
              name: 'Rollback Failed Offer PG',
              categoryId: 'cat-2b-elec',
              mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
            },
            selectedOffer: {
              merchantId: 'merch-2b-amz',
              title: 'Failing Offer Triggering Rollback',
              resolvedUrl: 'https://www.amazon.in/dp/B0PGRBK005',
              sellingPrice: 14999,
              originalPrice: 19999,
              currency: 'INR',
            },
          },
          'user-pm-2b'
        )
      ).rejects.toThrow('Simulated DB error during Offer insert');

      // Verify full PostgreSQL transaction rollback (zero Product, Offer, PriceHistory, or AuditLog left behind)
      expect(await pgClient.product.findFirst({ where: { name: 'Rollback Failed Offer PG' } })).toBeNull();
      expect(await pgClient.offer.findFirst({ where: { canonicalKey: 'amazon:asin:B0PGRBK005' } })).toBeNull();
      expect(await pgClient.product.count()).toBe(countsBefore.products);
      expect(await pgClient.offer.count()).toBe(countsBefore.offers);
      expect(await pgClient.priceHistory.count()).toBe(countsBefore.priceHistories);
      expect(await pgClient.auditLog.count()).toBe(countsBefore.auditLogs);

      // 4b. Hit real PostgreSQL partial unique index P2002 AFTER createProduct() inside tx
      const existingWinner = await service.importDiscovery(
        {
          mode: 'CREATE_NEW_PRODUCT',
          product: {
            name: 'Existing Winner B0PGRBK006',
            categoryId: 'cat-2b-elec',
            mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
          },
          selectedOffer: {
            merchantId: 'merch-2b-amz',
            title: 'Winner Offer B0PGRBK006',
            resolvedUrl: 'https://www.amazon.in/dp/B0PGRBK006',
            sellingPrice: 18999,
            originalPrice: 22999,
            currency: 'INR',
          },
        },
        'user-pm-2b'
      );
      expect(existingWinner.offer.id).toBeTruthy();

      const countsAfterWinner = {
        products: await pgClient.product.count(),
        offers: await pgClient.offer.count(),
        priceHistories: await pgClient.priceHistory.count(),
        auditLogs: await pgClient.auditLog.count(),
      };

      // Bypass app duplicate pre-checks to simulate stale-lock race hitting PostgreSQL P2002 post-Product-insert
      const bypassRepo = new OfferRepository();
      vi.spyOn(bypassRepo, 'findDuplicateByCanonicalIdentity').mockResolvedValue(null);
      const bypassLockMgr = new DistributedLockManager();
      const bypassSvc = new SerpApiDiscoveryService({
        categoryRepo: new CategoryRepository(),
        merchantRepo: new MerchantRepository(),
        productRepo: new ProductRepository(),
        offerRepo: bypassRepo,
        productSvc: new ProductService(
          new ProductRepository(),
          new CategoryRepository(),
          new AuditLogRepository()
        ),
        offerSvc: new OfferService(
          bypassRepo,
          new ProductRepository(),
          new MerchantRepository(),
          new PriceHistoryRepository(),
          new AffiliateLinkRepository(),
          new AuditLogRepository(),
          new PricingService(),
          bypassLockMgr
        ),
        auditRepo: new AuditLogRepository(),
        db: pgClient,
        lockManager: bypassLockMgr,
      });

      await expect(
        bypassSvc.importDiscovery(
          {
            mode: 'CREATE_NEW_PRODUCT',
            product: {
              name: 'Rollback P2002 Orphan Product PG',
              categoryId: 'cat-2b-elec',
              mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
            },
            selectedOffer: {
              merchantId: 'merch-2b-amz',
              title: 'Conflicting P2002 Offer',
              resolvedUrl: 'https://www.amazon.in/dp/B0PGRBK006?tag=race',
              sellingPrice: 17999,
              originalPrice: 22999,
              currency: 'INR',
            },
          },
          'user-pm-2b'
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      expect(
        await pgClient.product.findFirst({ where: { name: 'Rollback P2002 Orphan Product PG' } })
      ).toBeNull();
      expect(await pgClient.product.count()).toBe(countsAfterWinner.products);
      expect(await pgClient.offer.count()).toBe(countsAfterWinner.offers);
      expect(await pgClient.priceHistory.count()).toBe(countsAfterWinner.priceHistories);
      expect(await pgClient.auditLog.count()).toBe(countsAfterWinner.auditLogs);
    });
  }
);
