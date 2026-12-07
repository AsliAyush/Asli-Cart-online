import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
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
} from '../src/utils/offerCanonicalIndexGuard.js';

describe('Phase 2.5.6 Stage 1.3 — Offer Partial Unique Index Verification Guard SQL Builder', () => {
  it('uses PostgreSQL catalog tables and pg_get_expr / pg_get_indexdef rather than LIKE substring heuristics', () => {
    const pre = buildOfferPartialUniqueIndexPreconditionSql('public');
    const post = buildOfferPartialUniqueIndexPostconditionSql('public');
    const catalogQuery = buildOfferPartialUniqueIndexCatalogQuerySql('public');

    for (const sql of [pre, post, catalogQuery]) {
      expect(sql).toContain('pg_index');
      expect(sql).toContain('pg_class');
      expect(sql).toContain('pg_namespace');
      expect(sql).toContain('pg_attribute');
      expect(sql).toContain('pg_get_expr');
      expect(sql).toContain('pg_get_indexdef');
      expect(sql).not.toContain('LIKE');
    }

    expect(pre).toContain("ARRAY['merchantId', 'canonical_key']::text[]");
    expect(pre).toContain('v_idx.indnkeyatts <> 2');
    expect(pre).toContain('v_idx.indnatts <> 2');
    expect(pre).toContain('v_idx.indisunique');
    expect(pre).toContain('v_idx.indisvalid');
    expect(pre).toContain('v_idx.indisready');
    expect(pre).toContain('v_idx.indislive');
    expect(pre).toContain("status <> ALL (ARRAY[''REJECTED''::text, ''EXPIRED''::text])");
    expect(EXPECTED_OFFER_INDEX_PREDICATE_EXPR).toContain("ARRAY['REJECTED'::text, 'EXPIRED'::text]");
  });

  it('builds safe standalone CONCURRENTLY DDL and ordered transactional migration statements', () => {
    const concurrentDdl = buildCreateOfferPartialUniqueIndexSql({
      schemaName: 'public',
      concurrently: true,
      ifNotExists: false,
    });
    expect(concurrentDdl).toContain(`CREATE UNIQUE INDEX CONCURRENTLY "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"`);
    expect(concurrentDdl).toContain('ON "public"."offers"("merchantId", "canonical_key")');
    expect(concurrentDdl).toContain(`WHERE "canonical_key" IS NOT NULL`);
    expect(concurrentDdl).toContain(`AND "status" NOT IN ('REJECTED', 'EXPIRED')`);

    const stmts = buildOfferPartialUniqueIndexMigrationStatements('public');
    expect(stmts).toHaveLength(3);
    expect(stmts[0]).toContain('DO $$');
    expect(stmts[1]).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"`);
    expect(stmts[2]).toContain('Postcondition failed');
  });

  it('rejects unsafe schema identifiers to prevent SQL injection', () => {
    expect(() => buildOfferPartialUniqueIndexPreconditionSql('public; DROP TABLE offers;--')).toThrow(
      /Invalid PostgreSQL schema name/
    );
    expect(() => buildCreateOfferPartialUniqueIndexSql({ schemaName: '' })).toThrow(
      /Invalid PostgreSQL schema name/
    );
  });

  it('splits PostgreSQL DO $$ dollar-quoted migration SQL cleanly and validates the Stage 5 migration file', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'prisma/migrations/20261207110000_add_offer_active_canonical_unique_index/migration.sql'
    );
    expect(fs.existsSync(migrationPath)).toBe(true);

    const migrationSql = fs.readFileSync(migrationPath, 'utf8');
    const statements = splitPgSqlStatements(migrationSql);

    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain('DO $$');
    expect(statements[0]).toContain('current_schema()');
    expect(statements[0]).toContain('Precondition failed');
    expect(statements[0]).toContain('pg_index');
    expect(statements[0]).toContain('pg_get_expr');
    expect(statements[0]).toContain('pg_get_indexdef');

    expect(statements[1]).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"`);
    expect(statements[1]).toContain('ON "offers"("merchantId", "canonical_key")');
    expect(statements[1]).toContain(`WHERE "canonical_key" IS NOT NULL`);
    expect(statements[1]).toContain(`AND "status" NOT IN ('REJECTED', 'EXPIRED')`);

    expect(statements[2]).toContain('DO $$');
    expect(statements[2]).toContain('Postcondition failed');

    // Executable migration statements must never use CONCURRENTLY, transaction control statements, LIKE heuristics, or data mutations
    const executableSql = statements.join('\n');
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/i);
    expect(executableSql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
    expect(executableSql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP)\b/i);
    expect(executableSql).not.toMatch(/\bLIKE\b/);
  });

  it('classifies prisma migrate diff SQL accurately between partial-index limitation and unexpected drift', () => {
    const emptyDiff = classifyPrismaMigrateDiffSql('-- This is an empty migration.\n');
    expect(emptyDiff.driftKind).toBe('NONE');
    expect(emptyDiff.hasAnyStatements).toBe(false);
    expect(emptyDiff.dropsPartialUniqueIndex).toBe(false);
    expect(emptyDiff.unexpectedStatements).toEqual([]);
    expect(emptyDiff.partialIndexLimitationNote).toBeNull();

    const partialOnlyDiff = classifyPrismaMigrateDiffSql(
      '-- DropIndex\nDROP INDEX "offers_merchant_canonical_active_uidx";\n'
    );
    expect(partialOnlyDiff.driftKind).toBe('PARTIAL_UNIQUE_INDEX_ONLY');
    expect(partialOnlyDiff.hasAnyStatements).toBe(true);
    expect(partialOnlyDiff.dropsPartialUniqueIndex).toBe(true);
    expect(partialOnlyDiff.dropsCanonicalKeyIndex).toBe(false);
    expect(partialOnlyDiff.unexpectedStatements).toEqual([]);
    expect(partialOnlyDiff.partialIndexLimitationNote).toContain('cannot natively represent');

    const schemaQualifiedPartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX "public"."offers_merchant_canonical_active_uidx";'
    );
    expect(schemaQualifiedPartialDiff.driftKind).toBe('PARTIAL_UNIQUE_INDEX_ONLY');
    expect(schemaQualifiedPartialDiff.dropsPartialUniqueIndex).toBe(true);
    expect(schemaQualifiedPartialDiff.unexpectedStatements).toEqual([]);

    const ifExistsPartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX IF EXISTS "offers_merchant_canonical_active_uidx";'
    );
    expect(ifExistsPartialDiff.driftKind).toBe('PARTIAL_UNIQUE_INDEX_ONLY');
    expect(ifExistsPartialDiff.dropsPartialUniqueIndex).toBe(true);
    expect(ifExistsPartialDiff.unexpectedStatements).toEqual([]);

    const plainRestrictPartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX "offers_merchant_canonical_active_uidx" RESTRICT;'
    );
    expect(plainRestrictPartialDiff.driftKind).toBe('PARTIAL_UNIQUE_INDEX_ONLY');
    expect(plainRestrictPartialDiff.dropsPartialUniqueIndex).toBe(true);
    expect(plainRestrictPartialDiff.unexpectedStatements).toEqual([]);

    const restrictPartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX IF EXISTS "public"."offers_merchant_canonical_active_uidx" RESTRICT;'
    );
    expect(restrictPartialDiff.driftKind).toBe('PARTIAL_UNIQUE_INDEX_ONLY');
    expect(restrictPartialDiff.dropsPartialUniqueIndex).toBe(true);
    expect(restrictPartialDiff.unexpectedStatements).toEqual([]);

    const cascadePartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX "offers_merchant_canonical_active_uidx" CASCADE;'
    );
    expect(cascadePartialDiff.driftKind).toBe('UNEXPECTED_DRIFT');
    expect(cascadePartialDiff.dropsPartialUniqueIndex).toBe(false);
    expect(cascadePartialDiff.otherIndexStatements).toEqual([
      'DROP INDEX "offers_merchant_canonical_active_uidx" CASCADE',
    ]);
    expect(cascadePartialDiff.unexpectedStatements).toEqual([
      'DROP INDEX "offers_merchant_canonical_active_uidx" CASCADE',
    ]);

    const schemaIfExistsCascadePartialDiff = classifyPrismaMigrateDiffSql(
      'DROP INDEX IF EXISTS "public"."offers_merchant_canonical_active_uidx" CASCADE;'
    );
    expect(schemaIfExistsCascadePartialDiff.driftKind).toBe('UNEXPECTED_DRIFT');
    expect(schemaIfExistsCascadePartialDiff.dropsPartialUniqueIndex).toBe(false);
    expect(schemaIfExistsCascadePartialDiff.unexpectedStatements).toEqual([
      'DROP INDEX IF EXISTS "public"."offers_merchant_canonical_active_uidx" CASCADE',
    ]);

    const ordinaryIndexDropDiff = classifyPrismaMigrateDiffSql(
      '-- DropIndex\nDROP INDEX "offers_merchantId_canonical_key_idx";\n'
    );
    expect(ordinaryIndexDropDiff.driftKind).toBe('UNEXPECTED_DRIFT');
    expect(ordinaryIndexDropDiff.dropsCanonicalKeyIndex).toBe(true);
    expect(ordinaryIndexDropDiff.unexpectedStatements).toEqual([
      'DROP INDEX "offers_merchantId_canonical_key_idx"',
    ]);

    const mixedUnexpectedDiff = classifyPrismaMigrateDiffSql(`
      -- DropIndex
      DROP INDEX "offers_merchant_canonical_active_uidx";
      -- CreateIndex
      CREATE INDEX "offers_extra_idx" ON "offers"("status");
      -- AlterTable
      ALTER TABLE "offers" ADD COLUMN "unexpected_col" TEXT, ALTER COLUMN "canonical_key" TYPE VARCHAR(255);
      -- DropTable
      DROP TABLE "some_table";
    `);
    expect(mixedUnexpectedDiff.driftKind).toBe('UNEXPECTED_DRIFT');
    expect(mixedUnexpectedDiff.dropsPartialUniqueIndex).toBe(true);
    expect(mixedUnexpectedDiff.otherIndexStatements).toHaveLength(1);
    expect(mixedUnexpectedDiff.alterTableStatements).toHaveLength(1);
    expect(mixedUnexpectedDiff.tableLifecycleStatements).toHaveLength(1);
    expect(mixedUnexpectedDiff.unexpectedStatements).toHaveLength(3);
  });
});
