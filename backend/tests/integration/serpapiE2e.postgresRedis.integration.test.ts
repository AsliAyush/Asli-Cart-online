import { execFileSync } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from 'vitest';
import { PrismaClient, Prisma } from '@prisma/client';
import {
  SerpApiClient,
} from '../../src/infra/integrations/serpapi/serpapiClient.js';
import { SerpApiUrlResolver } from '../../src/infra/integrations/serpapi/serpapiUrlResolver.js';
import { SerpApiGlobalBudgetManager } from '../../src/infra/cache/serpapiBudget.js';
import {
  SerpApiPreviewCache,
  buildSerpApiPreviewCacheKey,
  buildSerpApiPreviewFingerprint,
} from '../../src/infra/cache/serpapiPreviewCache.js';
import { DistributedLockManager } from '../../src/infra/lock/distributedLock.js';
import {
  closeRedisConnection,
  ensureRedisConnection,
} from '../../src/infra/redis/redis.js';
import { SerpApiDiscoveryService } from '../../src/services/serpapiDiscovery.service.js';
import { ProductRepository, type ProductDbClient } from '../../src/repositories/product.repository.js';
import { OfferRepository, type OfferDbClient } from '../../src/repositories/offer.repository.js';
import { CategoryRepository } from '../../src/repositories/category.repository.js';
import { MerchantRepository } from '../../src/repositories/merchant.repository.js';
import { DiscoveredProductRepository } from '../../src/repositories/discoveredProduct.repository.js';
import { AuditLogRepository } from '../../src/repositories/auditLog.repository.js';
import { PriceHistoryRepository } from '../../src/repositories/priceHistory.repository.js';
import { AffiliateLinkRepository } from '../../src/repositories/affiliateLink.repository.js';
import { ProductService } from '../../src/services/product.service.js';
import { OfferService } from '../../src/services/offer.service.js';
import { PricingService } from '../../src/services/pricing.service.js';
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

function isVerifiedIsolatedLocalRedisUrl(rawUrl?: string): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (host.includes('upstash.io')) return false;
    return ['localhost', '127.0.0.1', '::1', 'redis-test'].includes(host);
  } catch {
    return false;
  }
}

function buildSchemaScopedUrl(baseUrl: string, schemaName: string): string {
  const parsed = new URL(baseUrl);
  parsed.searchParams.set('schema', schemaName);
  return parsed.toString();
}

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const rawTestPgUrl = process.env.TEST_POSTGRES_URL;
const rawTestRedisUrl = process.env.TEST_REDIS_URL;
const canRunCombinedE2e =
  isVerifiedIsolatedLocalPostgresUrl(rawTestPgUrl) &&
  isVerifiedIsolatedLocalRedisUrl(rawTestRedisUrl);

