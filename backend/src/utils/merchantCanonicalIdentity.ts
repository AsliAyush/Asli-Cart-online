import crypto from 'crypto';
import { AppError } from './appError.js';
import {
  TRACKING_QUERY_PARAMS,
  VERIFIED_MERCHANT_DOMAINS,
  validateDiscoveryMerchantUrl,
  validateMerchantUrlOwnership,
} from './discoveryValidation.js';

export type MerchantUrlClassification =
  | 'PRODUCT_URL'
  | 'UNRECOGNIZED_MERCHANT_URL'
  | 'NON_PRODUCT_URL';

export interface MerchantCanonicalIdentity {
  merchantSlug: string;
  urlClassification: MerchantUrlClassification;
  isConfirmedProductUrl: boolean;
  canonicalKey: string;
  canonicalUrl: string;
  extractedIdentifier: string | null;
  strategy: 'merchant_identifier' | 'fallback_url';
}

const UNRESERVED_CHAR_REGEX = /^[A-Za-z0-9\-._~]$/;
const AMAZON_ASIN_REGEX = /^[A-Za-z0-9]{10}$/;
const FLIPKART_ITEM_REGEX = /^[A-Za-z0-9_-]{3,64}$/;
const FLIPKART_PID_REGEX = /^[A-Za-z0-9_-]{2,64}$/;
const MYNTRA_STYLE_ID_REGEX = /^\d{1,20}$/;
const ALPHANUM_CODE_REGEX = /^[A-Za-z0-9_-]{1,64}$/;
const TATACLIQ_CODE_REGEX = /^p-(mp[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)$/i;

const GENERIC_NON_PRODUCT_FIRST_SEGMENTS = new Set([
  's',
  'search',
  'catalogsearch',
  'category',
  'categories',
  'collection',
  'collections',
  'browse',
  'brand',
  'brands',
  'shop',
  'catalog',
  'department',
  'departments',
  'store',
  'stores',
  'deals',
  'deal',
  'sale',
  'sales',
  'offers',
  'offer',
  'promo',
  'promotions',
  'festival',
  'event',
  'events',
  'campaign',
  'campaigns',
  'cart',
  'wishlist',
  'checkout',
  'login',
  'register',
  'account',
  'my-account',
  'profile',
  'help',
  'support',
  'contact',
  'privacy-policy',
  'terms',
  'about',
  'c',
  'cp',
  'b',
]);

const GENERIC_SEARCH_QUERY_KEYS = new Set(['k', 'q', 'keyword', 'keywords', 'search', 'sid']);

function isTrackingQueryParam(key: string): boolean {
  const lowerKey = key.toLowerCase();
  return (
    TRACKING_QUERY_PARAMS.has(lowerKey) ||
    lowerKey.startsWith('utm_') ||
    lowerKey.startsWith('pf_rd_') ||
    lowerKey.startsWith('pd_rd_')
  );
}

/**
 * Validates that raw URL components contain no malformed percent-encoding sequences.
 */
function assertValidPercentEncoding(rawUrl: string): void {
  const withoutFragment = rawUrl.split('#')[0] || '';
  const queryIndex = withoutFragment.indexOf('?');
  const rawQuery = queryIndex >= 0 ? withoutFragment.slice(queryIndex + 1) : '';
  const rawBeforeQuery = queryIndex >= 0 ? withoutFragment.slice(0, queryIndex) : withoutFragment;

  try {
    const parsed = new URL(rawUrl);
    decodeURIComponent(parsed.pathname);
    if (rawQuery) {
      decodeURIComponent(rawQuery.replace(/\+/g, ' '));
    }
  } catch {
    throw AppError.badRequest('Merchant product URL contains malformed percent-encoding');
  }

  if (/%[^0-9A-Fa-f]|%[0-9A-Fa-f]$/.test(rawBeforeQuery)) {
    throw AppError.badRequest('Merchant product URL contains malformed percent-encoding');
  }
}

/**
 * Safely normalizes percent-encoding inside a single path segment:
 * - Decodes percent-encoded RFC 3986 unreserved characters ([A-Za-z0-9\-._~])
 * - Normalizes remaining percent-encoding hex digits to uppercase
 * - Never decodes reserved delimiters such as '/' or '%'
 */
function normalizePathSegment(segment: string): string {
  return segment.replace(/%([0-9A-Fa-f]{2})/g, (_match, hex: string) => {
    const code = parseInt(hex, 16);
    const char = String.fromCharCode(code);
    if (UNRESERVED_CHAR_REGEX.test(char)) {
      return char;
    }
    return `%${hex.toUpperCase()}`;
  });
}

function getNormalizedQueryEntries(
  searchParams: URLSearchParams,
  excludedKeys: Set<string> = new Set()
): Array<[string, string]> {
  const kept: Array<[string, string]> = [];

  searchParams.forEach((value, key) => {
    if (excludedKeys.has(key.toLowerCase()) || isTrackingQueryParam(key)) {
      return;
    }
    kept.push([key, value]);
  });

  kept.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
  );

  return kept;
}

