-- ============================================================================
-- Phase 2.5.6 — Stage 1: Database Uniqueness Readiness Audit (STRICT READ-ONLY)
-- Target Table: "public"."offers"
--
-- IMPORTANT:
--   - All queries in this script are strictly read-only SELECT statements.
--   - Do NOT execute this file blindly against production without reviewing
--     whether migration 20261206193000_add_offer_canonical_identity_fields
--     has already been applied (Queries 1-3 verify migration & column presence
--     before Queries 4-10 reference canonical_key / canonical_url).
-- ============================================================================

-- 1. Inspect Prisma migration history for consistency against prisma/migrations/
SELECT
  "migration_name",
  "started_at",
  "finished_at",
  "rolled_back_at",
  "applied_steps_count"
FROM "public"."_prisma_migrations"
ORDER BY "started_at" ASC;

-- 2. Verify whether canonical_key and canonical_url columns exist on "public"."offers"
SELECT
  "column_name",
  "data_type",
  "is_nullable",
  "column_default"
FROM "information_schema"."columns"
WHERE "table_schema" = 'public'
  AND "table_name" = 'offers'
  AND "column_name" IN ('canonical_key', 'canonical_url', 'originalUrl', 'merchantId', 'productId', 'status')
ORDER BY "ordinal_position" ASC;

-- 3. Inspect existing indexes, constraints, ordered columns, predicates, and any INVALID index artifacts on "public"."offers"
SELECT
  idx_ns."nspname" AS "index_schema",
  tbl_ns."nspname" AS "table_schema",
  tbl."relname" AS "table_name",
  idx."relname" AS "indexname",
  am."amname" AS "access_method",
  pi."indisunique",
  pi."indisvalid",
  pi."indisready",
  pi."indislive",
  pi."indnkeyatts",
  pi."indnatts",
  (
    SELECT ARRAY_AGG(a."attname"::text ORDER BY k."ord")
    FROM unnest(pi."indkey"::int2[]) WITH ORDINALITY AS k("attnum", "ord")
    LEFT JOIN "pg_attribute" a
      ON a."attrelid" = pi."indrelid"
     AND a."attnum" = k."attnum"
     AND NOT a."attisdropped"
    WHERE k."ord" <= pi."indnkeyatts"
  ) AS "ordered_key_columns",
  pg_get_expr(pi."indpred", pi."indrelid") AS "predicate_expr",
  pg_get_indexdef(pi."indexrelid") AS "indexdef"
FROM "pg_index" pi
JOIN "pg_class" idx
  ON idx."oid" = pi."indexrelid"
JOIN "pg_namespace" idx_ns
  ON idx_ns."oid" = idx."relnamespace"
JOIN "pg_am" am
  ON am."oid" = idx."relam"
JOIN "pg_class" tbl
  ON tbl."oid" = pi."indrelid"
JOIN "pg_namespace" tbl_ns
  ON tbl_ns."oid" = tbl."relnamespace"
WHERE (idx_ns."nspname" = 'public' AND idx."relname" = 'offers_merchant_canonical_active_uidx')
   OR (tbl_ns."nspname" = 'public' AND tbl."relname" = 'offers')
ORDER BY idx."relname" ASC;

-- 4. Summary of NULL vs non-NULL canonical_key and canonical_url totals
SELECT
  COUNT(*) AS "total_offers",
  COUNT("canonical_key") AS "non_null_canonical_key_count",
  COUNT(*) - COUNT("canonical_key") AS "null_canonical_key_count",
  COUNT("canonical_url") AS "non_null_canonical_url_count",
  COUNT(*) - COUNT("canonical_url") AS "null_canonical_url_count",
  COUNT(*) FILTER (WHERE "status" NOT IN ('REJECTED', 'EXPIRED')) AS "active_lifecycle_offers",
  COUNT(*) FILTER (
    WHERE "canonical_key" IS NULL
      AND "status" NOT IN ('REJECTED', 'EXPIRED')
  ) AS "active_null_canonical_key_count",
  COUNT(*) FILTER (
    WHERE "canonical_key" IS NOT NULL
      AND BTRIM("canonical_key") = ''
      AND "status" NOT IN ('REJECTED', 'EXPIRED')
  ) AS "active_blank_canonical_key_count",
  COUNT(*) FILTER (
    WHERE "canonical_key" IS NOT NULL
      AND "status" NOT IN ('REJECTED', 'EXPIRED')
  ) AS "active_non_null_canonical_key_count"
FROM "public"."offers";

-- 5. Distribution of Offer statuses across canonical persistence state
SELECT
  "status",
  COUNT(*) AS "total_count",
  COUNT("canonical_key") AS "with_canonical_key",
  COUNT(*) - COUNT("canonical_key") AS "without_canonical_key"
