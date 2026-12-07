import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SerpApiClient } from '../src/infra/integrations/serpapi/serpapiClient.js';
import { normalizeGoogleShoppingResponse } from '../src/infra/integrations/serpapi/serpapiNormalizer.js';
import {
  SerpApiUrlResolver,
  classifySerpApiUrl,
} from '../src/infra/integrations/serpapi/serpapiUrlResolver.js';
import { logger } from '../src/utils/logger.js';

describe('Phase 3.1.1 SerpAPI Product URL Classification & Resolution (Mocked fetch)', () => {
  const originalFetch = globalThis.fetch;
  const SECRET_KEY = 'serpapi-resolver-secret-key-8888';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function makeNormalizedItem(overrides: Record<string, unknown>) {
    const normalized = normalizeGoogleShoppingResponse({
      search_metadata: { id: 'search_res_1', status: 'Success' },
      shopping_results: [
        {
          position: 1,
          title: 'Sony WH-1000XM5 Wireless Headphones',
          source: 'Amazon.in',
          price: '₹24,990.00',
          extracted_price: 24990,
          link: 'https://www.amazon.in/dp/B09XS7JWHH',
          ...overrides,
        },
      ],
    });
    return normalized.items[0];
  }

  it('1. passes VERIFIED_DIRECT_MERCHANT_URL immediately without follow-up API requests', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const directItem = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.amazon.in/dp/B09XS7JWHH?tag=foo',
      product_id: '111222333',
    });

    const batch = await resolver.resolveProductUrls([directItem]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(batch.results).toHaveLength(1);
    const res = batch.results[0];
    expect(res.classification).toBe('VERIFIED_DIRECT_MERCHANT_URL');
    expect(res.eligibleForImport).toBe(true);
    expect(res.resolvedMerchantSlug).toBe('amazon');
    expect(res.resolvedUrl).toBe('https://www.amazon.in/dp/B09XS7JWHH?tag=foo');
    expect(res.canonicalIdentity?.canonicalKey).toBe('amazon:asin:B09XS7JWHH');
    expect(res.resolutionSource).toBe('direct_search_result');
    expect(res.lookupPerformed).toBe(false);
  });

  it('2. resolves GOOGLE_SHOPPING_URL via documented Google Product & Immersive Product APIs into verified direct merchant URLs', async () => {
    const fetchMock = vi
      .fn()
      // First lookup: engine=google_product
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_1', status: 'Success' },
          sellers_results: {
            online_sellers: [
              {
                name: 'Unknown Seller',
                link: 'https://random-marketplace.example.com/item/1',
              },
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/gp/product/B0RESOLVD1?utm_source=google',
                extracted_price: 24990,
              },
            ],
          },
        }),
      })
      // Second lookup: engine=google_immersive_product
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gip_1', status: 'Success' },
          product_results: {
            title: 'Flipkart Item',
            stores: [
              {
                name: 'Flipkart',
                link: 'https://www.flipkart.com/item/p/itmresolved1?pid=MOBRES1',
                extracted_price: 23990,
              },
            ],
          },
        }),
      });
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const itemViaGoogleProduct = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.google.com/shopping/product/998877',
      product_id: '998877',
    });

    const itemViaImmersive = makeNormalizedItem({
      source: 'Flipkart',
      link: 'https://www.google.co.in/url?q=https://shopping.google.com',
      product_id: '554433',
      immersive_product_page_token: 'tok_immersive_flipkart_1',
    });

    const batch = await resolver.resolveProductUrls([itemViaGoogleProduct, itemViaImmersive]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('engine')).toBe('google_product');
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('product_id')).toBe('998877');
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('engine')).toBe(
      'google_immersive_product'
    );
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get('page_token')).toBe(
      'tok_immersive_flipkart_1'
    );

    expect(batch.results[0].classification).toBe('VERIFIED_DIRECT_MERCHANT_URL');
    expect(batch.results[0].eligibleForImport).toBe(true);
    expect(batch.results[0].resolvedMerchantSlug).toBe('amazon');
    expect(batch.results[0].canonicalIdentity?.canonicalKey).toBe('amazon:asin:B0RESOLVD1');
    expect(batch.results[0].resolutionSource).toBe('google_product_api');

    expect(batch.results[1].classification).toBe('VERIFIED_DIRECT_MERCHANT_URL');
    expect(batch.results[1].eligibleForImport).toBe(true);
    expect(batch.results[1].resolvedMerchantSlug).toBe('flipkart');
    expect(batch.results[1].canonicalIdentity?.canonicalKey).toBe(
      'flipkart:item:itmresolved1:pid:MOBRES1'
    );
    expect(batch.results[1].resolutionSource).toBe('google_immersive_product_api');
    expect(batch.summary.resolvedViaFollowUpLookup).toBe(2);
  });

  it('3. marks Google Shopping URL ineligible when follow-up lookup returns no direct merchant URL', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        search_metadata: { id: 'gp_empty', status: 'Success' },
        sellers_results: {
          online_sellers: [
            { name: 'Google', link: 'https://www.google.com/shopping/offers/123' },
          ],
        },
      }),
    }) as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const item = makeNormalizedItem({
      source: 'Compare Stores',
      link: 'https://www.google.com/shopping/product/1234',
      product_id: '1234',
    });

    const res = await resolver.resolveSingleProduct(item);
    expect(res.eligibleForImport).toBe(false);
    expect(res.classification).toBe('GOOGLE_SHOPPING_URL');
    expect(res.resolvedUrl).toBeNull();
    expect(res.lookupPerformed).toBe(true);
    expect(res.reason).toBeTruthy();
  });

  it('4. classifies direct and lookup-returned unverified domains or mismatched claims as UNSUPPORTED_MERCHANT', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        search_metadata: { id: 'gp_unsupp', status: 'Success' },
        sellers_results: {
          online_sellers: [
            {
              name: 'Reliance Digital',
              link: 'https://www.reliancedigital.in/product/sony-wh-1000xm5',
            },
          ],
        },
      }),
    }) as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const directUnsupported = makeNormalizedItem({
      source: 'Reliance Digital',
      link: 'https://www.reliancedigital.in/sony-xm5/p/12345',
    });
    const lookupUnsupported = makeNormalizedItem({
      source: 'Reliance Digital',
      link: 'https://www.google.com/shopping/product/7777',
      product_id: '7777',
    });

    const batch = await resolver.resolveProductUrls([directUnsupported, lookupUnsupported]);
    expect(batch.results[0].classification).toBe('UNSUPPORTED_MERCHANT');
    expect(batch.results[0].eligibleForImport).toBe(false);
    expect(batch.results[1].classification).toBe('UNSUPPORTED_MERCHANT');
    expect(batch.results[1].eligibleForImport).toBe(false);

    // Cross-merchant mismatch claim is rejected
    const mismatch = classifySerpApiUrl('https://www.flipkart.com/item/p/itm999', 'Amazon India');
    expect(mismatch.classification).toBe('UNSUPPORTED_MERCHANT');
  });

  it('5. classifies malformed, non-HTTP, non-product, and shortened URLs safely without making lookups', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const badProtocol = makeNormalizedItem({ link: 'javascript:alert(1)', product_id: '111' });
    const amazonSearchPage = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.amazon.in/s?k=sony+headphones',
    });
    const shortenedBitly = makeNormalizedItem({ link: 'https://bit.ly/deal-123', product_id: '222' });
    const shortenedGco = makeNormalizedItem({ link: 'https://g.co/kgs/abc', product_id: '333' });

    const batch = await resolver.resolveProductUrls([
      badProtocol,
      amazonSearchPage,
      shortenedBitly,
      shortenedGco,
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(batch.results[0].classification).toBe('INVALID_URL');
    expect(batch.results[1].classification).toBe('INVALID_URL');
    expect(batch.results[2].classification).toBe('SHORTENER_URL');
    expect(batch.results[3].classification).toBe('SHORTENER_URL');
    expect(batch.summary.eligibleItemCount).toBe(0);
  });

  it('6. deduplicates follow-up lookups for duplicate Google product IDs within a batch', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        search_metadata: { id: 'gp_dedup', status: 'Success' },
        sellers_results: {
          online_sellers: [
            { name: 'Amazon.in', link: 'https://www.amazon.in/dp/B0DEDUP001' },
          ],
        },
      }),
    });
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
    const resolver = new SerpApiUrlResolver(client);

    const item1 = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.google.com/shopping/product/444555',
      product_id: '444555',
    });
    const item2 = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.google.co.in/shopping/product/444555?hl=en',
      product_id: '444555',
    });

    const batch = await resolver.resolveProductUrls([item1, item2]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(batch.summary.lookupRequestsIssued).toBe(1);
    expect(batch.summary.lookupRequestsDeduplicated).toBe(1);
    expect(batch.results[0].eligibleForImport).toBe(true);
    expect(batch.results[1].eligibleForImport).toBe(true);
    expect(batch.results[1].lookupDeduplicated).toBe(true);
  });

  it('7. handles timeout and 429 rate-limit errors gracefully per item while redacting API keys from logs and reasons', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger as any);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ error: `Rate limit exceeded for key ${SECRET_KEY}` }),
      })
      .mockRejectedValueOnce(
        Object.assign(new Error(`Timeout contacting https://serpapi.com/search.json?api_key=${SECRET_KEY}`), {
          name: 'TimeoutError',
        })
      );
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY, timeoutMs: 1000 });
    const resolver = new SerpApiUrlResolver(client);

    const rateLimitedItem = makeNormalizedItem({
      source: 'Amazon.in',
      link: 'https://www.google.com/shopping/product/9001',
      product_id: '9001',
    });
    const timedOutItem = makeNormalizedItem({
      source: 'Flipkart',
      link: 'https://www.google.com/shopping/product/9002',
      product_id: '9002',
    });

    const batch = await resolver.resolveProductUrls([rateLimitedItem, timedOutItem]);

    expect(batch.results[0].eligibleForImport).toBe(false);
    expect(batch.results[0].lookupErrorStatus).toBe(429);
    expect(batch.results[0].reason).not.toContain(SECRET_KEY);

    expect(batch.results[1].eligibleForImport).toBe(false);
    expect(batch.results[1].lookupErrorStatus).toBe(504);
    expect(batch.results[1].reason).not.toContain(SECRET_KEY);

    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain(SECRET_KEY);
  });

  describe('Phase 3.1.2 Hardening — Multi-Seller Candidates & Merchant Consistency', () => {
    it('8. preserves multiple verified seller offers independently without selecting first or cheapest as winner', async () => {
      const fetchMock = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_multi', status: 'Success' },
          sellers_results: {
            online_sellers: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B0MULTI001?tag=test',
                price: '₹26,990.00',
                extracted_price: 26990,
                original_price: '₹34,990.00',
                extracted_original_price: 34990,
                buying_options: ['In stock', 'Free delivery'],
              },
              {
                name: 'Flipkart',
                link: 'https://www.flipkart.com/headphones/p/itmmulti01?pid=HDPHN01',
                price: '₹24,499.00',
                extracted_price: 24499,
                tag: 'Lowest price',
              },
            ],
          },
        }),
      });
      globalThis.fetch = fetchMock as any;

      const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
      const resolver = new SerpApiUrlResolver(client);

      const item = makeNormalizedItem({
        source: 'Multiple Stores',
        link: 'https://www.google.com/shopping/product/888999',
        product_id: '888999',
      });

      const batch = await resolver.resolveProductUrls([item]);
      expect(batch.results).toHaveLength(1);
      const res = batch.results[0];

      expect(res.eligibleForImport).toBe(true);
      expect(res.eligibleCandidates).toHaveLength(2);
      expect(res.rejectedCandidates).toHaveLength(0);
      // Multiple verified sellers -> top-level single winner stays null
      expect(res.resolvedUrl).toBeNull();
      expect(res.resolvedMerchantSlug).toBeNull();

      const amz = res.eligibleCandidates[0];
      expect(amz.merchantSlug).toBe('amazon');
      expect(amz.merchantName).toBe('Amazon.in');
      expect(amz.price).toBe(26990);
      expect(amz.originalPrice).toBe(34990);
      expect(amz.currency).toBe('INR');
      expect(amz.googleProductId).toBe('888999');
      expect(amz.canonicalIdentity?.canonicalKey).toBe('amazon:asin:B0MULTI001');
      expect(amz.sourceMetadata.buyingOptions).toEqual(['In stock', 'Free delivery']);

      const fk = res.eligibleCandidates[1];
      expect(fk.merchantSlug).toBe('flipkart');
      expect(fk.merchantName).toBe('Flipkart');
      expect(fk.price).toBe(24499);
      expect(fk.currency).toBe('INR');
      expect(fk.googleProductId).toBe('888999');
      expect(fk.canonicalIdentity?.canonicalKey).toBe('flipkart:item:itmmulti01:pid:HDPHN01');
      expect(fk.sourceMetadata.tag).toBe('Lowest price');

      expect(batch.summary.totalEligibleCandidates).toBe(2);
    });

    it('9. filters unsupported, invalid, shortened, conflicting, and Google wrapper seller offers into rejectedCandidates while preserving verified ones', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_mixed', status: 'Success' },
          sellers_results: {
            online_sellers: [
              { name: 'Reliance Digital', link: 'https://www.reliancedigital.in/p/123' },
              { name: 'Google', link: 'https://www.google.com/shopping/offers/456' },
              { name: 'Bitly Store', link: 'https://bit.ly/deal999' },
              { name: 'Amazon.in', link: 'https://www.amazon.in/s?k=search-not-product' },
              { name: 'Amazon India', link: 'https://www.flipkart.com/mismatch/p/itmmis01' },
              {
                name: 'Croma',
                link: 'https://www.croma.com/sony-wh-1000xm5/p/262583',
                price: '₹25,990',
                extracted_price: 25990,
              },
            ],
          },
        }),
      }) as any;

      const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
      const resolver = new SerpApiUrlResolver(client);

      const item = makeNormalizedItem({
        source: 'Compare Stores',
        link: 'https://www.google.com/shopping/product/555666',
        product_id: '555666',
      });

      const res = await resolver.resolveSingleProduct(item);
      expect(res.eligibleForImport).toBe(true);
      expect(res.eligibleCandidates).toHaveLength(1);
      expect(res.eligibleCandidates[0].merchantSlug).toBe('croma');
      expect(res.eligibleCandidates[0].canonicalIdentity?.canonicalKey).toBe('croma:item:262583');

      expect(res.rejectedCandidates).toHaveLength(5);
      expect(res.rejectedCandidates.map((c) => c.classification)).toEqual([
        'UNSUPPORTED_MERCHANT',
        'GOOGLE_SHOPPING_URL',
        'SHORTENER_URL',
        'INVALID_URL',
        'UNSUPPORTED_MERCHANT', // Amazon India claim on flipkart.com domain
      ]);
      expect(res.rejectedCandidates[4].reason).toContain('contradicts URL domain');
    });

    it('10. accepts missing or third-party storefront display names on valid verified domains conservatively unless identity conflicts', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_generic', status: 'Success' },
          sellers_results: {
            online_sellers: [
              {
                name: 'Appario Retail Pvt Ltd',
                link: 'https://www.amazon.in/dp/B0STORE001',
                price: '₹19,990',
              },
              {
                name: null,
                link: 'https://www.myntra.com/shoes/nike/nike-run/987654/buy',
                price: '₹4,999',
              },
            ],
          },
        }),
      }) as any;

      const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
      const resolver = new SerpApiUrlResolver(client);

      const item = makeNormalizedItem({
        source: null,
        link: 'https://www.google.com/shopping/product/333222',
        product_id: '333222',
      });

      const res = await resolver.resolveSingleProduct(item);
      expect(res.eligibleForImport).toBe(true);
      expect(res.eligibleCandidates).toHaveLength(2);
      expect(res.eligibleCandidates[0].merchantSlug).toBe('amazon');
      expect(res.eligibleCandidates[0].merchantName).toBe('Appario Retail Pvt Ltd');
      expect(res.eligibleCandidates[1].merchantSlug).toBe('myntra');
      expect(res.eligibleCandidates[1].merchantName).toBe('myntra');
    });

    it('11. deduplicates lookup requests for shared Google product IDs while retaining distinct seller candidates across verified merchants', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_shared_id', status: 'Success' },
          sellers_results: {
            online_sellers: [
              {
                name: 'Amazon.in',
                link: 'https://www.amazon.in/dp/B0SHRD0001',
                extracted_price: 15000,
                price: '₹15,000',
              },
              {
                name: 'Flipkart',
                link: 'https://www.flipkart.com/item/p/itmshrd001?pid=SHRD1',
                extracted_price: 14500,
                price: '₹14,500',
              },
            ],
          },
        }),
      });
      globalThis.fetch = fetchMock as any;

      const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
      const resolver = new SerpApiUrlResolver(client);

      const cardA = makeNormalizedItem({
        source: 'Amazon.in',
        link: 'https://www.google.com/shopping/product/777888',
        product_id: '777888',
      });
      const cardB = makeNormalizedItem({
        source: 'Flipkart',
        link: 'https://www.google.co.in/shopping/product/777888?hl=en',
        product_id: '777888',
      });

      const batch = await resolver.resolveProductUrls([cardA, cardB]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(batch.summary.lookupRequestsIssued).toBe(1);
      expect(batch.summary.lookupRequestsDeduplicated).toBe(1);

      expect(batch.results[0].eligibleCandidates).toHaveLength(2);
      expect(batch.results[1].eligibleCandidates).toHaveLength(2);
      expect(batch.results[0].eligibleCandidates.map((c) => c.merchantSlug)).toEqual([
        'amazon',
        'flipkart',
      ]);
    });

    it('12. handles empty seller lists cleanly with eligibleCandidates: []', async () => {
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          search_metadata: { id: 'gp_none', status: 'Success' },
          sellers_results: { online_sellers: [] },
        }),
      }) as any;

      const client = new SerpApiClient({ enabled: true, apiKey: SECRET_KEY });
      const resolver = new SerpApiUrlResolver(client);

      const item = makeNormalizedItem({
        link: 'https://www.google.com/shopping/product/101010',
        product_id: '101010',
      });

      const res = await resolver.resolveSingleProduct(item);
      expect(res.eligibleForImport).toBe(false);
      expect(res.eligibleCandidates).toEqual([]);
      expect(res.rejectedCandidates).toEqual([]);
      expect(res.reason).toContain('no merchant store offers');
    });
  });
});
