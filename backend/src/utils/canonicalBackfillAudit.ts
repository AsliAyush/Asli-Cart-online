import type { PrismaClient } from '@prisma/client';
import {
  extractMerchantCanonicalIdentity,
  type MerchantCanonicalIdentity,
} from './merchantCanonicalIdentity.js';

export const ACTIVE_LIFECYCLE_STATUSES = new Set([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PUBLISHED',
  'PAUSED',
]);

export const HISTORICAL_INACTIVE_STATUSES = new Set(['REJECTED', 'EXPIRED']);

export interface BackfillOfferRecord {
  id: string;
  productId: string;
  merchantId: string;
  merchantSlug: string;
  status: string;
  originalUrl: string;
  canonicalKey?: string | null;
  canonicalUrl?: string | null;
  createdAt: Date | string;
}

export type BackfillBatchFetcher = (params: {
  afterId: string | null;
  batchSize: number;
}) => Promise<BackfillOfferRecord[]>;

export interface ConfirmedIdentityAuditEntry {
  offerId: string;
  productId: string;
  merchantId: string;
  merchantSlug: string;
  status: string;
  originalUrl: string;
  createdAt: string;
  computedCanonicalKey: string;
  computedCanonicalUrl: string;
  extractedIdentifier: string | null;
  existingCanonicalKey: string | null;
  existingCanonicalUrl: string | null;
  wouldBackfill: boolean;
}

export type ExceptionAuditCategory =
  | 'CROSS_MERCHANT'
  | 'NON_PRODUCT'
  | 'UNRECOGNIZED'
  | 'MALFORMED_OR_INVALID';

export interface CanonicalAuditExceptionEntry {
  category: ExceptionAuditCategory;
  offerId: string;
  productId: string;
  merchantId: string;
  merchantSlug: string;
  status: string;
  originalUrl: string;
  createdAt: string;
  reason: string;
  existingCanonicalKey: string | null;
  existingCanonicalUrl: string | null;
}

export interface DuplicateGroupEntry {
  offerId: string;
  productId: string;
  status: string;
  originalUrl: string;
  createdAt: string;
  existingCanonicalKey: string | null;
}

export interface DuplicateAuditGroup {
  merchantId: string;
  merchantSlug: string;
  canonicalKey: string;
  canonicalUrl: string;
  offerIds: string[];
  productIds: string[];
  hasMultipleProducts: boolean;
  statuses: string[];
  originalUrls: string[];
  createdAtTimestamps: string[];
  activeCount: number;
  historicalCount: number;
  entries: DuplicateGroupEntry[];
}

export interface FlipkartPidVariantGroup {
  merchantId: string;
  merchantSlug: string;
  itemId: string;
  distinctCanonicalKeys: string[];
  pidValues: string[];
  hasNoPidOffer: boolean;
  entries: Array<{
    offerId: string;
    productId: string;
    status: string;
    pid: string | null;
    canonicalKey: string;
    originalUrl: string;
  }>;
}

export interface UnknownQueryParamGroup {
  merchantId: string;
  merchantSlug: string;
  baseCanonicalKey: string;
  distinctCanonicalKeys: string[];
  unknownQueryKeys: string[];
  entries: Array<{
    offerId: string;
    productId: string;
    status: string;
    canonicalKey: string;
    canonicalUrl: string;
    originalUrl: string;
    queryParams: Array<[string, string]>;
  }>;
}