function formatQueryEntries(entries: Array<[string, string]>): string {
  if (entries.length === 0) return '';
  return `?${entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`;
}

function buildCanonicalKeyWithQuerySuffix(
  baseKey: string,
  extraEntries: Array<[string, string]>
): string {
  if (extraEntries.length === 0) {
    return baseKey;
  }
  const extraQuery = formatQueryEntries(extraEntries);
  const digest = crypto.createHash('sha256').update(extraQuery).digest('hex').slice(0, 16);
  return `${baseKey}:q:${digest}`;
}

function extractAmazonIdentity(
  segments: string[],
  searchParams: URLSearchParams
): { canonicalKey: string; canonicalUrl: string; extractedIdentifier: string } | null {
  let asinCandidate: string | null = null;
  let asinSegmentIndex = -1;

  // Match /dp/<ASIN>, /<slug>/dp/<ASIN>, /gp/product/<ASIN>, /gp/aw/d/<ASIN>
  const dpIdx = segments.findIndex((seg) => seg.toLowerCase() === 'dp');
  if (dpIdx !== -1) {
    if (dpIdx > 2 || dpIdx + 1 >= segments.length) {
      throw AppError.badRequest('Malformed Amazon product URL: missing ASIN after /dp/');
    }
    asinSegmentIndex = dpIdx + 1;
    asinCandidate = segments[asinSegmentIndex];
  } else if (
    segments.length >= 2 &&
    segments[0].toLowerCase() === 'gp' &&
    segments[1].toLowerCase() === 'product'
  ) {
    if (segments.length < 3) {
      throw AppError.badRequest('Malformed Amazon product URL: missing ASIN in /gp/product/');
    }
    asinSegmentIndex = 2;
    asinCandidate = segments[asinSegmentIndex];
  } else if (
    segments.length >= 3 &&
    segments[0].toLowerCase() === 'gp' &&
    segments[1].toLowerCase() === 'aw' &&
    segments[2].toLowerCase() === 'd'
  ) {
    if (segments.length < 4) {
      throw AppError.badRequest('Malformed Amazon product URL: missing ASIN in /gp/aw/d/');
    }
    asinSegmentIndex = 3;
    asinCandidate = segments[asinSegmentIndex];
  }

  if (asinCandidate === null) {
    return null;
  }

  const afterAsin = segments.slice(asinSegmentIndex + 1);
  const hasUnexpectedTrailing = afterAsin.some(
    (seg) => seg !== '' && !seg.toLowerCase().startsWith('ref=')
  );
  if (hasUnexpectedTrailing) {
    throw AppError.badRequest('Unsupported Amazon product path structure');
  }

  if (!AMAZON_ASIN_REGEX.test(asinCandidate)) {
    throw AppError.badRequest(`Malformed Amazon ASIN identifier "${asinCandidate}"`);
  }

  const asin = asinCandidate.toUpperCase();
  const keptEntries = getNormalizedQueryEntries(searchParams);
  const query = formatQueryEntries(keptEntries);

  return {
    canonicalKey: buildCanonicalKeyWithQuerySuffix(`amazon:asin:${asin}`, keptEntries),
    canonicalUrl: `https://www.amazon.in/dp/${asin}${query}`,
    extractedIdentifier: asin,
  };
}

