# Asli Cart SerpAPI Google Shopping Discovery — Phase 2A / 2A.1 Guardrails & Policies

## 1. Strict Read-Only Preview Scope (`POST /api/v1/product-manager/discovery/serpapi/preview`)

- Requires `SERPAPI_ENABLED=true` and non-empty `SERPAPI_API_KEY` (disabled by default: `SERPAPI_ENABLED=false`).
- Requires authenticated `PRODUCT_MANAGER` or `SUPER_ADMIN` role with `productDiscovery:view` permission.
- Performs zero database writes (`dryRun: true`, `databaseWritesPerformed: false`), zero Cuelinks affiliate conversions, zero scheduled jobs, and zero automatic imports or approvals.

## 2. Rate Limiting (`serpapiPreviewRateLimiter`)

- Applied strictly once on `POST /product-manager/discovery/serpapi/preview`.
- Keyed per authenticated user (`user:<id>`), falling back to hashed IP (`ip:<sha256>`) if `req.user` is absent.
- Defaults: `SERPAPI_PREVIEW_RATE_LIMIT_MAX=20` per `SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS=900000` (15 minutes).
- Backed by Redis fixed-window atomic Lua (`INCR` + `PEXPIRE`) when Redis is ready.
- Fail-closed in multi-instance production (`503 Service Unavailable`) when Redis is unavailable without verified single-instance override (`distributedLock.isMemoryFallbackAllowed()`).
- Returns HTTP `429` with `{ success: false, message: ... }` plus standard `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and `Retry-After` headers.

## 3. Global Daily & Monthly SerpAPI Call Budget (`SerpApiGlobalBudgetManager`)

- Enforced atomically across all application instances via Redis Lua scripts over UTC daily (`YYYY-MM-DD`) and monthly (`YYYY-MM`) buckets.
- Conservative defaults: `SERPAPI_DAILY_GLOBAL_CALL_BUDGET=250`, `SERPAPI_MONTHLY_GLOBAL_CALL_BUDGET=2000`.
- **Safe Reservation TTL (`SERPAPI_BUDGET_RESERVATION_TTL_SECONDS`):**
  - Sequential worst-case upstream HTTP execution duration is `(SERPAPI_MAX_SEARCH_REQUESTS_PER_RUN + SERPAPI_MAX_PRODUCT_LOOKUPS_PER_RUN) * SERPAPI_TIMEOUT_MS = (5 + 25) * 60s = 1,800s` (30 minutes).
  - Default reservation TTL is **`2100` seconds** (35 minutes, leaving a 300-second post-resolution buffer above the 1,800s theoretical upstream worst case).
  - At reservation time, `getResolvedReservationTtlSeconds(requestedCalls, timeoutMs)` dynamically enforces `max(SERPAPI_BUDGET_RESERVATION_TTL_SECONDS, requestedCalls * ceil(timeoutMs / 1000) + 300)` (up to `86400s`), ensuring a legitimately long-running preview never loses its reservation key before settling while UTC daily/monthly bucket TTLs always stay at least `reservationTtlSeconds + 600` seconds longer.
- Two-phase atomic reservation & settlement:
  1. Reserves worst-case call slots (`maxSearchRequests + maxProductLookups`) before issuing any upstream SerpAPI HTTP call.
  2. Tracks actual outgoing HTTP calls (`searchGoogleShopping`, `getGoogleProduct`, `getGoogleImmersiveProduct`) via `SerpApiClient` execution hooks (`onBeforeHttpRequest`) with zero automatic retries.
  3. Settles once in `finally`, deleting the one-time reservation key in Lua (`SETTLE_BUDGET_LUA`) across all outcomes (success, upstream timeout, HTTP 429, other upstream errors, lock renewal failure, lock ownership loss, request cancellation, and unexpected exceptions) so unused slots are refunded cleanly without double-refunds or over-refunds beyond the original reservation.
  4. **Crash behavior:** If a Node process terminates unexpectedly before `finally` executes, `dailyKey` and `monthlyKey` retain the conservative worst-case reservation deduction so global spending limits cannot be bypassed or undercounted; `reservationKey` expires harmlessly in Redis after `reservationTtlSeconds` so keys never leak permanently.
  5. **Settlement failure safety:** If Redis becomes unreachable during `settleBudget`, the failure is logged without throwing/masking the request outcome and the conservative deduction stays intact in Redis (`backend: 'redis'` never falls back to memory during settlement).
  6. Cache hits return before `reserveBudget()` and consume **zero** global call budget.
- Fails closed (`503 Service Unavailable`) if Redis is unavailable in multi-instance production, and returns HTTP `429` without internal Redis keys when the budget limit is exhausted.

## 4. Shared Preview Query Cache (`SerpApiPreviewCache`)

- Versioned key: `cache:serpapi:preview:v1:<sha256>` (`SERPAPI_PREVIEW_CACHE_VERSION = 'v1'`).
- Key inputs: authorization `scope`, normalized `query`, resolved `categoryId`, `gl`, `hl`, normalized `location`, `currency`, `minPrice`, `maxPrice`, `minRating`, sorted unique `allowedMerchants`, `pageToken`, `start`, `num`, `maxProducts`, `maxSearchRequests`, and `maxProductLookups`.
- Short configurable TTL: `SERPAPI_PREVIEW_CACHE_TTL_SECONDS` (default `300`, `0` disables caching, max `3600`).
- Bounded fallback memory store: LRU eviction capped at `SERPAPI_PREVIEW_CACHE_MAX_MEMORY_ENTRIES` (default `100`, max `1000`).
- Freshness metadata: `cache` returns `{ hit, keyVersion, ttlSeconds, cachedAt, ageSeconds }` without exposing Redis internals. Because cached preview snapshots are not invalidated by concurrent catalog writes, `duplicateOffer`, `discoveredProductHint`, and `matchedCatalogProduct` hints may become stale for up to `ttlSeconds`; Phase 2B import must re-verify live database state.
- Exclusions: Never caches errors, timeouts, HTTP `429`, rate-limited partial runs (`budget.rateLimited` or `lookupRequestsSkippedRateLimit > 0`), lock-loss aborted runs, or credential-bearing strings. Cache read/write errors fall back cleanly without failing requests.

## 5. Concurrency Lock & Safe Periodic Renewal (`DistributedLockManager`)

- Lock key: `serpapi:preview:v1:<fingerprint>` acquired with ownership UUID token (`SERPAPI_PREVIEW_LOCK_TTL_SECONDS=30`).
- Double-checked cache read prevents duplicate upstream calls.
- Periodic renewal runs safely every `ttl / 3` ms (`10s` for `30s` TTL) with timer `.unref()` and guaranteed `clearInterval` cleanup in `finally`.
- If `renewLock` returns `false` or fails (lock expired or ownership lost), an `AbortController` immediately aborts further `SerpApiClient` HTTP requests and stops `SerpApiUrlResolver` follow-up lookups (`HTTP 409 Conflict`), without caching partial results or releasing another request's newer lock (`releaseLock(lockKey, token)`).
- Concurrent identical callers briefly wait/poll cache up to `SERPAPI_PREVIEW_LOCK_WAIT_MS` (default `1500`); if still in-flight, return HTTP `409 Conflict`.

## 6. Price, Image, Currency & Timeout Policies

- **Timeout Clamping:** `SerpApiClient.getResolvedTimeoutMs()` strictly clamps runtime/env/constructor timeouts to `[500, 60000]` ms.
- **Pagination:** `budget.nextPageToken` returns SerpAPI's real `next_page_token` only when `paginationStoppedReason === 'search_budget_exhausted'` and a next page token exists; otherwise `null`.
- **Currency Policy (INR-only):** Asli Cart operates strictly in `INR` (`Offer.currency = 'INR'`, `₹` pricing). Non-`INR` results and non-`INR` currency filters are rejected/excluded explicitly with zero silent currency conversion.
- **Image Validation:** Missing, HTTP, malformed, or placeholder (`via.placeholder.com`) image URLs are never invented or accepted silently; `proposedProduct.mainImage` remains `null` with `hasValidMainImage: false` and explicit `imageValidationReason` / `matchReasons` flag.
- **Missing `originalPrice` & Phase 2B Fallback Policy:** Preview preserves `originalPrice: null` when upstream omits `old_price` / `extracted_old_price`. Because DB `Offer.originalPrice` is non-nullable (`Decimal(10, 2)`), Phase 2B import requires an explicit operator-supplied MRP or an explicit opt-in flag (`useSellingPriceAsOriginalPrice: true`) rather than silently altering preview data.

## 7. Phase 2B Import Workflow (`POST /api/v1/product-manager/discovery/serpapi/import`)

- **Authorization:** Requires authenticated `PRODUCT_MANAGER` or `SUPER_ADMIN` role with `productDiscovery:create` permission (`POST /api/v1/product-manager/discovery/serpapi/import`).
- **Explicit Selection Only (Zero Auto-Guessing):** Requires explicit `mode` (`CREATE_NEW_PRODUCT` or `ATTACH_TO_EXISTING_PRODUCT`) and a single explicitly chosen `selectedOffer` (`merchantId`, optional `merchantSlug` cross-check, `title`, `resolvedUrl`, `sellingPrice`, `INR` currency, and explicit `originalPrice` or `useSellingPriceAsOriginalPrice=true`).
- **Strictly `DRAFT` Status (No Auto-Publishing):** New `Product` records and imported `Offer` records are created exclusively in `DRAFT` status (`isAssignedToSmm: false`) and flow through existing Super Admin approval (`submitForApproval` -> `approveProduct` / `approveOffer` -> publish). When attaching to an existing product, the existing product's status is left unchanged (`ARCHIVED` targets rejected).
- **Concurrency & Canonical Uniqueness:** Acquires `offer:canonical:<merchantId>:<sha256(canonicalKey)>` distributed lock, runs duplicate pre-checks before external HTTP calls, converts links via existing `OfferService.resolveAffiliateConversion()` (`CuelinksLinkConversionService`) **outside** the database transaction (always preserving `originalUrl` on failure/unconfigured), renews the lock lease, then atomically persists records (`Product`, `Offer`, `PriceHistory`, `AffiliateLink` if converted, and `AuditLog`) inside `prisma.$transaction`, protected by `offers_merchant_canonical_active_uidx`.
