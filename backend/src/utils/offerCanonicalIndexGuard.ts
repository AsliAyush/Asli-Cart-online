export const OFFER_PARTIAL_UNIQUE_INDEX_NAME = 'offers_merchant_canonical_active_uidx';
export const OFFER_TABLE_NAME = 'offers';
export const EXPECTED_OFFER_INDEX_COLUMNS = ['merchantId', 'canonical_key'] as const;
export const EXPECTED_OFFER_INDEX_PREDICATE_EXPR =
  "((canonical_key IS NOT NULL) AND (status <> ALL (ARRAY['REJECTED'::text, 'EXPIRED'::text])))";

const PG_IDENTIFIER_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function assertSafePgIdentifier(identifier: string, label: string): string {
  if (!identifier || !PG_IDENTIFIER_REGEX.test(identifier)) {
    throw new Error(`Invalid PostgreSQL ${label}: "${identifier}"`);
  }
  return identifier;
}

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function buildCatalogVerificationCheckCondition(): string {
  const escapedPred = escapeSqlLiteral(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);
  return `
    v_idx.index_schema <> v_schema
    OR v_idx.table_schema <> v_schema
    OR v_idx.table_name <> '${OFFER_TABLE_NAME}'
    OR v_idx.am_name <> 'btree'
    OR NOT v_idx.indisunique
    OR NOT v_idx.indisvalid
    OR NOT v_idx.indisready
    OR NOT v_idx.indislive
    OR v_idx.indnkeyatts <> 2
    OR v_idx.indnatts <> 2
    OR v_idx.has_expressions
    OR v_idx.key_columns IS DISTINCT FROM ARRAY['merchantId', 'canonical_key']::text[]
    OR v_idx.pred_expr IS DISTINCT FROM '${escapedPred}'
    OR (
      v_idx.index_def IS DISTINCT FROM v_expected_def_qualified
      AND v_idx.index_def IS DISTINCT FROM v_expected_def_unqualified
    )
  `.trim();
}

/**
 * Generates a read-only PostgreSQL catalog query joining pg_index, pg_class, pg_namespace,
 * pg_am, pg_attribute, pg_get_expr(), and pg_get_indexdef() for verifying the exact
 * structure and health of `"offers_merchant_canonical_active_uidx"`.
 */
export function buildOfferPartialUniqueIndexCatalogQuerySql(schemaName = 'public'): string {
  const safeSchema = assertSafePgIdentifier(schemaName, 'schema name');
  return `
SELECT
  idx_ns."nspname" AS "index_schema",
  tbl_ns."nspname" AS "table_schema",
  tbl."relname" AS "table_name",
  idx."relname" AS "index_name",
  am."amname" AS "access_method",
  pi."indisunique",
  pi."indisvalid",
  pi."indisready",
  pi."indislive",
  pi."indnkeyatts",
  pi."indnatts",
  (pi."indexprs" IS NOT NULL) AS "has_expressions",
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
  pg_get_indexdef(pi."indexrelid") AS "index_def"
FROM "pg_index" pi
JOIN "pg_class" idx ON idx."oid" = pi."indexrelid"
JOIN "pg_namespace" idx_ns ON idx_ns."oid" = idx."relnamespace"
JOIN "pg_am" am ON am."oid" = idx."relam"
JOIN "pg_class" tbl ON tbl."oid" = pi."indrelid"
JOIN "pg_namespace" tbl_ns ON tbl_ns."oid" = tbl."relnamespace"
WHERE (idx_ns."nspname" = '${safeSchema}' AND idx."relname" = '${OFFER_PARTIAL_UNIQUE_INDEX_NAME}')
   OR (tbl_ns."nspname" = '${safeSchema}' AND tbl."relname" = '${OFFER_TABLE_NAME}')
ORDER BY idx."relname" ASC;
  `.trim();
}

/**
 * Generates a PostgreSQL DO $$ precondition block using pg_index, pg_class, pg_namespace,
 * pg_attribute, pg_get_expr(), and pg_get_indexdef().
 *
 * - Passes if no index named `offers_merchant_canonical_active_uidx` exists yet in the schema.
 * - Passes if an existing index with that name matches schema, table, ordered columns, btree AM,
 *   uniqueness, valid/ready/live flags, and exact partial predicate.
 * - Raises an exception if an existing index is invalid, on the wrong table/schema, non-unique,
 *   has wrong/extra columns, uses expressions, or has a mismatched partial predicate.
 */