FROM "public"."offers"
GROUP BY "status"
ORDER BY "total_count" DESC, "status" ASC;

-- 6. Active duplicate (merchantId, canonical_key) groups violating the planned partial unique index
--    Planned index predicate: WHERE "canonical_key" IS NOT NULL AND "status" NOT IN ('REJECTED', 'EXPIRED')
SELECT
  o."merchantId",
  m."slug" AS "merchant_slug",
  o."canonical_key",
  COUNT(*) AS "active_duplicate_count",
  COUNT(DISTINCT o."productId") AS "distinct_product_count",
  ARRAY_AGG(o."id" ORDER BY o."createdAt" ASC, o."id" ASC) AS "offer_ids",
  ARRAY_AGG(o."status" ORDER BY o."createdAt" ASC, o."id" ASC) AS "statuses",
  ARRAY_AGG(o."productId" ORDER BY o."createdAt" ASC, o."id" ASC) AS "product_ids",
  ARRAY_AGG(o."originalUrl" ORDER BY o."createdAt" ASC, o."id" ASC) AS "original_urls"
FROM "public"."offers" o
JOIN "public"."merchants" m
  ON m."id" = o."merchantId"
WHERE o."canonical_key" IS NOT NULL
  AND o."status" NOT IN ('REJECTED', 'EXPIRED')
GROUP BY o."merchantId", m."slug", o."canonical_key"
HAVING COUNT(*) > 1
ORDER BY "active_duplicate_count" DESC, o."merchantId" ASC, o."canonical_key" ASC;

-- 7. Duplicate active (merchantId, canonical_url) groups (catches URL collisions even if canonical_key differs)
SELECT
  o."merchantId",
  m."slug" AS "merchant_slug",
  o."canonical_url",
  COUNT(*) AS "active_url_duplicate_count",
  COUNT(DISTINCT o."canonical_key") AS "distinct_canonical_keys",
  ARRAY_AGG(o."id" ORDER BY o."createdAt" ASC, o."id" ASC) AS "offer_ids",
  ARRAY_AGG(o."canonical_key" ORDER BY o."createdAt" ASC, o."id" ASC) AS "canonical_keys",
  ARRAY_AGG(o."status" ORDER BY o."createdAt" ASC, o."id" ASC) AS "statuses"
FROM "public"."offers" o
JOIN "public"."merchants" m
  ON m."id" = o."merchantId"
WHERE o."canonical_url" IS NOT NULL
  AND o."status" NOT IN ('REJECTED', 'EXPIRED')
GROUP BY o."merchantId", m."slug", o."canonical_url"
HAVING COUNT(*) > 1
ORDER BY "active_url_duplicate_count" DESC, o."merchantId" ASC;

-- 8. Pre-backfill coarse URL collision check across ALL active offers (useful while canonical_key IS NULL)
--    Note: PostgreSQL string splitting is a coarse heuristic only; definitive Flipkart pid / merchant rules
--    must be evaluated via backend/scripts/auditOfferCanonicalBackfill.ts (extractMerchantCanonicalIdentity).
SELECT
  o."merchantId",
  m."slug" AS "merchant_slug",
  LOWER(SPLIT_PART(SPLIT_PART(o."originalUrl", '#', 1), '?', 1)) AS "base_url_without_query",
  COUNT(*) AS "active_base_url_count",
  ARRAY_AGG(o."id" ORDER BY o."createdAt" ASC, o."id" ASC) AS "offer_ids",
  ARRAY_AGG(o."originalUrl" ORDER BY o."createdAt" ASC, o."id" ASC) AS "original_urls",
  ARRAY_AGG(o."status" ORDER BY o."createdAt" ASC, o."id" ASC) AS "statuses"
FROM "public"."offers" o
JOIN "public"."merchants" m
  ON m."id" = o."merchantId"
WHERE o."status" NOT IN ('REJECTED', 'EXPIRED')
GROUP BY
  o."merchantId",
  m."slug",
  LOWER(SPLIT_PART(SPLIT_PART(o."originalUrl", '#', 1), '?', 1))
HAVING COUNT(*) > 1
ORDER BY "active_base_url_count" DESC, o."merchantId" ASC;

-- 9. Historical overlap audit (active offer shares canonical_key with REJECTED/EXPIRED rows; valid under partial index)
SELECT
  o."merchantId",
  m."slug" AS "merchant_slug",
  o."canonical_key",
  COUNT(*) FILTER (WHERE o."status" NOT IN ('REJECTED', 'EXPIRED')) AS "active_count",
  COUNT(*) FILTER (WHERE o."status" IN ('REJECTED', 'EXPIRED')) AS "historical_count",
  ARRAY_AGG(o."id" ORDER BY o."createdAt" ASC, o."id" ASC) AS "offer_ids",
  ARRAY_AGG(o."status" ORDER BY o."createdAt" ASC, o."id" ASC) AS "statuses"