function extractFlipkartIdentity(
  segments: string[],
  searchParams: URLSearchParams
): { canonicalKey: string; canonicalUrl: string; extractedIdentifier: string } | null {
  const pIdx = segments.findIndex((seg) => seg.toLowerCase() === 'p');
  if (pIdx === -1) {
    return null;
  }

  if (pIdx > 2 || pIdx + 1 >= segments.length) {
    throw AppError.badRequest('Malformed Flipkart product URL: missing item identifier after /p/');
  }

  const itemId = segments[pIdx + 1];
  if (!FLIPKART_ITEM_REGEX.test(itemId)) {
    throw AppError.badRequest(`Malformed Flipkart item identifier "${itemId}"`);
  }

  const pidValues: string[] = [];
  searchParams.forEach((value, key) => {
    if (key.toLowerCase() === 'pid') {
      pidValues.push(value);
    }
  });
  let pid: string | null = null;
  if (pidValues.length > 0) {
    const trimmedUnique = Array.from(new Set(pidValues.map((v) => v.trim())));
    if (trimmedUnique.length > 1) {
      throw AppError.badRequest('Conflicting Flipkart variant pid query parameters');
    }
    const candidatePid = trimmedUnique[0];
    if (!candidatePid || !FLIPKART_PID_REGEX.test(candidatePid)) {
      throw AppError.badRequest(`Malformed Flipkart variant pid "${pidValues[0]}"`);
    }
    // Preserve exact pid casing conservatively so potential variants are never merged blindly
    pid = candidatePid;
  }

  const extraEntries = getNormalizedQueryEntries(searchParams, new Set(['pid']));
  const canonicalEntries: Array<[string, string]> = pid
    ? ([['pid', pid] as [string, string], ...extraEntries]).sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
    )
    : extraEntries;
  const query = formatQueryEntries(canonicalEntries);
  const identifier = pid ? `${itemId}:pid:${pid}` : itemId;
  const baseKey = pid ? `flipkart:item:${itemId}:pid:${pid}` : `flipkart:item:${itemId}`;

  return {
    canonicalKey: buildCanonicalKeyWithQuerySuffix(baseKey, extraEntries),
    canonicalUrl: `https://www.flipkart.com/p/${itemId}${query}`,
    extractedIdentifier: identifier,
  };
}

function extractMyntraIdentity(
  segments: string[],
  searchParams: URLSearchParams
): { canonicalKey: string; canonicalUrl: string; extractedIdentifier: string } | null {
  if (segments.length === 0) {
    return null;
  }

  if (GENERIC_NON_PRODUCT_FIRST_SEGMENTS.has(segments[0].toLowerCase())) {
    return null;
  }

  const endsWithBuy = segments[segments.length - 1].toLowerCase() === 'buy';
  const candidateSegments = endsWithBuy ? segments.slice(0, -1) : segments;

  if (endsWithBuy && candidateSegments.length === 0) {
    throw AppError.badRequest('Malformed Myntra product URL: missing style ID before /buy');
  }

  const lastSeg = candidateSegments[candidateSegments.length - 1];
  if (!MYNTRA_STYLE_ID_REGEX.test(lastSeg)) {
    if (endsWithBuy) {
      throw AppError.badRequest(`Malformed Myntra numeric style ID "${lastSeg}"`);
    }
    return null;
  }

  const styleId = lastSeg;
  const keptEntries = getNormalizedQueryEntries(searchParams);
  const query = formatQueryEntries(keptEntries);

  return {
    canonicalKey: buildCanonicalKeyWithQuerySuffix(`myntra:style:${styleId}`, keptEntries),
    canonicalUrl: `https://www.myntra.com/${styleId}${query}`,
    extractedIdentifier: styleId,
  };
}