export function buildOfferPartialUniqueIndexPreconditionSql(schemaName = 'public'): string {
  const safeSchema = assertSafePgIdentifier(schemaName, 'schema name');
  const escapedPred = escapeSqlLiteral(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);

  return `
DO $$
DECLARE
  v_schema CONSTANT text := '${safeSchema}';
  v_index_name CONSTANT text := '${OFFER_PARTIAL_UNIQUE_INDEX_NAME}';
  v_expected_def_qualified CONSTANT text := format(
    'CREATE UNIQUE INDEX %I ON %I.%I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    v_schema,
    '${OFFER_TABLE_NAME}',
    '${escapedPred}'
  );
  v_expected_def_unqualified CONSTANT text := format(
    'CREATE UNIQUE INDEX %I ON %I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    '${OFFER_TABLE_NAME}',
    '${escapedPred}'
  );
  v_idx RECORD;
BEGIN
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
    IF (${buildCatalogVerificationCheckCondition()}) THEN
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
  `.trim();
}

export function buildCreateOfferPartialUniqueIndexSql(options?: {
  schemaName?: string;
  concurrently?: boolean;
  ifNotExists?: boolean;
}): string {
  const safeSchema = assertSafePgIdentifier(options?.schemaName ?? 'public', 'schema name');
  const concurrentlyClause = options?.concurrently ? ' CONCURRENTLY' : '';
  const ifNotExistsClause = options?.ifNotExists ? ' IF NOT EXISTS' : '';

  return `
CREATE UNIQUE INDEX${concurrentlyClause}${ifNotExistsClause} "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}"
ON "${safeSchema}"."${OFFER_TABLE_NAME}"("merchantId", "canonical_key")
WHERE "canonical_key" IS NOT NULL
  AND "status" NOT IN ('REJECTED', 'EXPIRED')
  `.trim();
}

/**
 * Generates a PostgreSQL DO $$ postcondition block verifying that `"offers_merchant_canonical_active_uidx"`
 * exists on `"<schema>"."offers"` with exact schema, table, btree AM, uniqueness, valid/ready/live
 * state, exact ordered columns `("merchantId", "canonical_key")`, zero extra key/include columns,
 * and exact partial predicate.
 */
export function buildOfferPartialUniqueIndexPostconditionSql(schemaName = 'public'): string {
  const safeSchema = assertSafePgIdentifier(schemaName, 'schema name');
  const escapedPred = escapeSqlLiteral(EXPECTED_OFFER_INDEX_PREDICATE_EXPR);

  return `
DO $$
DECLARE
  v_schema CONSTANT text := '${safeSchema}';
  v_index_name CONSTANT text := '${OFFER_PARTIAL_UNIQUE_INDEX_NAME}';
  v_expected_def_qualified CONSTANT text := format(
    'CREATE UNIQUE INDEX %I ON %I.%I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    v_schema,
    '${OFFER_TABLE_NAME}',
    '${escapedPred}'
  );
  v_expected_def_unqualified CONSTANT text := format(
    'CREATE UNIQUE INDEX %I ON %I USING btree ("merchantId", canonical_key) WHERE %s',
    v_index_name,
    '${OFFER_TABLE_NAME}',
    '${escapedPred}'
  );
  v_idx RECORD;
BEGIN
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

  IF (${buildCatalogVerificationCheckCondition()}) THEN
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
  `.trim();
}

/**
 * Ordered statements for a transactional migration (precondition -> CREATE UNIQUE INDEX IF NOT EXISTS -> postcondition).
 */
export function buildOfferPartialUniqueIndexMigrationStatements(schemaName = 'public'): string[] {
  return [
    buildOfferPartialUniqueIndexPreconditionSql(schemaName),
    buildCreateOfferPartialUniqueIndexSql({
      schemaName,
      concurrently: false,
      ifNotExists: true,
    }),
    buildOfferPartialUniqueIndexPostconditionSql(schemaName),
  ];
}

const PG_DOLLAR_TAG_REGEX = /^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/;

/**
 * Splits a PostgreSQL migration SQL script into top-level executable statements while
 * preserving single-quoted strings, double-quoted identifiers, dollar-quoted PL/pgSQL
 * blocks (e.g. `DO $$ ... END $$;`), line comments (`--`), and block comments (`/* ... *\/`).
 */
