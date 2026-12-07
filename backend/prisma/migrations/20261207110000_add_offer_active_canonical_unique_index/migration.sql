-- Phase 2.5.6 Stage 5: Reconcile and enforce active offer partial unique index.
-- Notes:
--   - Prisma schema cannot natively represent PostgreSQL partial unique indexes (WHERE ...).
--   - On production Neon, "offers_merchant_canonical_active_uidx" was created out-of-band with
--     CREATE UNIQUE INDEX CONCURRENTLY (Stage 4) and is reconciled via `prisma migrate resolve --applied`.
--   - CONCURRENTLY is intentionally omitted here because Prisma executes migration.sql inside a transaction.
--   - Precondition and postcondition guards inspect PostgreSQL system catalogs (pg_index, pg_class,
--     pg_namespace, pg_am, pg_attribute, pg_get_expr(), pg_get_indexdef()) and fail loudly on any mismatch.

DO $$
DECLARE
  v_schema CONSTANT text := current_schema();
  v_index_name CONSTANT text := 'offers_merchant_canonical_active_uidx';
  v_expected_pred CONSTANT text := '((canonical_key IS NOT NULL) AND (status <> ALL (ARRAY[''REJECTED''::text, ''EXPIRED''::text])))';
  v_expected_def_qualified text;
  v_expected_def_unqualified text;
  v_idx RECORD;
BEGIN
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: current_schema() is NULL';
  END IF;

  v_expected_def_qualified := format(
    'CREATE UNIQUE INDEX %I ON %I.%I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    v_schema,
    'offers',
    v_expected_pred
  );
  v_expected_def_unqualified := format(
    'CREATE UNIQUE INDEX %I ON %I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    'offers',
    v_expected_pred
  );

  SELECT
    idx_ns."nspname" AS index_schema,
    tbl_ns."nspname" AS table_schema,
    tbl."relname" AS table_name,
    am."amname" AS am_name,
    pi."indisunique",
    pi."indisvalid",
    pi."indisready",
    pi."indislive",
    pi."indnkeyatts",
    pi."indnatts",
    (pi."indexprs" IS NOT NULL) AS has_expressions,
    (
      SELECT ARRAY_AGG(a."attname"::text ORDER BY k."ord")
      FROM unnest(pi."indkey"::int2[]) WITH ORDINALITY AS k("attnum", "ord")
      LEFT JOIN "pg_attribute" a
        ON a."attrelid" = pi."indrelid"
       AND a."attnum" = k."attnum"
       AND NOT a."attisdropped"
      WHERE k."ord" <= pi."indnkeyatts"
    ) AS key_columns,
    pg_get_expr(pi."indpred", pi."indrelid") AS pred_expr,
    pg_get_indexdef(pi."indexrelid") AS index_def
  INTO v_idx
  FROM "pg_index" pi
  JOIN "pg_class" idx ON idx."oid" = pi."indexrelid"
  JOIN "pg_namespace" idx_ns ON idx_ns."oid" = idx."relnamespace"
  JOIN "pg_am" am ON am."oid" = idx."relam"
  JOIN "pg_class" tbl ON tbl."oid" = pi."indrelid"
  JOIN "pg_namespace" tbl_ns ON tbl_ns."oid" = tbl."relnamespace"
  WHERE idx_ns."nspname" = v_schema
    AND idx."relname" = v_index_name;

  IF FOUND THEN
    IF (
      v_idx.index_schema <> v_schema
      OR v_idx.table_schema <> v_schema
      OR v_idx.table_name <> 'offers'
      OR v_idx.am_name <> 'btree'
      OR NOT v_idx.indisunique
      OR NOT v_idx.indisvalid
      OR NOT v_idx.indisready
      OR NOT v_idx.indislive
      OR v_idx.indnkeyatts <> 2
      OR v_idx.indnatts <> 2
      OR v_idx.has_expressions
      OR v_idx.key_columns IS DISTINCT FROM ARRAY['merchantId', 'canonical_key']::text[]
      OR v_idx.pred_expr IS DISTINCT FROM v_expected_pred
      OR (
        v_idx.index_def IS DISTINCT FROM v_expected_def_qualified
        AND v_idx.index_def IS DISTINCT FROM v_expected_def_unqualified
      )
    ) THEN
      RAISE EXCEPTION 'Precondition failed: existing index "%.%" does not match expected partial unique definition (table=%.%, unique=%, valid=%, ready=%, live=%, key_atts=%, total_atts=%, cols=%, pred=%, def=%)',
        v_idx.index_schema,
        v_index_name,
        v_idx.table_schema,
        v_idx.table_name,
        v_idx.indisunique,
        v_idx.indisvalid,
        v_idx.indisready,
        v_idx.indislive,
        v_idx.indnkeyatts,
        v_idx.indnatts,
        v_idx.key_columns,
        v_idx.pred_expr,
        v_idx.index_def;
    END IF;
  END IF;