export interface CanonicalBackfillAuditReport {
  mode: 'DRY_RUN_READ_ONLY';
  generatedAt: string;
  batchSize: number;
  batchesProcessed: number;
  totals: {
    scannedOffers: number;
    confirmedIdentities: number;
    wouldBackfillCount: number;
    alreadyPersistedMatchingCount: number;
    alreadyPersistedMismatchCount: number;
    activeDuplicateGroups: number;
    historicalOverlapGroups: number;
    crossMerchantMismatches: number;
    nonProductUrls: number;
    unrecognizedUrls: number;
    invalidOrMalformedUrls: number;
    uncanonicalizableTotal: number;
    flipkartPidVariantGroups: number;
    unknownQueryParamGroups: number;
  };
  confirmedIdentities: ConfirmedIdentityAuditEntry[];
  activeDuplicateGroups: DuplicateAuditGroup[];
  historicalOverlapGroups: DuplicateAuditGroup[];
  flipkartPidVariants: FlipkartPidVariantGroup[];
  unknownQueryParamDifferences: UnknownQueryParamGroup[];
  crossMerchantMismatches: CanonicalAuditExceptionEntry[];
  nonProductUrls: CanonicalAuditExceptionEntry[];
  unrecognizedUrls: CanonicalAuditExceptionEntry[];
  invalidUrls: CanonicalAuditExceptionEntry[];
}

function toIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function classifyFailureReason(message: string): ExceptionAuditCategory {
  if (
    message.includes('Merchant URL ownership check failed') ||
    message.includes('ownership check failed')
  ) {
    return 'CROSS_MERCHANT';
  }
  if (message.includes('NON_PRODUCT_URL')) {
    return 'NON_PRODUCT';
  }
  return 'MALFORMED_OR_INVALID';
}

function extractBaseKeyWithoutQuerySuffix(canonicalKey: string): string {
  const qIdx = canonicalKey.indexOf(':q:');
  return qIdx >= 0 ? canonicalKey.slice(0, qIdx) : canonicalKey;
}

function extractFlipkartItemAndPid(
  identity: MerchantCanonicalIdentity
): { itemId: string; pid: string | null } | null {
  if (identity.merchantSlug !== 'flipkart' || !identity.extractedIdentifier) {
    return null;
  }
  const pidMarker = ':pid:';
  const idx = identity.extractedIdentifier.indexOf(pidMarker);
  if (idx >= 0) {
    return {
      itemId: identity.extractedIdentifier.slice(0, idx),
      pid: identity.extractedIdentifier.slice(idx + pidMarker.length),
    };
  }
  return {
    itemId: identity.extractedIdentifier,
    pid: null,
  };
}

function extractCanonicalUrlQueryPairs(canonicalUrl: string): Array<[string, string]> {
  try {
    const parsed = new URL(canonicalUrl);
    const entries: Array<[string, string]> = [];
    parsed.searchParams.forEach((val, key) => {
      if (key.toLowerCase() !== 'pid') {
        entries.push([key, val]);
      }
    });
    return entries;
  } catch {
    return [];
  }
}

/**
 * Strictly read-only dry-run audit over Offer records in deterministic keyset batches (`id ASC`).
 * Never mutates, deletes, merges, or reassigns records, and never treats fallback URLs as confirmed identities.
 */