export function splitPgSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let blockCommentDepth = 0;
  let dollarTag: string | null = null;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        current += '\n';
      }
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        blockCommentDepth += 1;
        i += 1;
      } else if (ch === '*' && next === '/') {
        blockCommentDepth -= 1;
        i += 1;
      }
      continue;
    }

    if (dollarTag !== null) {
      if (ch === '$' && sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
        continue;
      }
      current += ch;
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i += 1;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"' && next === '"') {
        current += next;
        i += 1;
      } else if (ch === '"') {
        inDoubleQuote = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      blockCommentDepth = 1;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '$') {
      const match = PG_DOLLAR_TAG_REGEX.exec(sql.slice(i));
      if (match) {
        dollarTag = match[0];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }

    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      continue;
    }

    current += ch;
  }

  const trailing = current.trim();
  if (trailing.length > 0) {
    statements.push(trailing);
  }
  return statements;
}

export interface PrismaMigrateDiffClassification {
  rawSql: string;
  statements: string[];
  hasAnyStatements: boolean;
  dropsPartialUniqueIndex: boolean;
  dropsCanonicalKeyIndex: boolean;
  otherIndexStatements: string[];
  alterTableStatements: string[];
  tableLifecycleStatements: string[];
  unexpectedStatements: string[];
  driftKind: 'NONE' | 'PARTIAL_UNIQUE_INDEX_ONLY' | 'UNEXPECTED_DRIFT';
  partialIndexLimitationNote: string | null;
}

const DROP_PARTIAL_UNIQUE_INDEX_REGEX =
  /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\.)?"?offers_merchant_canonical_active_uidx"?(?:\s+RESTRICT)?$/i;

const DROP_CANONICAL_KEY_INDEX_REGEX =
  /^DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?:(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_]*)\.)?"?offers_merchantId_canonical_key_idx"?(?:\s+(?:CASCADE|RESTRICT))?$/i;

/**
 * Classifies SQL produced by `prisma migrate diff --script` to distinguish the expected
 * PostgreSQL-only partial unique index limitation (`offers_merchant_canonical_active_uidx`)
 * from any unexpected table, column, type, or index drift.
 */
export function classifyPrismaMigrateDiffSql(diffSql: string): PrismaMigrateDiffClassification {
  const statements = splitPgSqlStatements(diffSql);
  let dropsPartialUniqueIndex = false;
  let dropsCanonicalKeyIndex = false;
  const otherIndexStatements: string[] = [];
  const alterTableStatements: string[] = [];
  const tableLifecycleStatements: string[] = [];
  const unexpectedStatements: string[] = [];

  for (const stmt of statements) {
    const normalized = stmt.replace(/\s+/g, ' ').trim();

    if (DROP_PARTIAL_UNIQUE_INDEX_REGEX.test(normalized)) {
      dropsPartialUniqueIndex = true;
      continue;
    }

    if (DROP_CANONICAL_KEY_INDEX_REGEX.test(normalized)) {
      dropsCanonicalKeyIndex = true;
      unexpectedStatements.push(normalized);
      continue;
    }

    if (/^(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b/i.test(normalized)) {
      otherIndexStatements.push(normalized);
      unexpectedStatements.push(normalized);
      continue;
    }

    if (/^ALTER\s+TABLE\b/i.test(normalized)) {
      alterTableStatements.push(normalized);
      unexpectedStatements.push(normalized);
      continue;
    }

    if (/^(?:CREATE|DROP)\s+TABLE\b/i.test(normalized)) {
      tableLifecycleStatements.push(normalized);
      unexpectedStatements.push(normalized);
      continue;
    }

    unexpectedStatements.push(normalized);
  }

  const driftKind: PrismaMigrateDiffClassification['driftKind'] =
    unexpectedStatements.length > 0
      ? 'UNEXPECTED_DRIFT'
      : dropsPartialUniqueIndex
        ? 'PARTIAL_UNIQUE_INDEX_ONLY'
        : 'NONE';

  const partialIndexLimitationNote = dropsPartialUniqueIndex
    ? `Prisma migrate diff emitted DROP INDEX for "${OFFER_PARTIAL_UNIQUE_INDEX_NAME}" because schema.prisma (Prisma ORM 6.19.3) cannot natively represent PostgreSQL partial unique indexes (WHERE canonical_key IS NOT NULL AND status NOT IN ('REJECTED', 'EXPIRED')). Do NOT apply generated diff SQL blindly; this index must remain SQL-managed.`
    : null;

  return {
    rawSql: diffSql,
    statements,
    hasAnyStatements: statements.length > 0,
    dropsPartialUniqueIndex,
    dropsCanonicalKeyIndex,
    otherIndexStatements,
    alterTableStatements,
    tableLifecycleStatements,
    unexpectedStatements,
    driftKind,
    partialIndexLimitationNote,
  };
}