END $$;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "offers_merchant_canonical_active_uidx"
ON "offers"("merchantId", "canonical_key")
WHERE "canonical_key" IS NOT NULL
  AND "status" NOT IN ('REJECTED', 'EXPIRED');

DO $$
DECLARE
  v_schema CONSTANT text := current_schema();
  v_index_name CONSTANT text := 'offers_merchant_canonical_active_uidx';
  v_expected_pred CONSTANT text := '((canonical_key IS NOT NULL) AND (status <> ALL (ARRAY[''REJECTED''::text, ''EXPIRED''::text])))';
  v_expected_def_qualified text;
  v_expected_def_unqualified text;
  v_idx RECORD;
BEGIN
  IF v_schema IS NULL THEN
    RAISE EXCEPTION 'Postcondition failed: current_schema() is NULL';
  END IF;

  v_expected_def_qualified := format(
    'CREATE UNIQUE INDEX %I ON %I.%I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    v_schema,
    'offers',
    v_expected_pred
  );
  v_expected_def_unqualified := format(
    'CREATE UNIQUE INDEX %I ON %I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    'offers',
    v_expected_pred
  );

  SELECT
    idx_ns."nspname" AS index_schema,
    tbl_ns."nspname" AS table_schema,
    tbl."relname" AS table_name,
    am."amname" AS am_name,
    pi."indisunique",
    pi."indisvalid",
    pi."indisready",
    pi."indislive",
    pi."indnkeyatts",
    pi."indnatts",
    (pi."indexprs" IS NOT NULL) AS has_expressions,
    (
      SELECT ARRAY_AGG(a."attname"::text ORDER BY k."ord")
      FROM unnest(pi."indkey"::int2[]) WITH ORDINALITY AS k("attnum", "ord")
      LEFT JOIN "pg_attribute" a
        ON a."attrelid" = pi."indrelid"
       AND a."attnum" = k."attnum"
       AND NOT a."attisdropped"
      WHERE k."ord" <= pi."indnkeyatts"
    ) AS key_columns,
    pg_get_expr(pi."indpred", pi."indrelid") AS pred_expr,
    pg_get_indexdef(pi."indexrelid") AS index_def
  INTO v_idx
  FROM "pg_index" pi
  JOIN "pg_class" idx ON idx."oid" = pi."indexrelid"
  JOIN "pg_namespace" idx_ns ON idx_ns."oid" = idx."relnamespace"
  JOIN "pg_am" am ON am."oid" = idx."relam"
  JOIN "pg_class" tbl ON tbl."oid" = pi."indrelid"
  JOIN "pg_namespace" tbl_ns ON tbl_ns."oid" = tbl."relnamespace"
  WHERE idx_ns."nspname" = v_schema
    AND idx."relname" = v_index_name;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Postcondition failed: index "%.%" does not exist',
      v_schema,
      v_index_name;
  END IF;

  IF (
    v_idx.index_schema <> v_schema
    OR v_idx.table_schema <> v_schema
    OR v_idx.table_name <> 'offers'
    OR v_idx.am_name <> 'btree'
    OR NOT v_idx.indisunique
    OR NOT v_idx.indisvalid
    OR NOT v_idx.indisready
    OR NOT v_idx.indislive
    OR v_idx.indnkeyatts <> 2
    OR v_idx.indnatts <> 2
    OR v_idx.has_expressions
    OR v_idx.key_columns IS DISTINCT FROM ARRAY['merchantId', 'canonical_key']::text[]
    OR v_idx.pred_expr IS DISTINCT FROM v_expected_pred
    OR (
      v_idx.index_def IS DISTINCT FROM v_expected_def_qualified
      AND v_idx.index_def IS DISTINCT FROM v_expected_def_unqualified
    )
  ) THEN
    RAISE EXCEPTION 'Postcondition failed: index "%.%" does not match expected partial unique definition (table=%.%, unique=%, valid=%, ready=%, live=%, key_atts=%, total_atts=%, cols=%, pred=%, def=%)',
      v_idx.index_schema,
      v_index_name,
      v_idx.table_schema,
      v_idx.table_name,
      v_idx.indisunique,
      v_idx.indisvalid,
      v_idx.indisready,
      v_idx.indislive,
      v_idx.indnkeyatts,
      v_idx.indnatts,
      v_idx.key_columns,
      v_idx.pred_expr,
      v_idx.index_def;
  END IF;
END $$;