function extractPathCodeAfterP(
  merchantSlug: 'ajio' | 'croma',
  primaryDomain: string,
  segments: string[],
  searchParams: URLSearchParams
): { canonicalKey: string; canonicalUrl: string; extractedIdentifier: string } | null {
  const pIdx = segments.findIndex((seg) => seg.toLowerCase() === 'p');
  if (pIdx === -1) {
    return null;
  }

  if (pIdx > 2 || pIdx + 1 >= segments.length) {
    throw AppError.badRequest(
      `Malformed ${merchantSlug} product URL: missing product identifier after /p/`
    );
  }

  const productCode = segments[pIdx + 1];
  if (!ALPHANUM_CODE_REGEX.test(productCode)) {
    throw AppError.badRequest(`Malformed ${merchantSlug} product identifier "${productCode}"`);
  }

  const keptEntries = getNormalizedQueryEntries(searchParams);
  const query = formatQueryEntries(keptEntries);

  return {
    canonicalKey: buildCanonicalKeyWithQuerySuffix(
      `${merchantSlug}:item:${productCode}`,
      keptEntries
    ),
    canonicalUrl: `https://www.${primaryDomain}/p/${productCode}${query}`,
    extractedIdentifier: productCode,
  };
}

function extractTataCliqIdentity(
  segments: string[],
  searchParams: URLSearchParams
): { canonicalKey: string; canonicalUrl: string; extractedIdentifier: string } | null {
  const pSeg = segments.find((seg) => /^p-/i.test(seg));
  if (!pSeg) {
    return null;
  }

  const match = TATACLIQ_CODE_REGEX.exec(pSeg);
  if (!match || !match[1]) {
    throw AppError.badRequest(`Malformed Tata CLiQ product identifier "${pSeg}"`);
  }

  const productCode = match[1];
  const keptEntries = getNormalizedQueryEntries(searchParams);
  const query = formatQueryEntries(keptEntries);

  return {
    canonicalKey: buildCanonicalKeyWithQuerySuffix(`tatacliq:item:${productCode}`, keptEntries),
    canonicalUrl: `https://www.tatacliq.com/p-${productCode}${query}`,
    extractedIdentifier: productCode,
  };
}

/**
 * Classifies merchant URLs that did not match a supported product identifier pattern.
 * Rejects homepages, search pages, category/listing pages, and promotional pages so they
 * never silently receive a usable merchant-offer identity.
 */
function classifyUnmatchedMerchantUrl(
  merchantSlug: string,
  segments: string[],
  searchParams: URLSearchParams
): 'NON_PRODUCT_URL' | 'UNRECOGNIZED_MERCHANT_URL' {
  if (segments.length === 0) {
    return 'NON_PRODUCT_URL';
  }

  const lowerSegments = segments.map((s) => s.toLowerCase());
  const firstSeg = lowerSegments[0];
  const lastSeg = lowerSegments[lowerSegments.length - 1];

  if (GENERIC_NON_PRODUCT_FIRST_SEGMENTS.has(firstSeg)) {
    return 'NON_PRODUCT_URL';
  }

  for (const [key] of searchParams.entries()) {
    if (GENERIC_SEARCH_QUERY_KEYS.has(key.toLowerCase())) {
      return 'NON_PRODUCT_URL';
    }
  }

  if (merchantSlug === 'amazon') {
    if (
      firstSeg === 'goldbox' ||
      firstSeg === 'primeday' ||
      (firstSeg === 'gp' &&
        ['bestsellers', 'new-releases', 'movers-and-shakers', 'most-wished-for', 'goldbox'].includes(
          lowerSegments[1] || ''
        ))
    ) {
      return 'NON_PRODUCT_URL';
    }
  }

  if (merchantSlug === 'flipkart') {
    if (lastSeg === 'pr' || firstSeg === 'offers-store' || firstSeg === 'dl') {
      return 'NON_PRODUCT_URL';
    }
  }

  return 'UNRECOGNIZED_MERCHANT_URL';
}

/**
 * Extracts a deterministic merchant-specific canonical identity (`canonicalKey` & `canonicalUrl`)
 * for supported verified merchants, enforcing protocol, domain ownership, percent-encoding hygiene,
 * tracking parameter removal, variant preservation, and non-product URL rejection.
 */
