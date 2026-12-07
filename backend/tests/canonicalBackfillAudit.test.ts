import { describe, it, expect } from 'vitest';
import {
  formatCanonicalAuditCsvReports,
  formatCanonicalAuditJsonReport,
  runCanonicalBackfillDryRunAudit,
  type BackfillOfferRecord,
} from '../src/utils/canonicalBackfillAudit.js';

describe('Phase 2.5.5 Canonical Backfill Dry-Run Utility & Duplicate Audit Report', () => {
  const mkRecord = (
    idx: number,
    overrides: Partial<BackfillOfferRecord> & { merchantSlug: string; originalUrl: string }
  ): BackfillOfferRecord => ({
    id: overrides.id ?? `off-${String(idx).padStart(4, '0')}`,
    productId: overrides.productId ?? `prod-${idx}`,
    merchantId: overrides.merchantId ?? `merch-${overrides.merchantSlug}`,
    merchantSlug: overrides.merchantSlug,
    status: overrides.status ?? 'PUBLISHED',
    originalUrl: overrides.originalUrl,
    canonicalKey: overrides.canonicalKey ?? null,
    canonicalUrl: overrides.canonicalUrl ?? null,
    createdAt: overrides.createdAt ?? new Date(1790000000000 + idx * 1000),
  });

  it('audits all synthetic merchant formats, variants, exceptions, historical overlaps, and multi-product groups in read-only keyset batches', async () => {
    const dataset: BackfillOfferRecord[] = [
      // 1-3: Amazon /dp, /gp/product, /gp/aw/d with tracking params + DIFFERENT productIds (never auto-merged)
      mkRecord(1, {
        productId: 'prod-sony-a',
        merchantSlug: 'amazon',
        status: 'PUBLISHED',
        originalUrl: 'https://www.amazon.in/Sony-Headphones/dp/B0SYNTH001?utm_source=meta&tag=asli-21',
        canonicalKey: 'amazon:asin:B0SYNTH001',
        canonicalUrl: 'https://www.amazon.in/dp/B0SYNTH001',
      }),
      mkRecord(2, {
        productId: 'prod-sony-b',
        merchantSlug: 'amazon',
        status: 'DRAFT',
        originalUrl: 'https://amazon.in/gp/product/B0SYNTH001?ref_=pd_sl_123&gclid=xyz',
        canonicalKey: null,
      }),
      mkRecord(3, {
        productId: 'prod-sony-a',
        merchantSlug: 'amazon',
        status: 'REJECTED',
        originalUrl: 'https://www.amazon.in/gp/aw/d/B0SYNTH001?fbclid=111',
        canonicalKey: null,
      }),
      // 4: Historical EXPIRED-only overlap with a fresh PUBLISHED offer (NOT active duplicate!)
      mkRecord(4, {
        productId: 'prod-hist-1',
        merchantSlug: 'amazon',
        status: 'EXPIRED',
        originalUrl: 'https://www.amazon.in/dp/B0HISTEXP1?tag=old',
      }),
      mkRecord(5, {
        productId: 'prod-hist-1',
        merchantSlug: 'amazon',
        status: 'PUBLISHED',
        originalUrl: 'https://www.amazon.in/dp/B0HISTEXP1',
      }),
      // 6-9: Flipkart same item with same PID (duplicate), different PID, and PID present vs absent
      mkRecord(6, {
        productId: 'prod-fk-phone-128',
        merchantSlug: 'flipkart',
        status: 'PUBLISHED',
        originalUrl: 'https://www.flipkart.com/iphone-15/p/itmsynth01?pid=MOB128BLK&otracker=search',
      }),
      mkRecord(7, {
        productId: 'prod-fk-phone-128',
        merchantSlug: 'flipkart',
        status: 'PAUSED',
        originalUrl: 'https://www.flipkart.com/renamed-slug/p/itmsynth01?pid=MOB128BLK&ppt=hp',
      }),
      mkRecord(8, {
        productId: 'prod-fk-phone-256',
        merchantSlug: 'flipkart',
        status: 'PUBLISHED',
        originalUrl: 'https://www.flipkart.com/iphone-15/p/itmsynth01?pid=MOB256BLU',
      }),
      mkRecord(9, {
        productId: 'prod-fk-phone-nopid',
        merchantSlug: 'flipkart',
        status: 'APPROVED',
        originalUrl: 'https://www.flipkart.com/iphone-15/p/itmsynth01',
      }),
      // 10-11: Myntra SEO slug variations -> duplicate
      mkRecord(10, {
        productId: 'prod-myntra-1',
        merchantSlug: 'myntra',
        status: 'PUBLISHED',
        originalUrl: 'https://www.myntra.com/shoes/nike/nike-air/12345678/buy?utm_campaign=fall',
      }),
      mkRecord(11, {
        productId: 'prod-myntra-1',
        merchantSlug: 'myntra',
        status: 'PENDING_APPROVAL',
        originalUrl: 'https://myntra.com/sneakers/nike-old-title/12345678',
      }),
      // 12: Ajio product code
      mkRecord(12, {
        productId: 'prod-ajio-1',
        merchantSlug: 'ajio',
        originalUrl: 'https://www.ajio.com/nike-jacket/p/460123456_black?utm_medium=cpc',
      }),
      // 13: Tata CLiQ product code
      mkRecord(13, {
        productId: 'prod-tatacliq-1',
        merchantSlug: 'tatacliq',
        originalUrl: 'https://www.tatacliq.com/sony-speaker/p-mp000000012345',
      }),
      // 14: Croma product ID
      mkRecord(14, {
        productId: 'prod-croma-1',
        merchantSlug: 'croma',
        originalUrl: 'https://www.croma.com/lg-oled-tv/p/301234?ref=browse',
      }),
      // 15-16: Unknown non-tracking query parameter differences
      mkRecord(15, {
        productId: 'prod-q-1',
        merchantSlug: 'amazon',
        originalUrl: 'https://www.amazon.in/dp/B0UNKQPAR1?psc=1',
      }),
      mkRecord(16, {
        productId: 'prod-q-1',
        merchantSlug: 'amazon',
        originalUrl: 'https://www.amazon.in/dp/B0UNKQPAR1?th=1&psc=2',
      }),
      // 17: Non-product URL (search/deals)
      mkRecord(17, {
        productId: 'prod-nonprod',
        merchantSlug: 'amazon',
        status: 'DRAFT',
        originalUrl: 'https://www.amazon.in/s?k=wireless+headphones',
      }),
      // 18: Unrecognized legacy URL (must NOT become confirmed identity)
      mkRecord(18, {
        productId: 'prod-unrec',
        merchantSlug: 'flipkart',
        status: 'PUBLISHED',
        originalUrl: 'https://www.flipkart.com/apple-iphone-15-legacy-landing',
      }),
      // 19: Cross-merchant domain mismatch
      mkRecord(19, {
        productId: 'prod-cross',
        merchantSlug: 'amazon',
        status: 'PUBLISHED',
        originalUrl: 'https://www.flipkart.com/macbook/p/itm999888777',
      }),
      // 20: Malformed URL (unsafe protocol / malformed ASIN)
      mkRecord(20, {
        productId: 'prod-bad',
        merchantSlug: 'amazon',
        status: 'DRAFT',
        originalUrl: 'https://www.amazon.in/dp/B001',
      }),
    ];

    const snapshotBefore = structuredClone(dataset);

    const report = await runCanonicalBackfillDryRunAudit({
      batchSize: 5,
      fetchBatch: async ({ afterId, batchSize }) => {
        const filtered = afterId ? dataset.filter((r) => r.id > afterId) : dataset;
        return filtered.slice(0, batchSize);
      },
    });

    // Zero mutations in dry-run mode
    expect(dataset).toEqual(snapshotBefore);
    expect(report.mode).toBe('DRY_RUN_READ_ONLY');
    expect(report.batchesProcessed).toBe(4); // 20 records at batchSize=5 -> 4 non-empty batches
    expect(report.totals.scannedOffers).toBe(20);
    expect(report.totals.confirmedIdentities).toBe(16);
    expect(report.totals.alreadyPersistedMatchingCount).toBe(1);
    expect(report.totals.wouldBackfillCount).toBe(15);

    // Separate exception buckets
    expect(report.nonProductUrls.map((e) => e.offerId)).toEqual(['off-0017']);
    expect(report.unrecognizedUrls.map((e) => e.offerId)).toEqual(['off-0018']);
    expect(report.crossMerchantMismatches.map((e) => e.offerId)).toEqual(['off-0019']);
    expect(report.invalidUrls.map((e) => e.offerId)).toEqual(['off-0020']);

    // Active duplicate groups: Amazon B0SYNTH001 (2 active + 1 rejected), Flipkart itmsynth01+MOB128BLK (2 active), Myntra 12345678 (2 active)
    expect(report.activeDuplicateGroups).toHaveLength(3);
    const amzDup = report.activeDuplicateGroups.find((g) => g.canonicalKey === 'amazon:asin:B0SYNTH001');
    expect(amzDup).toBeTruthy();
    expect(amzDup!.offerIds).toEqual(['off-0001', 'off-0002', 'off-0003']);
    expect(amzDup!.productIds).toEqual(['prod-sony-a', 'prod-sony-b']);
    expect(amzDup!.hasMultipleProducts).toBe(true); // Distinct Products preserved and flagged, never merged
    expect(amzDup!.activeCount).toBe(2);
    expect(amzDup!.historicalCount).toBe(1);

    // Historical overlap groups: B0SYNTH001 (has REJECTED) + B0HISTEXP1 (EXPIRED + PUBLISHED)
    expect(report.historicalOverlapGroups).toHaveLength(2);
    const histOnly = report.historicalOverlapGroups.find(
      (g) => g.canonicalKey === 'amazon:asin:B0HISTEXP1'
    );
    expect(histOnly).toBeTruthy();
    expect(histOnly!.activeCount).toBe(1);
    expect(histOnly!.historicalCount).toBe(1);

    // Flipkart PID variant detection (MOB128BLK, MOB256BLU, and no-PID)
    expect(report.flipkartPidVariants).toHaveLength(1);
    expect(report.flipkartPidVariants[0].itemId).toBe('itmsynth01');
    expect(report.flipkartPidVariants[0].pidValues).toEqual(['MOB128BLK', 'MOB256BLU']);
    expect(report.flipkartPidVariants[0].hasNoPidOffer).toBe(true);

    // Unknown query parameter difference detection
    expect(report.unknownQueryParamDifferences).toHaveLength(1);
    expect(report.unknownQueryParamDifferences[0].baseCanonicalKey).toBe('amazon:asin:B0UNKQPAR1');
    expect(report.unknownQueryParamDifferences[0].unknownQueryKeys).toEqual(['psc', 'th']);

    // Ajio, Tata CLiQ, Croma confirmed keys
    expect(report.confirmedIdentities.find((c) => c.offerId === 'off-0012')?.computedCanonicalKey).toBe(
      'ajio:item:460123456_black'
    );
    expect(report.confirmedIdentities.find((c) => c.offerId === 'off-0013')?.computedCanonicalKey).toBe(
      'tatacliq:item:mp000000012345'
    );
    expect(report.confirmedIdentities.find((c) => c.offerId === 'off-0014')?.computedCanonicalKey).toBe(
      'croma:item:301234'
    );

    // Structured JSON & CSV outputs
    const jsonStr = formatCanonicalAuditJsonReport(report);
    const parsedJson = JSON.parse(jsonStr);
    expect(parsedJson.mode).toBe('DRY_RUN_READ_ONLY');
    expect(parsedJson.activeDuplicateGroups).toHaveLength(3);

    const csvReports = formatCanonicalAuditCsvReports(report);
    expect(csvReports.duplicateGroupsCsv).toContain('ACTIVE_DUPLICATE,merch-amazon,amazon,amazon:asin:B0SYNTH001');
    expect(csvReports.duplicateGroupsCsv).toContain('HISTORICAL_OVERLAP,merch-amazon,amazon,amazon:asin:B0HISTEXP1');
    expect(csvReports.exceptionsCsv).toContain('NON_PRODUCT,merch-amazon,amazon,off-0017');
    expect(csvReports.exceptionsCsv).toContain('UNRECOGNIZED,merch-flipkart,flipkart,off-0018');
    expect(csvReports.exceptionsCsv).toContain('CROSS_MERCHANT,merch-amazon,amazon,off-0019');
    expect(csvReports.exceptionsCsv).toContain('MALFORMED_OR_INVALID,merch-amazon,amazon,off-0020');
    expect(csvReports.variantsCsv).toContain('FLIPKART_PID_VARIANT,merch-flipkart,flipkart,itmsynth01');
    expect(csvReports.variantsCsv).toContain('UNKNOWN_QUERY_PARAM,merch-amazon,amazon,amazon:asin:B0UNKQPAR1');
  });
});
