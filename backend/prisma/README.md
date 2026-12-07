# Asli Cart Prisma Migration & Partial Index Workflow Guide

## 1. SQL-Managed Partial Unique Index (`offers_merchant_canonical_active_uidx`)

Active offer canonical-key uniqueness is enforced in PostgreSQL by the partial unique index:

```sql
CREATE UNIQUE INDEX "offers_merchant_canonical_active_uidx"
ON "offers"("merchantId", "canonical_key")
WHERE "canonical_key" IS NOT NULL
  AND "status" NOT IN ('REJECTED', 'EXPIRED');
```

- **Why this index must remain SQL-managed:** Prisma ORM (`6.19.3`) `schema.prisma` syntax cannot express partial index predicates (`WHERE ...`). Replacing `@@index([merchantId, canonicalKey])` in [schema.prisma](./schema.prisma) with `@unique` / `@@unique([merchantId, canonicalKey])` would enforce global uniqueness across all rows and break valid duplicate `canonical_key` rows whose `status` is `REJECTED` or `EXPIRED` (as well as breaking the mapping to `"offers_merchantId_canonical_key_idx"`).
- Therefore, [schema.prisma](./schema.prisma) keeps `@@index([merchantId, canonicalKey])`, while the partial unique index is managed in SQL migration [20261207110000_add_offer_active_canonical_unique_index/migration.sql](./migrations/20261207110000_add_offer_active_canonical_unique_index/migration.sql).

## 2. Expected `prisma migrate diff` Behavior (Partial-Index Limitation)

Because `schema.prisma` does not declare partial index `WHERE` clauses:

- When comparing a migrated PostgreSQL database (`prisma migrate deploy` through all 11 migrations) against `prisma/schema.prisma` using:
  ```bash
  npx prisma migrate diff --from-url "$DB_URL" --to-schema-datamodel prisma/schema.prisma --script
  ```
  Prisma `schema-engine` can emit `DROP INDEX "offers_merchant_canonical_active_uidx";` (depending on Prisma version introspection behavior).
- **This output reflects Prisma's schema-language limitation, not a database defect or schema misalignment**, provided no other `DROP INDEX`, `CREATE INDEX`, `ALTER TABLE`, `CREATE TABLE`, `DROP TABLE`, or column/type changes appear.
- **NEVER execute generated `prisma migrate diff` SQL blindly**, and **NEVER commit an auto-generated migration containing `DROP INDEX "offers_merchant_canonical_active_uidx";`** — doing so would silently remove active duplicate protection.

## 3. Rules for Future Migrations & Shadow Databases

When creating new migrations with `prisma migrate dev`:

1. **Generate migrations with `--create-only` first:**
   ```bash
   npx prisma migrate dev --create-only --name <descriptive_migration_name>
   ```
2. **Inspect the generated `migration.sql` before applying it:**
   - Because Prisma replays [migrations/](./migrations) in a shadow database and diffs the result against [schema.prisma](./schema.prisma), Prisma may auto-insert `DROP INDEX "offers_merchant_canonical_active_uidx";` into new draft migrations.
   - **Delete any `DROP INDEX "offers_merchant_canonical_active_uidx";` line** from the new migration before applying it locally or committing it.
   - Confirm no unintended changes appear for `offers_merchantId_canonical_key_idx` or existing `offers` columns.
3. **Never add `CONCURRENTLY` inside Prisma `migration.sql` files:**
   - Prisma executes `migration.sql` inside a PostgreSQL transaction block (`SQLSTATE 25001` rejects `CREATE/DROP INDEX CONCURRENTLY` in a transaction).
   - For large production tables requiring non-blocking indexing: apply `CREATE UNIQUE INDEX CONCURRENTLY` out-of-band over `DIRECT_URL`, verify PostgreSQL catalog state (`indisunique`, `indisvalid`, `indisready`, `indislive`, ordered key columns, and `pg_get_expr(indpred, indrelid)`), create the corresponding transactional/guarded `migration.sql`, and reconcile production history with `prisma migrate resolve --applied "<migration_dir>"` only after isolated CI verification passes.
4. **Verify drift in isolated CI PostgreSQL 16:**
   - Push changes to trigger [backend-tests.yml](../../.github/workflows/backend-tests.yml), which executes `Phase 2.5.6 Stage 5 Fresh Prisma Deploy & Drift Verification` against `postgres:16-alpine` and fails loudly on any `DROP INDEX "offers_merchantId_canonical_key_idx"`, unexpected index statement, `ALTER TABLE`, or `CREATE/DROP TABLE` diff.
