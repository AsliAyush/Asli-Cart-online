import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { OfferRepository } from '../../src/repositories/offer.repository.js';
import { extractMerchantCanonicalIdentity } from '../../src/utils/merchantCanonicalIdentity.js';
import { createPrismaReadOnlyOfferBatchFetcher, runCanonicalBackfillDryRunAudit } from '../../src/utils/canonicalBackfillAudit.js';
import {
  EXPECTED_OFFER_INDEX_PREDICATE_EXPR,
  OFFER_PARTIAL_UNIQUE_INDEX_NAME,
  buildCreateOfferPartialUniqueIndexSql,
  buildOfferPartialUniqueIndexCatalogQuerySql,
  buildOfferPartialUniqueIndexMigrationStatements,
  buildOfferPartialUniqueIndexPostconditionSql,
  buildOfferPartialUniqueIndexPreconditionSql,
  classifyPrismaMigrateDiffSql,
  splitPgSqlStatements,
} from '../../src/utils/offerCanonicalIndexGuard.js';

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

const rawTestPgUrl = process.env.TEST_POSTGRES_URL;
const canRunPostgresIntegration = isVerifiedIsolatedLocalPostgresUrl(rawTestPgUrl);

function buildSchemaScopedUrl(baseUrl: string, schemaName: string): string {
  const parsed = new URL(baseUrl);
  parsed.searchParams.set('schema', schemaName);
  return parsed.toString();
}

