import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SerpApiClient } from '../src/infra/integrations/serpapi/serpapiClient.js';
import { normalizeGoogleShoppingResponse } from '../src/infra/integrations/serpapi/serpapiNormalizer.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/utils/logger.js';

describe('Phase 3.1 SerpAPI Foundation — Isolated Client & Normalizer (Mocked fetch)', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = { ...process.env };
  const SECRET_TEST_KEY = 'serpapi-super-secret-test-key-9999';

  beforeEach(() => {
    process.env = { ...savedEnv };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it('defaults SERPAPI_ENABLED to false and rejects searches when disabled without calling fetch', async () => {
    expect(env.SERPAPI_ENABLED).toBe(false);
    delete process.env.SERPAPI_ENABLED;

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    const client = new SerpApiClient({ apiKey: SECRET_TEST_KEY });
    expect(client.isEnabled()).toBe(false);

    await expect(client.searchGoogleShopping({ q: 'sony headphones' })).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects requests when API key is not configured without making network calls', async () => {
    delete process.env.SERPAPI_API_KEY;
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    const client = new SerpApiClient({ enabled: true, apiKey: '' });
    expect(client.isConfigured()).toBe(false);

    await expect(client.searchGoogleShopping({ q: 'iphone 15' })).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('SERPAPI_API_KEY'),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('executes successful Google Shopping search with pagination and normalizes results cleanly', async () => {
    const rawPayload = {
      search_metadata: {
        id: 'search_abc123',
        status: 'Success',
      },
      search_parameters: {
        engine: 'google_shopping',
        q: 'Sony WH-1000XM5',
        gl: 'in',
        hl: 'en',
      },
      serpapi_pagination: {
        next_page_token: 'next-tok-xyz',
      },
      shopping_results: [
        {
          position: 1,
          title: 'Sony WH-1000XM5 Wireless Headphones',
          snippet: 'Noise cancelling over-ear headphones',
          price: '₹24,990.00',
          extracted_price: 24990,
          old_price: '₹34,990.00',
          extracted_old_price: 34990,
          source: 'Amazon.in',
          link: 'https://www.amazon.in/dp/B09XS7JWHH',
          product_link: 'https://www.google.co.in/shopping/product/12345',
          product_id: '1234567890123456',
          serpapi_product_api: `https://serpapi.com/search.json?engine=google_product&product_id=1234567890123456&api_key=${SECRET_TEST_KEY}`,
          immersive_product_page_token: 'imm-tok-1',
          thumbnail: 'https://m.media-amazon.com/images/I/61vJtKbAssL._SL1500_.jpg',
          rating: 4.6,
          reviews: 12450,
          delivery: 'Free delivery',
          extensions: ['Noise Cancelling', 'Free delivery'],
          badge: 'Top Deal',
        },
      ],
    };

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => rawPayload,
    });
    globalThis.fetch = fetchMock as any;

    const client = new SerpApiClient({
      enabled: true,
      apiKey: SECRET_TEST_KEY,
      timeoutMs: 8000,
    });

    const raw = await client.searchGoogleShopping({
      q: 'Sony WH-1000XM5',
      gl: 'in',
      hl: 'en',
      start: 20,
      num: 40,
      pageToken: 'page-tok-1',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    const parsedCalledUrl = new URL(calledUrl);
    expect(parsedCalledUrl.origin + parsedCalledUrl.pathname).toBe('https://serpapi.com/search.json');
    expect(parsedCalledUrl.searchParams.get('engine')).toBe('google_shopping');
    expect(parsedCalledUrl.searchParams.get('q')).toBe('Sony WH-1000XM5');
    expect(parsedCalledUrl.searchParams.get('start')).toBe('20');
    expect(parsedCalledUrl.searchParams.get('num')).toBe('40');
    expect(parsedCalledUrl.searchParams.get('page_token')).toBe('page-tok-1');
    expect(parsedCalledUrl.searchParams.get('api_key')).toBe(SECRET_TEST_KEY);
    expect(calledInit.signal).toBeTruthy();

    const normalized = normalizeGoogleShoppingResponse(raw);
    expect(normalized.searchMetadata).toEqual({
      searchId: 'search_abc123',
      status: 'Success',
      engine: 'google_shopping',
      query: 'Sony WH-1000XM5',
      country: 'in',
      language: 'en',
      nextPageToken: 'next-tok-xyz',
      totalResultsReturned: 1,
    });
    expect(normalized.skippedMalformedCount).toBe(0);
    expect(normalized.items).toHaveLength(1);

    const item = normalized.items[0];
    expect(item.title).toBe('Sony WH-1000XM5 Wireless Headphones');
    expect(item.description).toBe('Noise cancelling over-ear headphones');
    expect(item.price).toBe(24990);
    expect(item.originalPrice).toBe(34990);
    expect(item.currency).toBe('INR');
    expect(item.merchantName).toBe('Amazon.in');
    expect(item.productUrl).toBe('https://www.amazon.in/dp/B09XS7JWHH');
    expect(item.hasValidProductUrl).toBe(true);
    expect(item.imageUrl).toBe('https://m.media-amazon.com/images/I/61vJtKbAssL._SL1500_.jpg');
    expect(item.hasValidImageUrl).toBe(true);
    expect(item.rating).toBe(4.6);
    expect(item.reviewsCount).toBe(12450);
    expect(item.externalProductId).toBe('1234567890123456');
    expect(item.isCandidateValidProduct).toBe(true);
    // Secret API key stripped from stored sourceMetadata URL
    expect(item.sourceMetadata.serpapiProductApiUrl).not.toContain(SECRET_TEST_KEY);
    expect(item.sourceMetadata.serpapiProductApiUrl).toBe(
      'https://serpapi.com/search.json?engine=google_product&product_id=1234567890123456'
    );
  });

  it('handles empty result lists cleanly without errors', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        search_metadata: { id: 'search_empty', status: 'Success' },
        search_parameters: { engine: 'google_shopping', q: 'nonexistent-xyz' },
        shopping_results: [],
      }),
    }) as any;

    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_TEST_KEY });
    const raw = await client.searchGoogleShopping({ q: 'nonexistent-xyz' });
    const normalized = normalizeGoogleShoppingResponse(raw);

    expect(normalized.items).toEqual([]);
    expect(normalized.skippedMalformedCount).toBe(0);
    expect(normalized.searchMetadata.totalResultsReturned).toBe(0);
  });

  it('preserves missing optional fields as null without inventing defaults', () => {
    const normalized = normalizeGoogleShoppingResponse({
      search_metadata: { id: 'search_sparse', status: 'Success' },
      shopping_results: [
        {
          title: 'Minimal Product',
          source: 'Flipkart',
          price: '1200',
          link: 'https://www.flipkart.com/minimal-product/p/itm123456',
        },
      ],
    });

    const item = normalized.items[0];
    expect(item.title).toBe('Minimal Product');
    expect(item.description).toBeNull();
    expect(item.price).toBe(1200);
    expect(item.originalPrice).toBeNull();
    expect(item.currency).toBeNull(); // Currency not invented when absent
    expect(item.imageUrl).toBeNull();
    expect(item.hasValidImageUrl).toBe(false);
    expect(item.rating).toBeNull();
    expect(item.reviewsCount).toBeNull();
    expect(item.externalProductId).toBeNull();
    expect(item.isCandidateValidProduct).toBe(true);
  });

  it('marks Google Shopping links, shorteners, unsafe protocols, and missing URLs as invalid without rejecting valid array', () => {
    const normalized = normalizeGoogleShoppingResponse({
      search_metadata: { id: 'search_urls', status: 'Success' },
      shopping_results: [
        {
          title: 'Google Wrapper Item',
          source: 'Google Shopping',
          extracted_price: 5000,
          link: 'https://www.google.com/shopping/product/999',
        },
        {
          title: 'Shortener Item',
          source: 'Some Store',
          extracted_price: 5000,
          link: 'https://bit.ly/3xyz',
        },
        {
          title: 'XSS Link Item',
          source: 'Bad Store',
          extracted_price: 5000,
          link: 'javascript:alert(1)',
        },
        'malformed-non-object-entry' as any,
      ],
    });

    expect(normalized.skippedMalformedCount).toBe(1);
    expect(normalized.items).toHaveLength(3);
    for (const item of normalized.items) {
      expect(item.productUrl).toBeNull();
      expect(item.hasValidProductUrl).toBe(false);
      expect(item.urlValidationReason).toBeTruthy();
      expect(item.isCandidateValidProduct).toBe(false);
      expect(item.validationIssues).toContain('invalid_product_url');
    }
  });

  it('rejects malformed HTTP responses, non-JSON bodies, and SerpAPI payload errors', async () => {
    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_TEST_KEY });

    // 1. Unreadable JSON
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'phone' })).rejects.toMatchObject({ statusCode: 502 });

    // 2. Non-object array payload
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ['not', 'an', 'object'],
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'phone' })).rejects.toMatchObject({ statusCode: 502 });

    // 3. Top-level error field from SerpAPI
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        search_metadata: { id: 'err_1', status: 'Error' },
        error: `Google hasn't returned any results using key ${SECRET_TEST_KEY}`,
      }),
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'phone' })).rejects.toMatchObject({
      statusCode: 502,
      message: expect.not.stringContaining(SECRET_TEST_KEY),
    });

    // 4. Normalizer rejects malformed shopping_results type
    expect(() =>
      normalizeGoogleShoppingResponse({
        search_metadata: { status: 'Success' },
        shopping_results: 'not-an-array' as any,
      })
    ).toThrow(/shopping_results must be an array/);
  });

  it('maps HTTP 401, 403, 429, 5xx, and network timeouts cleanly without leaking API key in logs or errors', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => logger as any);
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => logger as any);
    const client = new SerpApiClient({ enabled: true, apiKey: SECRET_TEST_KEY, timeoutMs: 1200 });

    // 401 Unauthorized
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: `Invalid API key: ${SECRET_TEST_KEY}` }),
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 401,
      message: expect.not.stringContaining(SECRET_TEST_KEY),
    });

    // 403 Forbidden
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Forbidden' }),
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 403,
    });

    // 429 Rate limit
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({ error: 'Your searches have exceeded the monthly limit' }),
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 429,
    });

    // 503 Server error
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Upstream unavailable' }),
    }) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 502,
    });

    // Timeout
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 504,
    });

    // Network error containing secret key inside error string
    globalThis.fetch = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(`request to https://serpapi.com/search.json?api_key=${SECRET_TEST_KEY}&q=watch failed`)
      ) as any;
    await expect(client.searchGoogleShopping({ q: 'watch' })).rejects.toMatchObject({
      statusCode: 502,
      message: expect.not.stringContaining(SECRET_TEST_KEY),
    });

    // Assert API key NEVER appears in any logger call payload
    const allLoggedText = JSON.stringify([
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
    ]);
    expect(allLoggedText).not.toContain(SECRET_TEST_KEY);
  });

  it('clamps getResolvedTimeoutMs() cleanly to [500, 60000] ms across constructor, env, and invalid inputs', () => {
    delete process.env.SERPAPI_TIMEOUT_MS;
    const defaultClient = new SerpApiClient({ enabled: true, apiKey: SECRET_TEST_KEY });
    expect(defaultClient.getResolvedTimeoutMs()).toBe(10000);

    // Constructor clamping
    expect(new SerpApiClient({ timeoutMs: 100 }).getResolvedTimeoutMs()).toBe(500);
    expect(new SerpApiClient({ timeoutMs: 0 }).getResolvedTimeoutMs()).toBe(500);
    expect(new SerpApiClient({ timeoutMs: -250 }).getResolvedTimeoutMs()).toBe(500);
    expect(new SerpApiClient({ timeoutMs: 12500 }).getResolvedTimeoutMs()).toBe(12500);
    expect(new SerpApiClient({ timeoutMs: 120000 }).getResolvedTimeoutMs()).toBe(60000);

    // Environment override clamping
    process.env.SERPAPI_TIMEOUT_MS = '120';
    expect(new SerpApiClient().getResolvedTimeoutMs()).toBe(500);

    process.env.SERPAPI_TIMEOUT_MS = '25000';
    expect(new SerpApiClient().getResolvedTimeoutMs()).toBe(25000);

    process.env.SERPAPI_TIMEOUT_MS = '999999';
    expect(new SerpApiClient().getResolvedTimeoutMs()).toBe(60000);

    process.env.SERPAPI_TIMEOUT_MS = 'not-a-number';
    expect(new SerpApiClient().getResolvedTimeoutMs()).toBe(10000);
  });
});