export async function runCanonicalBackfillDryRunAudit(params: {
  fetchBatch: BackfillBatchFetcher;
  batchSize?: number;
}): Promise<CanonicalBackfillAuditReport> {
  const batchSize = Math.max(1, Math.min(params.batchSize ?? 200, 1000));
  let afterId: string | null = null;
  let batchesProcessed = 0;

  const confirmedIdentities: ConfirmedIdentityAuditEntry[] = [];
  const crossMerchantMismatches: CanonicalAuditExceptionEntry[] = [];
  const nonProductUrls: CanonicalAuditExceptionEntry[] = [];
  const unrecognizedUrls: CanonicalAuditExceptionEntry[] = [];
  const invalidUrls: CanonicalAuditExceptionEntry[] = [];

  let scannedOffers = 0;
  let wouldBackfillCount = 0;
  let alreadyPersistedMatchingCount = 0;
  let alreadyPersistedMismatchCount = 0;

  while (true) {
    const batch = await params.fetchBatch({ afterId, batchSize });
    if (batch.length === 0) {
      break;
    }

    batchesProcessed += 1;

    for (const offer of batch) {
      scannedOffers += 1;
      const createdAt = toIsoTimestamp(offer.createdAt);
      const existingCanonicalKey = offer.canonicalKey ?? null;
      const existingCanonicalUrl = offer.canonicalUrl ?? null;

      try {
        const identity = extractMerchantCanonicalIdentity(offer.originalUrl, offer.merchantSlug);

        if (!identity.isConfirmedProductUrl) {
          unrecognizedUrls.push({
            category: 'UNRECOGNIZED',
            offerId: offer.id,
            productId: offer.productId,
            merchantId: offer.merchantId,
            merchantSlug: offer.merchantSlug,
            status: offer.status,
            originalUrl: offer.originalUrl,
            createdAt,
            reason: `Classified as ${identity.urlClassification} (${identity.strategy}); fallback identity excluded from confirmed persistence`,
            existingCanonicalKey,
            existingCanonicalUrl,
          });
          continue;
        }

        const wouldBackfill = existingCanonicalKey == null;
        if (wouldBackfill) {
          wouldBackfillCount += 1;
        } else if (existingCanonicalKey === identity.canonicalKey) {
          alreadyPersistedMatchingCount += 1;
        } else {
          alreadyPersistedMismatchCount += 1;
        }

        confirmedIdentities.push({
          offerId: offer.id,
          productId: offer.productId,
          merchantId: offer.merchantId,
          merchantSlug: offer.merchantSlug,
          status: offer.status,
          originalUrl: offer.originalUrl,
          createdAt,
          computedCanonicalKey: identity.canonicalKey,
          computedCanonicalUrl: identity.canonicalUrl,
          extractedIdentifier: identity.extractedIdentifier,
          existingCanonicalKey,
          existingCanonicalUrl,
          wouldBackfill,
        });
      } catch (err: any) {
        const reason = err?.message || 'Unable to extract canonical merchant identity';
        const category = classifyFailureReason(reason);
        const exceptionEntry: CanonicalAuditExceptionEntry = {
          category,
          offerId: offer.id,
          productId: offer.productId,
          merchantId: offer.merchantId,
          merchantSlug: offer.merchantSlug,
          status: offer.status,
          originalUrl: offer.originalUrl,
          createdAt,
          reason,
          existingCanonicalKey,
          existingCanonicalUrl,
        };

        if (category === 'CROSS_MERCHANT') {
          crossMerchantMismatches.push(exceptionEntry);
        } else if (category === 'NON_PRODUCT') {
          nonProductUrls.push(exceptionEntry);
        } else {
          invalidUrls.push(exceptionEntry);
        }
      }
    }

    if (batch.length < batchSize) {
      break;
    }

    const nextAfterId = batch[batch.length - 1].id;
    if (afterId !== null && nextAfterId <= afterId) {
      throw new Error(
        `Non-monotonic keyset cursor encountered during backfill audit ("${afterId}" -> "${nextAfterId}")`
      );
    }
    afterId = nextAfterId;
  }

  // Group confirmed identities by (merchantId, computedCanonicalKey)
  const grouped = new Map<string, ConfirmedIdentityAuditEntry[]>();
  for (const entry of confirmedIdentities) {
    const groupKey = `${entry.merchantId}::${entry.computedCanonicalKey}`;
    const list = grouped.get(groupKey);
    if (list) {
      list.push(entry);
    } else {
      grouped.set(groupKey, [entry]);
    }
  }

  const activeDuplicateGroups: DuplicateAuditGroup[] = [];
  const historicalOverlapGroups: DuplicateAuditGroup[] = [];

  for (const entries of grouped.values()) {
    if (entries.length < 2) {
      continue;
    }

    const activeCount = entries.filter((e) => !HISTORICAL_INACTIVE_STATUSES.has(e.status)).length;
    const historicalCount = entries.length - activeCount;
    const uniqueProductIds = Array.from(new Set(entries.map((e) => e.productId)));

    const groupRecord: DuplicateAuditGroup = {
      merchantId: entries[0].merchantId,
      merchantSlug: entries[0].merchantSlug,
      canonicalKey: entries[0].computedCanonicalKey,
      canonicalUrl: entries[0].computedCanonicalUrl,
      offerIds: entries.map((e) => e.offerId),
      productIds: uniqueProductIds,
      hasMultipleProducts: uniqueProductIds.length > 1,
      statuses: entries.map((e) => e.status),
      originalUrls: entries.map((e) => e.originalUrl),
      createdAtTimestamps: entries.map((e) => e.createdAt),
      activeCount,
      historicalCount,
      entries: entries.map((e) => ({
        offerId: e.offerId,
        productId: e.productId,
        status: e.status,
        originalUrl: e.originalUrl,
        createdAt: e.createdAt,
        existingCanonicalKey: e.existingCanonicalKey,
      })),
    };

    if (activeCount >= 2) {
      activeDuplicateGroups.push(groupRecord);
    }
    if (historicalCount > 0) {
      historicalOverlapGroups.push(groupRecord);
    }
  }

  // Detect Flipkart PID variants sharing same merchant + itemId
  const flipkartByItem = new Map<
    string,
    Array<{ entry: ConfirmedIdentityAuditEntry; itemId: string; pid: string | null }>
  >();

  // Detect unknown non-tracking query parameter differences sharing same base canonical key
  const byBaseKey = new Map<string, ConfirmedIdentityAuditEntry[]>();

  for (const entry of confirmedIdentities) {
    const baseKey = extractBaseKeyWithoutQuerySuffix(entry.computedCanonicalKey);
    const baseList = byBaseKey.get(baseKey);
    const merchantScopedBaseKey = `${entry.merchantId}::${baseKey}`;
    if (byBaseKey.has(merchantScopedBaseKey)) {
      byBaseKey.get(merchantScopedBaseKey)!.push(entry);
    } else {
      byBaseKey.set(merchantScopedBaseKey, [entry]);
    }
    void baseList;

    if (entry.merchantSlug === 'flipkart' && entry.extractedIdentifier) {
      const parsedFk = extractFlipkartItemAndPid({
        merchantSlug: entry.merchantSlug,
        extractedIdentifier: entry.extractedIdentifier,
      } as MerchantCanonicalIdentity);
      if (parsedFk) {
        const fkGroupKey = `${entry.merchantId}::${parsedFk.itemId}`;
        const existingFk = flipkartByItem.get(fkGroupKey) ?? [];
        existingFk.push({ entry, itemId: parsedFk.itemId, pid: parsedFk.pid });
        flipkartByItem.set(fkGroupKey, existingFk);
      }
    }
  }

  const flipkartPidVariants: FlipkartPidVariantGroup[] = [];
  for (const list of flipkartByItem.values()) {
    const distinctKeys = Array.from(new Set(list.map((i) => i.entry.computedCanonicalKey)));
    const distinctPids = Array.from(
      new Set(list.map((i) => i.pid).filter((p): p is string => p !== null))
    );
    const hasNoPidOffer = list.some((i) => i.pid === null);

    if (distinctPids.length > 1 || (distinctPids.length >= 1 && hasNoPidOffer)) {
      flipkartPidVariants.push({
        merchantId: list[0].entry.merchantId,
        merchantSlug: list[0].entry.merchantSlug,
        itemId: list[0].itemId,
        distinctCanonicalKeys: distinctKeys,
        pidValues: distinctPids,
        hasNoPidOffer,
        entries: list.map(({ entry, pid }) => ({
          offerId: entry.offerId,
          productId: entry.productId,
          status: entry.status,
          pid,
          canonicalKey: entry.computedCanonicalKey,
          originalUrl: entry.originalUrl,
        })),
      });
    }
  }

  const unknownQueryParamDifferences: UnknownQueryParamGroup[] = [];
  for (const [scopedBaseKey, list] of byBaseKey.entries()) {
    if (list.length < 2) {
      continue;
    }
    const distinctKeys = Array.from(new Set(list.map((e) => e.computedCanonicalKey)));
    if (distinctKeys.length < 2) {
      continue;
    }
    const baseCanonicalKey = scopedBaseKey.split('::')[1] || scopedBaseKey;
    const allQueryPairs = list.map((e) => extractCanonicalUrlQueryPairs(e.computedCanonicalUrl));
    const unknownQueryKeys = Array.from(
      new Set(allQueryPairs.flatMap((pairs) => pairs.map(([k]) => k)))
    ).sort();

    unknownQueryParamDifferences.push({
      merchantId: list[0].merchantId,
      merchantSlug: list[0].merchantSlug,
      baseCanonicalKey,
      distinctCanonicalKeys: distinctKeys,
      unknownQueryKeys,
      entries: list.map((e, idx) => ({
        offerId: e.offerId,
        productId: e.productId,
        status: e.status,
        canonicalKey: e.computedCanonicalKey,
        canonicalUrl: e.computedCanonicalUrl,
        originalUrl: e.originalUrl,
        queryParams: allQueryPairs[idx],
      })),
    });
  }

  const uncanonicalizableTotal =
    crossMerchantMismatches.length +
    nonProductUrls.length +
    unrecognizedUrls.length +
    invalidUrls.length;

  return {
    mode: 'DRY_RUN_READ_ONLY',
    generatedAt: new Date().toISOString(),
    batchSize,
    batchesProcessed,
    totals: {
      scannedOffers,
      confirmedIdentities: confirmedIdentities.length,
      wouldBackfillCount,
      alreadyPersistedMatchingCount,
      alreadyPersistedMismatchCount,
      activeDuplicateGroups: activeDuplicateGroups.length,
      historicalOverlapGroups: historicalOverlapGroups.length,
      crossMerchantMismatches: crossMerchantMismatches.length,
      nonProductUrls: nonProductUrls.length,
      unrecognizedUrls: unrecognizedUrls.length,
      invalidOrMalformedUrls: invalidUrls.length,
      uncanonicalizableTotal,
      flipkartPidVariantGroups: flipkartPidVariants.length,
      unknownQueryParamGroups: unknownQueryParamDifferences.length,
    },
    confirmedIdentities,
    activeDuplicateGroups,
    historicalOverlapGroups,
    flipkartPidVariants,
    unknownQueryParamDifferences,
    crossMerchantMismatches,
    nonProductUrls,
    unrecognizedUrls,
    invalidUrls,
  };
}