describe.skipIf(!canRunCombinedE2e)(
  'Phase 2D.2 Combined PostgreSQL + Redis E2E Integration Suite (Isolated Containers)',
  () => {
    const ephemeralSchema = `aslicart_serpapi_e2e_${Date.now()}`;
    const savedRedisUrl = process.env.REDIS_URL;
    const savedNodeEnv = process.env.NODE_ENV;
    const trackedRedisKeys = new Set<string>();

    let pgClient: PrismaClient;
    let lockManager: DistributedLockManager;
    let previewCache: SerpApiPreviewCache;

    // Schema-scoped repository wrappers forwarding default calls to isolated `pgClient`
    let productRepo: ProductRepository;
    let offerRepo: OfferRepository;
    let categoryRepo: CategoryRepository;
    let merchantRepo: MerchantRepository;
    let discoveredRepo: DiscoveredProductRepository;
    let auditRepo: AuditLogRepository;
    let priceHistoryRepo: PriceHistoryRepository;
    let affiliateRepo: AffiliateLinkRepository;
    let productSvc: ProductService;
    let offerSvc: OfferService;

    function createScopedRepositories(client: PrismaClient) {
      class ScopedProductRepo extends ProductRepository {
        override findMany(params: any, db: ProductDbClient = client) {
          return super.findMany(params, db);
        }
        override findById(id: string, db: ProductDbClient = client) {
          return super.findById(id, db);
        }
        override findBySlug(slug: string, db: ProductDbClient = client) {
          return super.findBySlug(slug, db);
        }
        override create(data: any, db: ProductDbClient = client) {
          return super.create(data, db);
        }
        override update(id: string, data: Prisma.ProductUpdateInput) {
          return client.product.update({
            where: { id },
            data,
            include: { category: true },
          });
        }
      }

      class ScopedOfferRepo extends OfferRepository {
        override findById(id: string, db: OfferDbClient = client) {
          return super.findById(id, db);
        }
        override findDuplicateByCanonicalIdentity(params: any) {
          return super.findDuplicateByCanonicalIdentity({
            ...params,
            db: params.db ?? client,
          });
        }
        override create(data: any, db: OfferDbClient = client) {
          return super.create(data, db);
        }
        override update(id: string, data: Prisma.OfferUpdateInput, db: OfferDbClient = client) {
          return super.update(id, data, db);
        }
      }

      class ScopedCategoryRepo extends CategoryRepository {
        override findAll(db: typeof client | Prisma.TransactionClient = client) {
          return super.findAll(db);
        }
        override findById(id: string, db: typeof client | Prisma.TransactionClient = client) {
          return super.findById(id, db);
        }
        override findBySlug(slug: string, db: typeof client | Prisma.TransactionClient = client) {
          return super.findBySlug(slug, db);
        }
      }

      class ScopedMerchantRepo extends MerchantRepository {
        override findAll(db: typeof client | Prisma.TransactionClient = client) {
          return super.findAll(db);
        }
        override findById(id: string, db: typeof client | Prisma.TransactionClient = client) {
          return super.findById(id, db);
        }
        override findBySlug(slug: string, db: typeof client | Prisma.TransactionClient = client) {
          return super.findBySlug(slug, db);
        }
      }

      class ScopedDiscoveredRepo extends DiscoveredProductRepository {
        override findByExternalId(
          merchantId: string,
          externalId: string,
          db: typeof client | Prisma.TransactionClient = client
        ) {
          return super.findByExternalId(merchantId, externalId, db);
        }
      }

      class ScopedAuditRepo extends AuditLogRepository {
        override create(data: any, db: typeof client | Prisma.TransactionClient = client) {
          return super.create(data, db);
        }
      }

      class ScopedPriceHistoryRepo extends PriceHistoryRepository {
        override create(data: any, db: typeof client | Prisma.TransactionClient = client) {
          return super.create(data, db);
        }
      }

      class ScopedAffiliateRepo extends AffiliateLinkRepository {
        override create(data: any, db: typeof client | Prisma.TransactionClient = client) {
          return super.create(data, db);
        }
      }

      const pRepo = new ScopedProductRepo();
      const oRepo = new ScopedOfferRepo();
      const cRepo = new ScopedCategoryRepo();
      const mRepo = new ScopedMerchantRepo();
      const dRepo = new ScopedDiscoveredRepo();
      const aRepo = new ScopedAuditRepo();
      const phRepo = new ScopedPriceHistoryRepo();
      const afRepo = new ScopedAffiliateRepo();
      const prSvc = new PricingService(phRepo, pRepo, oRepo);

      return {
        pRepo,
        oRepo,
        cRepo,
        mRepo,
        dRepo,
        aRepo,
        phRepo,
        afRepo,
        prSvc,
        pSvc: new ProductService(pRepo, cRepo, aRepo),
        oSvc: new OfferService(oRepo, pRepo, mRepo, phRepo, afRepo, aRepo, prSvc, lockManager),
      };
    }

    function createService(opts?: {
      dailyLimit?: number;
      monthlyLimit?: number;
      budgetPrefix?: string;
      previewLockWaitMs?: number;
      customOfferRepo?: OfferRepository;
      customOfferSvc?: OfferService;
    }) {
      const serpClient = new SerpApiClient({
        enabled: true,
        apiKey: 'phase2d2-e2e-test-secret',
        timeoutMs: 10000,
      });
      const budget = new SerpApiGlobalBudgetManager({
        dailyLimit: opts?.dailyLimit ?? 50,
        monthlyLimit: opts?.monthlyLimit ?? 500,
        keyPrefix: opts?.budgetPrefix ?? `it:e2e:budget:${crypto.randomUUID()}`,
      });
      const svc = new SerpApiDiscoveryService({
        client: serpClient,
        urlResolver: new SerpApiUrlResolver(serpClient),
        categoryRepo,
        merchantRepo,
        productRepo,
        offerRepo: opts?.customOfferRepo ?? offerRepo,
        discoveredProductRepo: discoveredRepo,
        productSvc,
        offerSvc: opts?.customOfferSvc ?? offerSvc,
        auditRepo,
        db: pgClient,
        previewCache,
        lockManager,
        globalBudget: budget,
        previewLockWaitMs: opts?.previewLockWaitMs ?? 0,
      });

      return { svc, budget };
    }

    beforeAll(async () => {
      process.env.REDIS_URL = rawTestRedisUrl;
      process.env.NODE_ENV = 'test';
      await closeRedisConnection();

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

      const seedSql = `
        INSERT INTO "roles" ("id", "name", "isSystem", "updatedAt")
        VALUES
          ('role-pm-2d2', 'PRODUCT_MANAGER', false, NOW()),
          ('role-admin-2d2', 'SUPER_ADMIN', true, NOW());
        INSERT INTO "users" ("id", "fullName", "email", "passwordHash", "roleId", "updatedAt")
        VALUES
          ('user-pm-2d2', 'PM E2E', 'pm2d2@aslicart.local', 'hash', 'role-pm-2d2', NOW()),
          ('user-admin-2d2', 'Admin E2E', 'admin2d2@aslicart.local', 'hash', 'role-admin-2d2', NOW());
        INSERT INTO "categories" ("id", "name", "slug", "isActive", "updatedAt")
        VALUES ('cat-2d2-elec', 'Electronics', 'electronics', true, NOW());
        INSERT INTO "merchants" ("id", "name", "slug", "websiteUrl", "isActive", "updatedAt")
        VALUES
          ('merch-2d2-amz', 'Amazon India', 'amazon', 'https://www.amazon.in', true, NOW()),
          ('merch-2d2-fk', 'Flipkart', 'flipkart', 'https://www.flipkart.com', true, NOW());
      `;
      for (const stmt of seedSql
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)) {
        await pgClient.$executeRawUnsafe(stmt);
      }

      lockManager = new DistributedLockManager();
      previewCache = new SerpApiPreviewCache({ ttlSeconds: 120 });

      const scoped = createScopedRepositories(pgClient);
      productRepo = scoped.pRepo;
      offerRepo = scoped.oRepo;
      categoryRepo = scoped.cRepo;
      merchantRepo = scoped.mRepo;
      discoveredRepo = scoped.dRepo;
      auditRepo = scoped.aRepo;
      priceHistoryRepo = scoped.phRepo;
      affiliateRepo = scoped.afRepo;
      productSvc = scoped.pSvc;
      offerSvc = scoped.oSvc;
    }, 30000);

    beforeEach(async () => {
      process.env.REDIS_URL = rawTestRedisUrl;
      process.env.NODE_ENV = 'test';
      vi.restoreAllMocks();
      await ensureRedisConnection();
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      const client = await ensureRedisConnection();
      if (client && client.status === 'ready' && trackedRedisKeys.size > 0) {
        await client.del(...Array.from(trackedRedisKeys));
      }
      trackedRedisKeys.clear();
    });

    afterAll(async () => {
      await closeRedisConnection();
      if (savedRedisUrl === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = savedRedisUrl;

      if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = savedNodeEnv;

      if (pgClient) {
        await pgClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${ephemeralSchema}" CASCADE`);
        await pgClient.$disconnect();
      }
    });

    it('1, 3, 6 & 7. executes preview with real Redis cache & global budget (0 cost on hit), imports into PostgreSQL DRAFT, and completes approval -> publish workflow', async () => {
      const budgetPrefix = `it:e2e:b1:${crypto.randomUUID()}`;
      const cacheScope = `e2e_scope_${crypto.randomUUID()}`;
      const { svc, budget } = createService({ dailyLimit: 10, monthlyLimit: 50, budgetPrefix });

      const keys = budget.getKeyNames();
      trackedRedisKeys.add(keys.dailyKey);
      trackedRedisKeys.add(keys.monthlyKey);

      const fp = buildSerpApiPreviewFingerprint({
        query: 'Sony WH-1000XM5 E2E',
        categoryId: 'cat-2d2-elec',
        gl: 'in',
        hl: 'en',
        location: null,
        currency: 'INR',
        minPrice: null,
        maxPrice: null,
        minRating: null,
        allowedMerchants: null,
        pageToken: null,
        start: null,
        num: null,
        maxProducts: 10,
        maxSearchRequests: 1,
        maxProductLookups: 5,
        scope: cacheScope,
      });
      const cacheKey = buildSerpApiPreviewCacheKey(fp);
      trackedRedisKeys.add(cacheKey);
      trackedRedisKeys.add(`lock:serpapi:preview:v1:${fp}`);

      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        const parsed = new URL(url);
        if (parsed.searchParams.get('engine') === 'google_shopping') {
          return mockJsonResponse({
            search_metadata: { id: 's_2d2_1', status: 'Success' },
            shopping_results: [
              {
                position: 1,
                title: 'Sony WH-1000XM5 E2E Headphones',
                price: '₹24,990',
                old_price: '₹34,990',
                extracted_price: 24990,
                extracted_old_price: 34990,
                thumbnail: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
                product_id: 'gp-2d2-xm5',
                product_link: 'https://www.google.co.in/shopping/product/gp-2d2-xm5',
              },
            ],
          });
        }
        return mockJsonResponse({
          sellers_results: {
            online_sellers: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B02D2XM501?tag=preview',
                extracted_price: 24990,
                price: '₹24,990',
                extracted_original_price: 34990,
                original_price: '₹34,990',
              },
            ],
          },
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockResolvedValueOnce({
        originalUrl: 'https://www.amazon.in/dp/B02D2XM501?tag=preview',
        affiliateUrl: 'https://links.cuelinks.com/short/2d2-xm5',
        affiliated: true,
        conversionStatus: 'CONVERTED',
      });

      // First preview uses Redis Lua budget (1 search + 1 lookup = 2 calls) and stores in real Redis cache
      const preview1 = await svc.previewDiscovery(
        {
          query: 'Sony WH-1000XM5 E2E',
          categoryId: 'cat-2d2-elec',
          currency: 'INR',
          maxProductLookups: 5,
        },
        { cacheScope }
      );
      expect(preview1.cache.hit).toBe(false);
      expect(preview1.products).toHaveLength(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const redis = await ensureRedisConnection();
      expect(await redis!.get(keys.dailyKey)).toBe('2');
      expect(await redis!.get(keys.monthlyKey)).toBe('2');
      expect(await redis!.get(cacheKey)).not.toBeNull();

      // Cache hit consumes ZERO additional Redis budget and zero fetch calls
      const preview2 = await svc.previewDiscovery(
        {
          query: 'Sony WH-1000XM5 E2E',
          categoryId: 'cat-2d2-elec',
          currency: 'INR',
          maxProductLookups: 5,
        },
        { cacheScope }
      );
      expect(preview2.cache.hit).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(await redis!.get(keys.dailyKey)).toBe('2');

      // Import selected seller into real PostgreSQL
      const group = preview2.products[0];
      const seller = group.offers[0];
      trackedRedisKeys.add(
        `lock:offer:canonical:${seller.merchantId}:${crypto
          .createHash('sha256')
          .update(seller.canonicalKey)
          .digest('hex')}`
      );

      const imported = await svc.importDiscovery(
        {
          mode: 'CREATE_NEW_PRODUCT',
          product: {
            name: group.proposedProduct.name,
            categoryId: group.proposedProduct.categoryId,
            mainImage: group.proposedProduct.mainImage!,
          },
          selectedOffer: {
            merchantId: seller.merchantId,
            merchantSlug: seller.merchantSlug,
            title: group.proposedProduct.name,
            resolvedUrl: seller.resolvedUrl,
            sellingPrice: seller.sellingPrice,
            originalPrice: seller.originalPrice,
            currency: 'INR',
          },
        },
        'user-pm-2d2'
      );
      expect(imported.product.status).toBe('DRAFT');
      expect(imported.offer.status).toBe('DRAFT');
      expect(imported.offer.affiliateUrl).toBe('https://links.cuelinks.com/short/2d2-xm5');

      // Complete real PostgreSQL DRAFT -> PENDING_APPROVAL -> APPROVED -> PUBLISHED workflow
      await productSvc.submitForApproval(imported.product.id, 'user-pm-2d2');
      await offerSvc.submitForApproval(imported.offer.id, 'user-pm-2d2');
      await productSvc.approveProduct(imported.product.id, 'user-admin-2d2', 'SUPER_ADMIN');
      await offerSvc.approveOffer(imported.offer.id, 'user-admin-2d2');
      await offerSvc.publishOffer(imported.offer.id, 'user-admin-2d2');
      await productSvc.publishProduct(imported.product.id, 'user-admin-2d2', 'SUPER_ADMIN');

      const publishedProd = await pgClient.product.findUnique({
        where: { id: imported.product.id },
        include: { offers: true },
      });
      expect(publishedProd?.status).toBe('PUBLISHED');
      expect(publishedProd?.offers[0].status).toBe('PUBLISHED');
    });

    it('2, 4 & 5. enforces real Redis distributed lock concurrency, rejects canonical duplicates under unique index, and rolls back failed TX cleanly', async () => {
      const budgetPrefix = `it:e2e:b2:${crypto.randomUUID()}`;
      const { svc, budget } = createService({ budgetPrefix, previewLockWaitMs: 0 });
      const keys = budget.getKeyNames();
      trackedRedisKeys.add(keys.dailyKey);
      trackedRedisKeys.add(keys.monthlyKey);

      // 2a. Concurrent identical preview contention on real Redis distributed lock
      const cacheScope = `e2e_lock_${crypto.randomUUID()}`;
      const fp = buildSerpApiPreviewFingerprint({
        query: 'Slow Lock Preview',
        categoryId: 'cat-2d2-elec',
        gl: 'in',
        hl: 'en',
        location: null,
        currency: 'INR',
        minPrice: null,
        maxPrice: null,
        minRating: null,
        allowedMerchants: null,
        pageToken: null,
        start: null,
        num: null,
        maxProducts: 10,
        maxSearchRequests: 1,
        maxProductLookups: 1,
        scope: cacheScope,
      });
      trackedRedisKeys.add(buildSerpApiPreviewCacheKey(fp));
      trackedRedisKeys.add(`lock:serpapi:preview:v1:${fp}`);

      let releaseSlowFetch!: () => void;
      const slowGate = new Promise<void>((res) => {
        releaseSlowFetch = res;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(async () => {
          await slowGate;
          return mockJsonResponse({
            search_metadata: { id: 's_lock', status: 'Success' },
            shopping_results: [],
          });
        })
      );

      const firstPreview = svc.previewDiscovery(
        {
          query: 'Slow Lock Preview',
          categoryId: 'cat-2d2-elec',
          currency: 'INR',
          maxProductLookups: 1,
        },
        { cacheScope }
      );

      // Yield briefly so firstPreview acquires real Redis lock before secondPreview runs
      await new Promise((r) => setTimeout(r, 75));

      await expect(
        svc.previewDiscovery(
          {
            query: 'Slow Lock Preview',
            categoryId: 'cat-2d2-elec',
            currency: 'INR',
            maxProductLookups: 1,
          },
          { cacheScope }
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      releaseSlowFetch();
      await firstPreview;

      // 2b. Concurrent import on same canonical ASIN blocked by real Redis canonical lock
      const dupUrl = 'https://www.amazon.in/dp/B02D2DUPL1';
      const canonicalHash = crypto
        .createHash('sha256')
        .update('amazon:asin:B02D2DUPL1')
        .digest('hex');
      trackedRedisKeys.add(`lock:offer:canonical:merch-2d2-amz:${canonicalHash}`);

      let releaseConversion!: () => void;
      const convGate = new Promise<void>((res) => {
        releaseConversion = res;
      });
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(true);
      vi.spyOn(cuelinksLinkConversionService, 'convertUrl').mockImplementationOnce(async () => {
        await convGate;
        return {
          originalUrl: dupUrl,
          affiliateUrl: null,
          affiliated: false,
          conversionStatus: 'NOT_AFFILIATED',
        };
      });

      const baseImportPayload = {
        mode: 'CREATE_NEW_PRODUCT' as const,
        product: {
          name: 'Concurrent E2E Product',
          categoryId: 'cat-2d2-elec',
          mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
        },
        selectedOffer: {
          merchantId: 'merch-2d2-amz',
          title: 'Concurrent Amazon Offer',
          resolvedUrl: dupUrl,
          sellingPrice: 12999,
          originalPrice: 15999,
          currency: 'INR' as const,
        },
      };

      const winnerImport = svc.importDiscovery(baseImportPayload, 'user-pm-2d2');
      await new Promise((r) => setTimeout(r, 75));

      await expect(
        svc.importDiscovery(baseImportPayload, 'user-pm-2d2')
      ).rejects.toMatchObject({ statusCode: 409 });

      releaseConversion();
      const committed = await winnerImport;
      expect(committed.offer.canonicalKey).toBe('amazon:asin:B02D2DUPL1');

      // 4 & 5. Bypass app pre-checks -> PostgreSQL partial unique index rejects duplicate with 409 and rolls back Product
      vi.spyOn(cuelinksClient, 'isConfigured').mockReturnValue(false);
      const countsBefore = {
        products: await pgClient.product.count(),
        offers: await pgClient.offer.count(),
        priceHistories: await pgClient.priceHistory.count(),
        auditLogs: await pgClient.auditLog.count(),
      };

      const bypassOfferRepo = new (offerRepo.constructor as any)();
      vi.spyOn(bypassOfferRepo, 'findDuplicateByCanonicalIdentity').mockResolvedValue(null);
      const bypassOfferSvc = new OfferService(
        bypassOfferRepo,
        productRepo,
        merchantRepo,
        priceHistoryRepo,
        affiliateRepo,
        auditRepo,
        new PricingService(priceHistoryRepo, productRepo, bypassOfferRepo),
        lockManager
      );
      const { svc: bypassSvc, budget: bypassBudget } = createService({
        budgetPrefix: `it:e2e:b3:${crypto.randomUUID()}`,
        customOfferRepo: bypassOfferRepo,
        customOfferSvc: bypassOfferSvc,
      });
      const bKeys = bypassBudget.getKeyNames();
      trackedRedisKeys.add(bKeys.dailyKey);
      trackedRedisKeys.add(bKeys.monthlyKey);

      await expect(
        bypassSvc.importDiscovery(
          {
            mode: 'CREATE_NEW_PRODUCT',
            product: {
              name: 'Orphaned Product Should Rollback E2E',
              categoryId: 'cat-2d2-elec',
              mainImage: 'https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg',
            },
            selectedOffer: {
              merchantId: 'merch-2d2-amz',
              title: 'Conflicting Canonical Index Offer',
              resolvedUrl: 'https://amazon.in/gp/product/B02D2DUPL1?tag=conflict',
              sellingPrice: 12500,
              originalPrice: 15999,
              currency: 'INR',
            },
          },
          'user-pm-2d2'
        )
      ).rejects.toMatchObject({ statusCode: 409 });

      expect(
        await pgClient.product.findFirst({
          where: { name: 'Orphaned Product Should Rollback E2E' },
        })
      ).toBeNull();
      expect(await pgClient.product.count()).toBe(countsBefore.products);
      expect(await pgClient.offer.count()).toBe(countsBefore.offers);
      expect(await pgClient.priceHistory.count()).toBe(countsBefore.priceHistories);
      expect(await pgClient.auditLog.count()).toBe(countsBefore.auditLogs);
    });
  }
);
