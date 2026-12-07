import { describe, it, expect } from 'vitest';
import {
  EXPECTED_OFFER_INDEX_PREDICATE_EXPR,
  OFFER_PARTIAL_UNIQUE_INDEX_NAME,
  buildCreateOfferPartialUniqueIndexSql,
  buildOfferPartialUniqueIndexCatalogQuerySql,
  buildOfferPartialUniqueIndexMigrationStatements,
  buildOfferPartialUniqueIndexPostconditionSql,
  buildOfferPartialUniqueIndexPreconditionSql,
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
});