function escapeCsvField(value: string | number | boolean | null | undefined): string {
  const raw = value == null ? '' : String(value);
  if (raw.includes('"') || raw.includes(',') || raw.includes('\n') || raw.includes('\r')) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function buildCsv(headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): string {
  const lines = [headers.map(escapeCsvField).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvField).join(','));
  }
  return lines.join('\n');
}

export function formatCanonicalAuditJsonReport(report: CanonicalBackfillAuditReport): string {
  return JSON.stringify(report, null, 2);
}

export interface CanonicalAuditCsvReports {
  duplicateGroupsCsv: string;
  exceptionsCsv: string;
  variantsCsv: string;
}

export function formatCanonicalAuditCsvReports(
  report: CanonicalBackfillAuditReport
): CanonicalAuditCsvReports {
  const dupRows: Array<Array<string | number | boolean | null>> = [];

  const appendDupRows = (groupType: 'ACTIVE_DUPLICATE' | 'HISTORICAL_OVERLAP', groups: DuplicateAuditGroup[]) => {
    for (const group of groups) {
      for (const entry of group.entries) {
        dupRows.push([
          groupType,
          group.merchantId,
          group.merchantSlug,
          group.canonicalKey,
          group.canonicalUrl,
          group.hasMultipleProducts,
          group.entries.length,
          entry.offerId,
          entry.productId,
          entry.status,
          entry.originalUrl,
          entry.createdAt,
        ]);
      }
    }
  };

  appendDupRows('ACTIVE_DUPLICATE', report.activeDuplicateGroups);
  appendDupRows('HISTORICAL_OVERLAP', report.historicalOverlapGroups);

  const duplicateGroupsCsv = buildCsv(
    [
      'group_type',
      'merchant_id',
      'merchant_slug',
      'canonical_key',
      'canonical_url',
      'has_multiple_products',
      'group_offer_count',
      'offer_id',
      'product_id',
      'status',
      'original_url',
      'created_at',
    ],
    dupRows
  );

  const exceptionEntries = [
    ...report.crossMerchantMismatches,
    ...report.nonProductUrls,
    ...report.unrecognizedUrls,
    ...report.invalidUrls,
  ];
  const exceptionsCsv = buildCsv(
    [
      'exception_category',
      'merchant_id',
      'merchant_slug',
      'offer_id',
      'product_id',
      'status',
      'original_url',
      'reason',
      'created_at',
    ],
    exceptionEntries.map((e) => [
      e.category,
      e.merchantId,
      e.merchantSlug,
      e.offerId,
      e.productId,
      e.status,
      e.originalUrl,
      e.reason,
      e.createdAt,
    ])
  );

  const variantRows: Array<Array<string | null>> = [];
  for (const fkGroup of report.flipkartPidVariants) {
    for (const entry of fkGroup.entries) {
      variantRows.push([
        'FLIPKART_PID_VARIANT',
        fkGroup.merchantId,
        fkGroup.merchantSlug,
        fkGroup.itemId,
        entry.pid ?? '',
        entry.offerId,
        entry.productId,
        entry.status,
        entry.canonicalKey,
        entry.originalUrl,
      ]);
    }
  }
  for (const qGroup of report.unknownQueryParamDifferences) {
    for (const entry of qGroup.entries) {
      variantRows.push([
        'UNKNOWN_QUERY_PARAM',
        qGroup.merchantId,
        qGroup.merchantSlug,
        qGroup.baseCanonicalKey,
        qGroup.unknownQueryKeys.join(';'),
        entry.offerId,
        entry.productId,
        entry.status,
        entry.canonicalKey,
        entry.originalUrl,
      ]);
    }
  }

  const variantsCsv = buildCsv(
    [
      'variant_type',
      'merchant_id',
      'merchant_slug',
      'base_key_or_item',
      'discriminator',
      'offer_id',
      'product_id',
      'status',
      'canonical_key',
      'original_url',
    ],
    variantRows
  );

  return { duplicateGroupsCsv, exceptionsCsv, variantsCsv };
}