FROM "public"."offers" o
JOIN "public"."merchants" m
  ON m."id" = o."merchantId"
WHERE o."canonical_key" IS NOT NULL
GROUP BY o."merchantId", m."slug", o."canonical_key"
HAVING COUNT(*) FILTER (WHERE o."status" NOT IN ('REJECTED', 'EXPIRED')) >= 1
   AND COUNT(*) FILTER (WHERE o."status" IN ('REJECTED', 'EXPIRED')) >= 1
ORDER BY "historical_count" DESC, o."merchantId" ASC;

-- 10. Records requiring manual review before backfill / uniqueness enforcement
SELECT
  o."id" AS "offer_id",
  o."productId",
  o."merchantId",
  m."slug" AS "merchant_slug",
  m."isActive" AS "merchant_is_active",
  o."status",
  o."canonical_key",
  o."canonical_url",
  o."originalUrl",
  o."createdAt",
  CASE
    WHEN o."canonical_key" IS NOT NULL AND BTRIM(o."canonical_key") = ''
      THEN 'BLANK_CANONICAL_KEY'
    WHEN o."canonical_url" IS NOT NULL AND BTRIM(o."canonical_url") = ''
      THEN 'BLANK_CANONICAL_URL'
    WHEN (o."canonical_key" IS NULL) <> (o."canonical_url" IS NULL)
      THEN 'PARTIAL_CANONICAL_PAIR'
    WHEN o."canonical_key" LIKE '%:fallback:%'
      THEN 'NON_PRODUCT_OR_FALLBACK_KEY'
    WHEN o."canonical_key" IS NOT NULL AND SPLIT_PART(o."canonical_key", ':', 1) <> LOWER(m."slug")
      THEN 'MERCHANT_PREFIX_MISMATCH'
    WHEN o."originalUrl" !~* '^https?://'
      THEN 'INVALID_URL_SCHEME'
    WHEN o."originalUrl" ~* '^http://'
      THEN 'HTTP_URL_REQUIRES_HTTPS_REVIEW'
    WHEN o."originalUrl" ~* '^https?://([a-z0-9-]+\.)?(google\.[a-z.]+|bit\.ly|tinyurl\.com|t\.co|ow\.ly|rb\.gy|shorturl\.at|is\.gd|buff\.ly|goo\.gl|g\.co|share\.google|amzn\.to|fkrt\.it)(/|$)'
      THEN 'WRAPPER_OR_SHORTENER_URL'
    WHEN m."isActive" = false AND o."status" NOT IN ('REJECTED', 'EXPIRED')
      THEN 'ACTIVE_OFFER_ON_INACTIVE_MERCHANT'
    WHEN o."canonical_key" IS NULL AND o."status" NOT IN ('REJECTED', 'EXPIRED')
      THEN 'ACTIVE_NULL_CANONICAL_IDENTITY'
    ELSE 'REVIEW_OTHER'
  END AS "review_reason"
FROM "public"."offers" o
JOIN "public"."merchants" m
  ON m."id" = o."merchantId"
WHERE (o."canonical_key" IS NOT NULL AND BTRIM(o."canonical_key") = '')
   OR (o."canonical_url" IS NOT NULL AND BTRIM(o."canonical_url") = '')
   OR ((o."canonical_key" IS NULL) <> (o."canonical_url" IS NULL))
   OR o."canonical_key" LIKE '%:fallback:%'
   OR (o."canonical_key" IS NOT NULL AND SPLIT_PART(o."canonical_key", ':', 1) <> LOWER(m."slug"))
   OR o."originalUrl" !~* '^https?://'
   OR o."originalUrl" ~* '^http://'
   OR o."originalUrl" ~* '^https?://([a-z0-9-]+\.)?(google\.[a-z.]+|bit\.ly|tinyurl\.com|t\.co|ow\.ly|rb\.gy|shorturl\.at|is\.gd|buff\.ly|goo\.gl|g\.co|share\.google|amzn\.to|fkrt\.it)(/|$)'
   OR (m."isActive" = false AND o."status" NOT IN ('REJECTED', 'EXPIRED'))
   OR (o."canonical_key" IS NULL AND o."status" NOT IN ('REJECTED', 'EXPIRED'))
ORDER BY o."status" ASC, o."createdAt" ASC, o."id" ASC;