export function extractMerchantCanonicalIdentity(
  rawUrl: string,
  merchantSlug: string
): MerchantCanonicalIdentity {
  if (!merchantSlug || typeof merchantSlug !== 'string' || !merchantSlug.trim()) {
    throw AppError.badRequest('Merchant slug is required for canonical identity extraction');
  }

  const normalizedSlug = merchantSlug.trim().toLowerCase();
  const allowedDomains = VERIFIED_MERCHANT_DOMAINS[normalizedSlug];
  if (!allowedDomains || allowedDomains.length === 0) {
    throw AppError.badRequest(`Merchant "${merchantSlug}" is not in the verified merchant list`);
  }

  const urlValidation = validateDiscoveryMerchantUrl(rawUrl);
  if (!urlValidation.valid) {
    throw AppError.badRequest(`Invalid merchant product URL: ${urlValidation.reason}`);
  }

  const ownership = validateMerchantUrlOwnership(urlValidation.url, normalizedSlug);
  if (!ownership.valid) {
    throw AppError.badRequest(`Merchant URL ownership check failed: ${ownership.reason}`);
  }

  assertValidPercentEncoding(urlValidation.url);

  const parsed = new URL(urlValidation.url);
  const rawSegments = parsed.pathname.split('/').filter((s) => s.length > 0);
  const normalizedSegments = rawSegments.map(normalizePathSegment);

  let extracted: {
    canonicalKey: string;
    canonicalUrl: string;
    extractedIdentifier: string;
  } | null = null;

  switch (normalizedSlug) {
    case 'amazon':
      extracted = extractAmazonIdentity(normalizedSegments, parsed.searchParams);
      break;
    case 'flipkart':
      extracted = extractFlipkartIdentity(normalizedSegments, parsed.searchParams);
      break;
    case 'myntra':
      extracted = extractMyntraIdentity(normalizedSegments, parsed.searchParams);
      break;
    case 'ajio':
      extracted = extractPathCodeAfterP(
        'ajio',
        allowedDomains[0],
        normalizedSegments,
        parsed.searchParams
      );
      break;
    case 'tatacliq':
      extracted = extractTataCliqIdentity(normalizedSegments, parsed.searchParams);
      break;
    case 'croma':
      extracted = extractPathCodeAfterP(
        'croma',
        allowedDomains[0],
        normalizedSegments,
        parsed.searchParams
      );
      break;
  }

  if (extracted) {
    return {
      merchantSlug: normalizedSlug,
      urlClassification: 'PRODUCT_URL',
      isConfirmedProductUrl: true,
      canonicalKey: extracted.canonicalKey,
      canonicalUrl: extracted.canonicalUrl,
      extractedIdentifier: extracted.extractedIdentifier,
      strategy: 'merchant_identifier',
    };
  }

  // Classify non-matching merchant URLs before emitting any fallback identity
  const classification = classifyUnmatchedMerchantUrl(
    normalizedSlug,
    normalizedSegments,
    parsed.searchParams
  );

  if (classification === 'NON_PRODUCT_URL') {
    throw AppError.badRequest(
      `URL cannot be used as a merchant offer identity: classified as NON_PRODUCT_URL for "${normalizedSlug}"`
    );
  }

  // Deterministic fallback identity for unrecognized legacy merchant URLs (explicitly non-confirmed)
  const normalizedHost = parsed.hostname.toLowerCase();
  const normalizedPath = `/${normalizedSegments.join('/')}`;
  const keptEntries = getNormalizedQueryEntries(parsed.searchParams);
  const normalizedQuery = formatQueryEntries(keptEntries);
  const fallbackCanonicalUrl = `https://${normalizedHost}${normalizedPath}${normalizedQuery}`;
  const urlDigest = crypto.createHash('sha256').update(fallbackCanonicalUrl).digest('hex');

  return {
    merchantSlug: normalizedSlug,
    urlClassification: 'UNRECOGNIZED_MERCHANT_URL',
    isConfirmedProductUrl: false,
    canonicalKey: `${normalizedSlug}:fallback:${urlDigest}`,
    canonicalUrl: fallbackCanonicalUrl,
    extractedIdentifier: null,
    strategy: 'fallback_url',
  };
}