/**
 * Builds a strictly read-only keyset batch fetcher against Prisma (`orderBy: { id: 'asc' }`).
 * By default selects only pre-Phase-2.5.4 columns so audits can safely run even before
 * `20261206193000_add_offer_canonical_identity_fields` is applied.
 */
export function createPrismaReadOnlyOfferBatchFetcher(
  prismaClient: PrismaClient,
  options?: { includeCanonicalColumns?: boolean }
): BackfillBatchFetcher {
  const includeCanonical = Boolean(options?.includeCanonicalColumns);

  return async ({ afterId, batchSize }) => {
    const rows = await prismaClient.offer.findMany({
      where: afterId ? { id: { gt: afterId } } : undefined,
      take: batchSize,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        productId: true,
        merchantId: true,
        status: true,
        originalUrl: true,
        createdAt: true,
        ...(includeCanonical ? { canonicalKey: true, canonicalUrl: true } : {}),
        merchant: {
          select: { slug: true },
        },
      },
    });

    return rows.map((row: any) => ({
      id: row.id,
      productId: row.productId,
      merchantId: row.merchantId,
      merchantSlug: row.merchant?.slug || '',
      status: row.status,
      originalUrl: row.originalUrl,
      canonicalKey: row.canonicalKey ?? null,
      canonicalUrl: row.canonicalUrl ?? null,
      createdAt: row.createdAt,
    }));
  };
}