describe.skipIf(!canRunPostgresIntegration)(
  'Phase 2.5.5 Real PostgreSQL Integration Suite (Isolated Local Schema)',
  () => {
    const ephemeralSchema = `aslicart_pg_it_${Date.now()}`;
    let pgClient: PrismaClient;
    let offerRepo: OfferRepository;

    beforeAll(async () => {
      const schemaUrl = buildSchemaScopedUrl(rawTestPgUrl!, ephemeralSchema);
      pgClient = new PrismaClient({
        datasources: { db: { url: schemaUrl } },
      });

      await pgClient.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${ephemeralSchema}"`);

      // Apply existing baseline commerce + offer migrations + seed sequentially on a single connection
      const migrationsRoot = path.resolve(process.cwd(), 'prisma/migrations');
      const baselineMigrations = [
        '20261107060531_init_rbac',
        '20261107061628_add_commerce_models',
        '20261107064824_add_customer_commerce_models',
        '20261111122619_add_product_and_offer_created_at_indexes',
        '20261114142500_add_offer_status_selling_price_indexes',
        '20261121000000_add_cuelinks_campaigns',
        '20261121010000_add_offer_affiliate_conversion_fields',
        '20261121020000_add_cuelinks_transactions',
        '20261121030000_cuelinks_transaction_hardening',
      ];

      const seedSql = `
        INSERT INTO "roles" ("id", "name", "isSystem", "updatedAt")
        VALUES ('role-pm', 'PRODUCT_MANAGER', false, NOW());
        INSERT INTO "users" ("id", "fullName", "email", "passwordHash", "roleId", "updatedAt")
        VALUES ('user-pm-1', 'PM Test', 'pm-pg@aslicart.local', 'hash', 'role-pm', NOW());
        INSERT INTO "categories" ("id", "name", "slug", "updatedAt")
        VALUES ('cat-elec', 'Electronics', 'electronics', NOW());
        INSERT INTO "merchants" ("id", "name", "slug", "websiteUrl", "updatedAt")
        VALUES
          ('merch-amazon', 'Amazon India', 'amazon', 'https://www.amazon.in', NOW()),
          ('merch-flipkart', 'Flipkart', 'flipkart', 'https://www.flipkart.com', NOW());
        INSERT INTO "products" ("id", "name", "slug", "categoryId", "mainImage", "status", "createdById", "updatedAt")
        VALUES ('prod-it-1', 'Integration Phone', 'integration-phone', 'cat-elec', 'https://example.com/p.jpg', 'PUBLISHED', 'user-pm-1', NOW());
        INSERT INTO "offers" ("id", "productId", "merchantId", "title", "originalPrice", "sellingPrice", "discountPercentage", "originalUrl", "status", "createdById", "updatedAt")
        VALUES ('offer-legacy-null', 'prod-it-1', 'merch-amazon', 'Legacy Offer Pre-2.5.4', 10000, 8000, 20, 'https://www.amazon.in/dp/B0PGLEGACY?tag=old', 'PUBLISHED', 'user-pm-1', NOW());
      `;

      const additiveSql = fs.readFileSync(
        path.join(migrationsRoot, '20261206193000_add_offer_canonical_identity_fields', 'migration.sql'),
        'utf8'
      );

      await pgClient.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${ephemeralSchema}"`);

          for (const dir of baselineMigrations) {
            const sql = fs.readFileSync(path.join(migrationsRoot, dir, 'migration.sql'), 'utf8');
            for (const stmt of splitPgSqlStatements(sql)) {
              await tx.$executeRawUnsafe(stmt);
            }
          }

          for (const stmt of splitPgSqlStatements(seedSql)) {
            await tx.$executeRawUnsafe(stmt);
          }

          for (const stmt of splitPgSqlStatements(additiveSql)) {
            await tx.$executeRawUnsafe(stmt);
          }
        },
        { timeout: 25000 }
      );

      offerRepo = new OfferRepository();
    });

    afterAll(async () => {
      if (pgClient) {
        await pgClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${ephemeralSchema}" CASCADE`);
        await pgClient.$disconnect();
      }
    });

    it('reads pre-existing legacy rows with canonicalKey IS NULL and audits via read-only keyset fetcher', async () => {
      const legacy = await pgClient.offer.findUnique({ where: { id: 'offer-legacy-null' } });
      expect(legacy?.canonicalKey).toBeNull();
      expect(legacy?.canonicalUrl).toBeNull();

      const report = await runCanonicalBackfillDryRunAudit({
        fetchBatch: createPrismaReadOnlyOfferBatchFetcher(pgClient, { includeCanonicalColumns: true }),
      });
      expect(report.totals.scannedOffers).toBe(1);
      expect(report.totals.wouldBackfillCount).toBe(1);
    });

    it('creates an Offer with persisted canonicalKey/canonicalUrl, updates URL recomputing identity, and supports indexed + NULL fallback lookups', async () => {
      const identity1 = extractMerchantCanonicalIdentity('https://amazon.in/gp/product/B0PGNEW001?tag=test', 'amazon');
      const created = await offerRepo.create(
        {
          productId: 'prod-it-1',
          merchantId: 'merch-amazon',
          title: 'PG Integration Offer 1',
          originalPrice: 50000,
          sellingPrice: 42000,
          discountPercentage: 16,
          originalUrl: 'https://amazon.in/gp/product/B0PGNEW001?tag=test',
          canonicalKey: identity1.canonicalKey,
          canonicalUrl: identity1.canonicalUrl,
          createdById: 'user-pm-1',
        },
        pgClient
      );

      expect(created.canonicalKey).toBe('amazon:asin:B0PGNEW001');
      expect(created.canonicalUrl).toBe('https://www.amazon.in/dp/B0PGNEW001');

      // Indexed canonical lookup
      const foundIndexed = await offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: 'merch-amazon',
        merchantSlug: 'amazon',
        canonicalIdentity: identity1,
        db: pgClient,
      });
      expect(foundIndexed?.id).toBe(created.id);

      // NULL legacy fallback lookup
      const legacyId = extractMerchantCanonicalIdentity('https://amazon.in/dp/B0PGLEGACY', 'amazon');
      const foundLegacy = await offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: 'merch-amazon',
        merchantSlug: 'amazon',
        canonicalIdentity: legacyId,
        db: pgClient,
      });
      expect(foundLegacy?.id).toBe('offer-legacy-null');

      // URL update recomputes canonical identity
      const identity2 = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGUPD002', 'amazon');
      const updated = await offerRepo.update(
        created.id,
        {
          originalUrl: 'https://www.amazon.in/dp/B0PGUPD002',
          canonicalKey: identity2.canonicalKey,
          canonicalUrl: identity2.canonicalUrl,
        },
        pgClient
      );
      expect(updated.canonicalKey).toBe('amazon:asin:B0PGUPD002');
      expect(updated.canonicalUrl).toBe('https://www.amazon.in/dp/B0PGUPD002');
    });

    it('rolls back PostgreSQL interactive transaction cleanly without leaving partial canonical identity', async () => {
      const idRollback = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGRBCK01', 'amazon');
      await expect(
        pgClient.$transaction(async (tx) => {
          await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'PG Rollback Offer',
              originalPrice: 20000,
              sellingPrice: 15000,
              discountPercentage: 25,
              originalUrl: 'https://www.amazon.in/dp/B0PGRBCK01',
              canonicalKey: idRollback.canonicalKey,
              canonicalUrl: idRollback.canonicalUrl,
              createdById: 'user-pm-1',
            },
            tx
          );
          throw new Error('Force PG transaction rollback');
        })
      ).rejects.toThrow('Force PG transaction rollback');

      const check = await pgClient.offer.findFirst({
        where: { canonicalKey: 'amazon:asin:B0PGRBCK01' },
      });
      expect(check).toBeNull();
    });

    it('enforces test-only partial unique index P2002 on active duplicates while allowing REJECTED/EXPIRED and distinct Flipkart PIDs', async () => {
      // Create test-only partial unique index strictly inside the ephemeral test schema
      await pgClient.$executeRawUnsafe(`
        CREATE UNIQUE INDEX "offers_it_merchant_canonical_active_uidx"
        ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key")
        WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')
      `);

      const createdIds: string[] = [];
      try {
        const fkPidA = extractMerchantCanonicalIdentity(
          'https://www.flipkart.com/phone/p/itmpg0001?pid=PGPID01',
          'flipkart'
        );
        const fkPidB = extractMerchantCanonicalIdentity(
          'https://www.flipkart.com/phone/p/itmpg0001?pid=PGPID02',
          'flipkart'
        );

        // Different Flipkart PIDs succeed
        const oA = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-flipkart',
            title: 'FK PID A',
            originalPrice: 30000,
            sellingPrice: 25000,
            discountPercentage: 16.67,
            originalUrl: 'https://www.flipkart.com/phone/p/itmpg0001?pid=PGPID01',
            canonicalKey: fkPidA.canonicalKey,
            canonicalUrl: fkPidA.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );
        createdIds.push(oA.id);

        const oB = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-flipkart',
            title: 'FK PID B',
            originalPrice: 32000,
            sellingPrice: 27000,
            discountPercentage: 15.63,
            originalUrl: 'https://www.flipkart.com/phone/p/itmpg0001?pid=PGPID02',
            canonicalKey: fkPidB.canonicalKey,
            canonicalUrl: fkPidB.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );
        createdIds.push(oB.id);
        expect(oA.id).not.toBe(oB.id);

        // Duplicate active (merch-flipkart, fkPidA.canonicalKey) violates partial unique index -> P2002
        await expect(
          offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-flipkart',
              title: 'FK PID A Duplicate',
              originalPrice: 30000,
              sellingPrice: 24000,
              discountPercentage: 20,
              originalUrl: 'https://www.flipkart.com/alt/p/itmpg0001?pid=PGPID01',
              canonicalKey: fkPidA.canonicalKey,
              canonicalUrl: fkPidA.canonicalUrl,
              createdById: 'user-pm-1',
            },
            pgClient
          )
        ).rejects.toMatchObject({ code: 'P2002' });

        // Historical REJECTED offer with same key succeeds under partial unique index
        const rejected = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-flipkart',
            title: 'FK PID A Rejected',
            originalPrice: 30000,
            sellingPrice: 24000,
            discountPercentage: 20,
            originalUrl: 'https://www.flipkart.com/rej/p/itmpg0001?pid=PGPID01',
            canonicalKey: fkPidA.canonicalKey,
            canonicalUrl: fkPidA.canonicalUrl,
            status: 'REJECTED',
            createdById: 'user-pm-1',
          },
          pgClient
        );
        createdIds.push(rejected.id);
        expect(rejected.status).toBe('REJECTED');
      } finally {
        await pgClient.$executeRawUnsafe(
          `DROP INDEX IF EXISTS "${ephemeralSchema}"."offers_it_merchant_canonical_active_uidx"`
        );
        if (createdIds.length > 0) {
          await pgClient.offer.deleteMany({ where: { id: { in: createdIds } } });
        }
      }
    });

    describe('Phase 2.5.6 Stage 1.3 Partial Unique Index Verification Guard (PostgreSQL 16)', () => {
      async function dropTestUniqueIndexesIfExist() {
        await pgClient.$executeRawUnsafe(
          `DROP INDEX IF EXISTS "${ephemeralSchema}"."${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"`
        );
        await pgClient.$executeRawUnsafe(
          `DROP INDEX IF EXISTS "${ephemeralSchema}"."offers_it_merchant_canonical_active_uidx"`
        );
      }

      async function runMigrationStatementsInTx() {
        const statements = buildOfferPartialUniqueIndexMigrationStatements(ephemeralSchema);
        await pgClient.$transaction(async (tx) => {
          for (const stmt of statements) {
            await tx.$executeRawUnsafe(stmt);
          }
        });
      }

      beforeEach(async () => {
        await dropTestUniqueIndexesIfExist();
      });

      afterEach(async () => {
        await dropTestUniqueIndexesIfExist();
      });

      afterAll(async () => {
        await dropTestUniqueIndexesIfExist();
      });

      it('creates and verifies the partial unique index when missing on a fresh schema', async () => {
        await runMigrationStatementsInTx();

        const rows = (await pgClient.$queryRawUnsafe(
          buildOfferPartialUniqueIndexCatalogQuerySql(ephemeralSchema)
        )) as any[];
        const target = rows.find((r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME);
        expect(target).toBeDefined();
        expect(target.table_schema).toBe(ephemeralSchema);
        expect(target.table_name).toBe('offers');
        expect(target.indisunique).toBe(true);
        expect(target.indisvalid).toBe(true);
        expect(target.indisready).toBe(true);
        expect(target.indislive).toBe(true);
        expect(target.indnkeyatts).toBe(2);
        expect(target.indnatts).toBe(2);
        expect(target.ordered_key_columns).toEqual(['merchantId', 'canonical_key']);
        expect(target.predicate_expr).toBe(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);
      });

      it('passes cleanly when a valid concurrent index with exact schema, columns, and predicate already exists', async () => {
        await pgClient.$executeRawUnsafe(
          buildCreateOfferPartialUniqueIndexSql({
            schemaName: ephemeralSchema,
            concurrently: true,
            ifNotExists: false,
          })
        );

        await expect(runMigrationStatementsInTx()).resolves.toBeUndefined();
      });

      it('fails loudly when an existing index has wrong column order, extra columns, or INCLUDE columns', async () => {
        const badDefinitions = [
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("canonical_key", "merchantId") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key", "status") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") INCLUDE ("status") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
        ];

        for (const ddl of badDefinitions) {
          await dropTestUniqueIndexesIfExist();
          await pgClient.$executeRawUnsafe(ddl);
          await expect(
            pgClient.$executeRawUnsafe(buildOfferPartialUniqueIndexPreconditionSql(ephemeralSchema))
          ).rejects.toThrow(/Precondition failed/);
        }
      });

      it('fails loudly when an existing index has a wrong or missing partial predicate', async () => {
        const badPredicates = [
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED', 'PAUSED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key")`,
        ];

        for (const ddl of badPredicates) {
          await dropTestUniqueIndexesIfExist();
          await pgClient.$executeRawUnsafe(ddl);
          await expect(
            pgClient.$executeRawUnsafe(buildOfferPartialUniqueIndexPreconditionSql(ephemeralSchema))
          ).rejects.toThrow(/Precondition failed/);
        }
      });

      it('fails loudly when an existing index with the target name is non-unique', async () => {
        await pgClient.$executeRawUnsafe(`
          CREATE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"
          ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key")
          WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')
        `);

        await expect(
          pgClient.$executeRawUnsafe(buildOfferPartialUniqueIndexPreconditionSql(ephemeralSchema))
        ).rejects.toThrow(/Precondition failed/);
      });

      it('fails loudly when a previous CONCURRENTLY build left a real INVALID index (indisvalid = false)', async () => {
        const dupId = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGINV001', 'amazon');
        const o1 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'PG Concurrent Invalid 1',
            originalPrice: 1000,
            sellingPrice: 800,
            discountPercentage: 20,
            originalUrl: 'https://www.amazon.in/dp/B0PGINV001',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );
        const o2 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'PG Concurrent Invalid 2',
            originalPrice: 1000,
            sellingPrice: 790,
            discountPercentage: 21,
            originalUrl: 'https://www.amazon.in/dp/B0PGINV001?tag=dup',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );

        try {
          await expect(
            pgClient.$executeRawUnsafe(
              buildCreateOfferPartialUniqueIndexSql({
                schemaName: ephemeralSchema,
                concurrently: true,
                ifNotExists: false,
              })
            )
          ).rejects.toThrow();

          // Confirm PostgreSQL actually recorded an INVALID index artifact
          const rows = (await pgClient.$queryRawUnsafe(
            buildOfferPartialUniqueIndexCatalogQuerySql(ephemeralSchema)
          )) as any[];
          const invalidIdx = rows.find((r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME);
          expect(invalidIdx).toBeDefined();
          expect(invalidIdx.indisvalid).toBe(false);

          // Precondition AND postcondition guards must both reject the INVALID index loudly
          await expect(
            pgClient.$executeRawUnsafe(buildOfferPartialUniqueIndexPreconditionSql(ephemeralSchema))
          ).rejects.toThrow(/Precondition failed/);
          await expect(
            pgClient.$executeRawUnsafe(buildOfferPartialUniqueIndexPostconditionSql(ephemeralSchema))
          ).rejects.toThrow(/Postcondition failed/);
        } finally {
          await dropTestUniqueIndexesIfExist();
          await pgClient.offer.deleteMany({ where: { id: { in: [o1.id, o2.id] } } });
        }
      });
    });

    describe('Phase 2.5.6 Stage 5 Migration Reconciliation SQL Execution (Isolated Ephemeral Schema)', () => {
      const migrationSqlPath = path.resolve(
        process.cwd(),
        'prisma/migrations/20261207110000_add_offer_active_canonical_unique_index/migration.sql'
      );

      async function dropTargetIndexIfExists() {
        await pgClient.$executeRawUnsafe(
          `DROP INDEX IF EXISTS "${ephemeralSchema}"."${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"`
        );
      }

      async function executeStage5MigrationFileInTx() {
        const sql = fs.readFileSync(migrationSqlPath, 'utf8');
        const statements = splitPgSqlStatements(sql);
        expect(statements).toHaveLength(3);

        await pgClient.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${ephemeralSchema}"`);
          for (const stmt of statements) {
            await tx.$executeRawUnsafe(stmt);
          }
        });
      }

      beforeEach(async () => {
        await dropTargetIndexIfExists();
      });

      afterEach(async () => {
        await dropTargetIndexIfExists();
      });

      afterAll(async () => {
        await dropTargetIndexIfExists();
      });

      it('creates and verifies the partial unique index when run on a fresh schema lacking the index', async () => {
        await executeStage5MigrationFileInTx();

        const rows = (await pgClient.$queryRawUnsafe(
          buildOfferPartialUniqueIndexCatalogQuerySql(ephemeralSchema)
        )) as any[];
        const target = rows.find((r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME);
        expect(target).toBeDefined();
        expect(target.index_schema).toBe(ephemeralSchema);
        expect(target.table_schema).toBe(ephemeralSchema);
        expect(target.table_name).toBe('offers');
        expect(target.access_method).toBe('btree');
        expect(target.indisunique).toBe(true);
        expect(target.indisvalid).toBe(true);
        expect(target.indisready).toBe(true);
        expect(target.indislive).toBe(true);
        expect(target.indnkeyatts).toBe(2);
        expect(target.indnatts).toBe(2);
        expect(target.has_expressions).toBe(false);
        expect(target.ordered_key_columns).toEqual(['merchantId', 'canonical_key']);
        expect(target.predicate_expr).toBe(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);
      });

      it('passes cleanly without dropping or recreating when an exact concurrent index already exists', async () => {
        await pgClient.$executeRawUnsafe(
          buildCreateOfferPartialUniqueIndexSql({
            schemaName: ephemeralSchema,
            concurrently: true,
            ifNotExists: false,
          })
        );

        const beforeOidRows = (await pgClient.$queryRawUnsafe(`
          SELECT idx."oid"::text AS oid
          FROM "pg_class" idx
          JOIN "pg_namespace" ns ON ns."oid" = idx."relnamespace"
          WHERE ns."nspname" = '${ephemeralSchema}'
            AND idx."relname" = '${OFFER_PARTIAL_UNIQUE_INDEX_NAME}'
        `)) as Array<{ oid: string }>;
        expect(beforeOidRows).toHaveLength(1);

        await expect(executeStage5MigrationFileInTx()).resolves.toBeUndefined();

        const afterOidRows = (await pgClient.$queryRawUnsafe(`
          SELECT idx."oid"::text AS oid
          FROM "pg_class" idx
          JOIN "pg_namespace" ns ON ns."oid" = idx."relnamespace"
          WHERE ns."nspname" = '${ephemeralSchema}'
            AND idx."relname" = '${OFFER_PARTIAL_UNIQUE_INDEX_NAME}'
        `)) as Array<{ oid: string }>;
        expect(afterOidRows).toHaveLength(1);
        expect(afterOidRows[0].oid).toBe(beforeOidRows[0].oid);
      });

      it('fails loudly when an existing index has wrong column order, extra columns, or INCLUDE columns', async () => {
        const badDefinitions = [
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("canonical_key", "merchantId") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key", "status") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") INCLUDE ("status") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')`,
        ];

        for (const ddl of badDefinitions) {
          await dropTargetIndexIfExists();
          await pgClient.$executeRawUnsafe(ddl);
          await expect(executeStage5MigrationFileInTx()).rejects.toThrow(/Precondition failed/);
        }
      });

      it('fails loudly when an existing index has a wrong or missing partial predicate', async () => {
        const badPredicates = [
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key") WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED', 'PAUSED')`,
          `CREATE UNIQUE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key")`,
        ];

        for (const ddl of badPredicates) {
          await dropTargetIndexIfExists();
          await pgClient.$executeRawUnsafe(ddl);
          await expect(executeStage5MigrationFileInTx()).rejects.toThrow(/Precondition failed/);
        }
      });

      it('fails loudly when an existing index is non-unique or marked invalid (indisvalid = false)', async () => {
        await pgClient.$executeRawUnsafe(`
          CREATE INDEX "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"
          ON "${ephemeralSchema}"."offers"("merchantId", "canonical_key")
          WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')
        `);
        await expect(executeStage5MigrationFileInTx()).rejects.toThrow(/Precondition failed/);

        await dropTargetIndexIfExists();

        const dupId = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGSTG5INV', 'amazon');
        const o1 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'Stage5 Invalid 1',
            originalPrice: 1000,
            sellingPrice: 800,
            discountPercentage: 20,
            originalUrl: 'https://www.amazon.in/dp/B0PGSTG5INV',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );
        const o2 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'Stage5 Invalid 2',
            originalPrice: 1000,
            sellingPrice: 790,
            discountPercentage: 21,
            originalUrl: 'https://www.amazon.in/dp/B0PGSTG5INV?tag=dup',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            createdById: 'user-pm-1',
          },
          pgClient
        );

        try {
          await expect(
            pgClient.$executeRawUnsafe(
              buildCreateOfferPartialUniqueIndexSql({
                schemaName: ephemeralSchema,
                concurrently: true,
                ifNotExists: false,
              })
            )
          ).rejects.toThrow();

          await expect(executeStage5MigrationFileInTx()).rejects.toThrow(/Precondition failed/);
        } finally {
          await dropTargetIndexIfExists();
          await pgClient.offer.deleteMany({ where: { id: { in: [o1.id, o2.id] } } });
        }
      });

      it('fails migration cleanly when duplicate active data exists and rolls back without creating an index', async () => {
        const dupId = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGSTG5DUP', 'amazon');
        const o1 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'Stage5 Active Dup 1',
            originalPrice: 2000,
            sellingPrice: 1500,
            discountPercentage: 25,
            originalUrl: 'https://www.amazon.in/dp/B0PGSTG5DUP',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            status: 'PUBLISHED',
            createdById: 'user-pm-1',
          },
          pgClient
        );
        const o2 = await offerRepo.create(
          {
            productId: 'prod-it-1',
            merchantId: 'merch-amazon',
            title: 'Stage5 Active Dup 2',
            originalPrice: 2000,
            sellingPrice: 1450,
            discountPercentage: 28,
            originalUrl: 'https://www.amazon.in/dp/B0PGSTG5DUP?tag=2',
            canonicalKey: dupId.canonicalKey,
            canonicalUrl: dupId.canonicalUrl,
            status: 'DRAFT',
            createdById: 'user-pm-1',
          },
          pgClient
        );

        try {
          await expect(executeStage5MigrationFileInTx()).rejects.toThrow(
            /23505|could not create unique index|is duplicated|unique constraint|duplicate key/i
          );

          const rows = (await pgClient.$queryRawUnsafe(
            buildOfferPartialUniqueIndexCatalogQuerySql(ephemeralSchema)
          )) as any[];
          expect(rows.find((r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME)).toBeUndefined();
        } finally {
          await pgClient.offer.deleteMany({ where: { id: { in: [o1.id, o2.id] } } });
        }
      });

      it('allows REJECTED/EXPIRED duplicates and NULL/distinct canonical identities while blocking active duplicates', async () => {
        const sharedAmzId = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGSTG5HIST', 'amazon');
        const otherAmzId = extractMerchantCanonicalIdentity('https://www.amazon.in/dp/B0PGSTG5OTHR', 'amazon');
        const createdIds: string[] = [];

        try {
          const rejected1 = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Rejected 1',
              originalPrice: 5000,
              sellingPrice: 4000,
              discountPercentage: 20,
              originalUrl: 'https://www.amazon.in/dp/B0PGSTG5HIST',
              canonicalKey: sharedAmzId.canonicalKey,
              canonicalUrl: sharedAmzId.canonicalUrl,
              status: 'REJECTED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(rejected1.id);

          const expired1 = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Expired 1',
              originalPrice: 5000,
              sellingPrice: 3900,
              discountPercentage: 22,
              originalUrl: 'https://www.amazon.in/dp/B0PGSTG5HIST?tag=exp',
              canonicalKey: sharedAmzId.canonicalKey,
              canonicalUrl: sharedAmzId.canonicalUrl,
              status: 'EXPIRED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(expired1.id);

          const active1 = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Active 1',
              originalPrice: 5000,
              sellingPrice: 3800,
              discountPercentage: 24,
              originalUrl: 'https://www.amazon.in/dp/B0PGSTG5HIST?tag=live',
              canonicalKey: sharedAmzId.canonicalKey,
              canonicalUrl: sharedAmzId.canonicalUrl,
              status: 'PUBLISHED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(active1.id);

          // Migration must succeed despite REJECTED + EXPIRED rows sharing canonical_key with one active PUBLISHED row
          await expect(executeStage5MigrationFileInTx()).resolves.toBeUndefined();

          // Distinct canonical key under same merchant allowed
          const distinctActive = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Distinct Key',
              originalPrice: 5000,
              sellingPrice: 3700,
              discountPercentage: 26,
              originalUrl: 'https://www.amazon.in/dp/B0PGSTG5OTHR',
              canonicalKey: otherAmzId.canonicalKey,
              canonicalUrl: otherAmzId.canonicalUrl,
              status: 'PUBLISHED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(distinctActive.id);

          // Same canonicalKey under a different merchantId allowed
          const diffMerchant = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-flipkart',
              title: 'Stage5 Other Merchant',
              originalPrice: 5000,
              sellingPrice: 3750,
              discountPercentage: 25,
              originalUrl: 'https://www.flipkart.com/p/itmx?pid=STG5DIFF',
              canonicalKey: sharedAmzId.canonicalKey,
              canonicalUrl: sharedAmzId.canonicalUrl,
              status: 'PUBLISHED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(diffMerchant.id);

          // Additional REJECTED duplicate allowed after index enforcement
          const rejected2 = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Rejected 2',
              originalPrice: 5000,
              sellingPrice: 3950,
              discountPercentage: 21,
              originalUrl: 'https://www.amazon.in/dp/B0PGSTG5HIST?tag=rej2',
              canonicalKey: sharedAmzId.canonicalKey,
              canonicalUrl: sharedAmzId.canonicalUrl,
              status: 'REJECTED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(rejected2.id);

          // Multiple active NULL canonical_key rows remain allowed
          const nullActive = await offerRepo.create(
            {
              productId: 'prod-it-1',
              merchantId: 'merch-amazon',
              title: 'Stage5 Active Null',
              originalPrice: 5000,
              sellingPrice: 3600,
              discountPercentage: 28,
              originalUrl: 'https://example.com/unsupported-null',
              canonicalKey: null,
              canonicalUrl: null,
              status: 'PUBLISHED',
              createdById: 'user-pm-1',
            },
            pgClient
          );
          createdIds.push(nullActive.id);

          // Conflicting second active row for same merchant + canonicalKey must fail
          await expect(
            offerRepo.create(
              {
                productId: 'prod-it-1',
                merchantId: 'merch-amazon',
                title: 'Stage5 Active Conflict',
                originalPrice: 5000,
                sellingPrice: 3500,
                discountPercentage: 30,
                originalUrl: 'https://www.amazon.in/dp/B0PGSTG5HIST?tag=conflict',
                canonicalKey: sharedAmzId.canonicalKey,
                canonicalUrl: sharedAmzId.canonicalUrl,
                status: 'PENDING_APPROVAL',
                createdById: 'user-pm-1',
              },
              pgClient
            )
          ).rejects.toThrow();
        } finally {
          if (createdIds.length > 0) {
            await pgClient.offer.deleteMany({ where: { id: { in: createdIds } } });
          }
        }
      });
    });

    describe('Phase 2.5.6 Stage 5 Fresh Prisma Deploy & Drift Verification (Isolated Ephemeral Schema)', () => {
      it('runs prisma migrate deploy across all 11 migrations on a fresh isolated schema and inspects schema drift', async () => {
        if (!isVerifiedIsolatedLocalPostgresUrl(rawTestPgUrl)) {
          throw new Error('Refusing non-local PostgreSQL URL for Prisma CLI test');
        }

        const freshDeploySchema = `aslicart_pg_deploy_${Date.now()}`;
        const freshSchemaUrl = buildSchemaScopedUrl(rawTestPgUrl!, freshDeploySchema);
        const prismaCliEntry = path.resolve(process.cwd(), 'node_modules/prisma/build/index.js');
        const schemaPath = path.resolve(process.cwd(), 'prisma/schema.prisma');
        const childEnv = {
          ...process.env,
          DATABASE_URL: freshSchemaUrl,
          DIRECT_URL: freshSchemaUrl,
        };

        await pgClient.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${freshDeploySchema}"`);

        try {
          const deployOutput = execFileSync(
            process.execPath,
            [prismaCliEntry, 'migrate', 'deploy', `--schema=${schemaPath}`],
            { cwd: process.cwd(), env: childEnv, encoding: 'utf8' }
          );
          expect(deployOutput).toContain('20261207110000_add_offer_active_canonical_unique_index');

          const appliedRows = (await pgClient.$queryRawUnsafe(`
            SELECT "migration_name", "finished_at", "rolled_back_at", "applied_steps_count"
            FROM "${freshDeploySchema}"."_prisma_migrations"
            ORDER BY "started_at" ASC, "migration_name" ASC
          `)) as Array<{
            migration_name: string;
            finished_at: Date | null;
            rolled_back_at: Date | null;
            applied_steps_count: number;
          }>;

          expect(appliedRows).toHaveLength(11);
          expect(appliedRows[10].migration_name).toBe('20261207110000_add_offer_active_canonical_unique_index');
          for (const row of appliedRows) {
            expect(row.finished_at).not.toBeNull();
            expect(row.rolled_back_at).toBeNull();
          }

          const catalogRows = (await pgClient.$queryRawUnsafe(
            buildOfferPartialUniqueIndexCatalogQuerySql(freshDeploySchema)
          )) as any[];
          const targetIdx = catalogRows.find((r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME);
          expect(targetIdx).toBeDefined();
          expect(targetIdx.indisunique).toBe(true);
          expect(targetIdx.indisvalid).toBe(true);
          expect(targetIdx.ordered_key_columns).toEqual(['merchantId', 'canonical_key']);
          expect(targetIdx.predicate_expr).toBe(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);

          const statusOutput = execFileSync(
            process.execPath,
            [prismaCliEntry, 'migrate', 'status', `--schema=${schemaPath}`],
            { cwd: process.cwd(), env: childEnv, encoding: 'utf8' }
          );
          expect(statusOutput).toContain('Database schema is up to date');

          // Never execute diffOutput; read-only inspection only to detect unexpected drift vs Prisma's partial-index limitation.
          const diffOutput = execFileSync(
            process.execPath,
            [
              prismaCliEntry,
              'migrate',
              'diff',
              '--from-url',
              freshSchemaUrl,
              '--to-schema-datamodel',
              schemaPath,
              '--script',
            ],
            { cwd: process.cwd(), env: childEnv, encoding: 'utf8' }
          );

          const diffClassification = classifyPrismaMigrateDiffSql(diffOutput);
          console.info(
            `[Stage 5 CI] prisma migrate diff (--from-url fresh deploy -> schema.prisma) raw SQL:\n${diffOutput.trim()}`
          );
          console.info(
            `[Stage 5 CI] prisma migrate diff classification: ${JSON.stringify({
              driftKind: diffClassification.driftKind,
              hasAnyStatements: diffClassification.hasAnyStatements,
              dropsPartialUniqueIndex: diffClassification.dropsPartialUniqueIndex,
              dropsCanonicalKeyIndex: diffClassification.dropsCanonicalKeyIndex,
              otherIndexStatements: diffClassification.otherIndexStatements,
              alterTableStatements: diffClassification.alterTableStatements,
              tableLifecycleStatements: diffClassification.tableLifecycleStatements,
              unexpectedStatements: diffClassification.unexpectedStatements,
            })}`
          );

          if (diffClassification.dropsPartialUniqueIndex) {
            console.warn(`[Stage 5 CI] ${diffClassification.partialIndexLimitationNote}`);
            expect(diffClassification.partialIndexLimitationNote).toContain(OFFER_PARTIAL_UNIQUE_INDEX_NAME);
            expect(diffClassification.partialIndexLimitationNote).toContain('cannot natively represent');
          }

          expect(diffClassification.dropsCanonicalKeyIndex).toBe(false);
          expect(diffClassification.otherIndexStatements).toEqual([]);
          expect(diffClassification.alterTableStatements).toEqual([]);
          expect(diffClassification.tableLifecycleStatements).toEqual([]);
          expect(diffClassification.unexpectedStatements).toEqual([]);
          expect(['NONE', 'PARTIAL_UNIQUE_INDEX_ONLY']).toContain(diffClassification.driftKind);

          // Confirm the partial unique index remained intact in PostgreSQL after diff inspection
          const postDiffCatalogRows = (await pgClient.$queryRawUnsafe(
            buildOfferPartialUniqueIndexCatalogQuerySql(freshDeploySchema)
          )) as any[];
          const postDiffTargetIdx = postDiffCatalogRows.find(
            (r) => r.index_name === OFFER_PARTIAL_UNIQUE_INDEX_NAME
          );
          expect(postDiffTargetIdx).toBeDefined();
          expect(postDiffTargetIdx.indisunique).toBe(true);
          expect(postDiffTargetIdx.indisvalid).toBe(true);
          expect(postDiffTargetIdx.predicate_expr).toBe(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);
        } finally {
          await pgClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${freshDeploySchema}" CASCADE`);
        }
      }, 30000);
    });
  }
);
