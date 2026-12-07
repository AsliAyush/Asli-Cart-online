import { httpsImageUrlSchema } from '../modules/product_manager/product/product.validator.js';

export const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'srsltid',
  'ref',
  'ref_',
  'tag',
  'qid',
  'sr',
  'keywords',
  'dib',
  'dib_tag',
  'sprefix',
  'crid',
  'mcid',
  'affid',
  'affExtParam1',
  'affExtParam2',
  'cmpid',
  'otracker',
  'ppt',
  'ppn',
  'ssid',
  'marketplace',
]);

/**
 * Verified merchant domain allowlist for the six supported merchants.
 */
export const VERIFIED_MERCHANT_DOMAINS: Record<string, readonly string[]> = {
  amazon: ['amazon.in'],
  flipkart: ['flipkart.com'],
  myntra: ['myntra.com'],
  ajio: ['ajio.com'],
  tatacliq: ['tatacliq.com'],
  croma: ['croma.com'],
};

/**
 * Verified merchant lookup mapping: aliases / hostnames -> canonical DB merchant slug.
 */
const VERIFIED_MERCHANT_ALIAS_MAP: Record<string, string> = {
  amazon: 'amazon',
  'amazon india': 'amazon',
  'amazon.in': 'amazon',
  'www.amazon.in': 'amazon',
  flipkart: 'flipkart',
  'flipkart.com': 'flipkart',
  'www.flipkart.com': 'flipkart',
  myntra: 'myntra',
  'myntra.com': 'myntra',
  'www.myntra.com': 'myntra',
  ajio: 'ajio',
  'ajio.com': 'ajio',
  'www.ajio.com': 'ajio',
  tatacliq: 'tatacliq',
  'tata cliq': 'tatacliq',
  'tata-cliq': 'tatacliq',
  'tatacliq.com': 'tatacliq',
  'www.tatacliq.com': 'tatacliq',
  croma: 'croma',
  'croma.com': 'croma',
  'www.croma.com': 'croma',
};

const VARIANT_SPEC_KEYS = [
  'color',
  'colour',
  'storage',
  'ram',
  'size',
  'model',
  'capacity',
  'edition',
];

/**
 * Explicit category alias mapping -> canonical active category slug.
 */
const EXPLICIT_CATEGORY_ALIAS_MAP: Record<string, string> = {
  electronics: 'electronics',
  'consumer electronics': 'electronics',
  laptops: 'electronics',
  computers: 'electronics',
  audio: 'electronics',
  headphones: 'electronics',
  cameras: 'electronics',
  'mobile phones': 'mobiles',
  mobiles: 'mobiles',
  smartphones: 'mobiles',
  'cell phones': 'mobiles',
  phones: 'mobiles',
  fashion: 'fashion',
  apparel: 'fashion',
  clothing: 'fashion',
  shoes: 'fashion',
  footwear: 'fashion',
  watches: 'fashion',
  'home & kitchen': 'home-kitchen',
  'home and kitchen': 'home-kitchen',
  'home-kitchen': 'home-kitchen',
  kitchen: 'home-kitchen',
  'beauty & personal care': 'beauty',
  'beauty and personal care': 'beauty',
  beauty: 'beauty',
  'personal care': 'beauty',
  appliances: 'appliances',
  'home appliances': 'appliances',
  televisions: 'appliances',
  tvs: 'appliances',
};

const BLOCKED_IMAGE_HOSTS = new Set(['via.placeholder.com']);

const GOOGLE_SHOPPING_HOST_REGEX = /^(?:[a-z0-9-]+\.)*google\.[a-z.]+$/i;
const GOOGLE_SHORT_URL_HOSTS = new Set(['goo.gl', 'g.co', 'share.google']);

export function normalizeText(value?: string | null): string {
  if (!value) return '';
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function slugifyProductTitle(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Validates discovered product image URLs using the strict product HTTPS validator
 * and rejects placeholder images.
 */
export function validateDiscoveryImageUrl(
  imageUrl?: string | null
): { valid: true; url: string } | { valid: false; reason: string } {
  if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.trim()) {
    return { valid: false, reason: 'Product image URL is missing' };
  }

  const parsedValidation = httpsImageUrlSchema.safeParse(imageUrl);
  if (!parsedValidation.success) {
    return {
      valid: false,
      reason: parsedValidation.error.issues[0]?.message || 'Invalid HTTPS image URL',
    };
  }

  const cleanUrl = parsedValidation.data;
  try {
    const parsed = new URL(cleanUrl);
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_IMAGE_HOSTS.has(host)) {
      return { valid: false, reason: `Placeholder image host (${host}) is not allowed` };
    }
    return { valid: true, url: cleanUrl };
  } catch {
    return { valid: false, reason: 'Malformed image URL' };
  }
}

/**
 * Validates merchant offer destination URLs:
 * - Must use http: or https:
 * - Must not exceed 2048 chars
 * - Must not point to Google Shopping / Google redirect wrapper domains
 */
export function validateDiscoveryMerchantUrl(
  rawUrl?: string | null
): { valid: true; url: string; canonicalUrl: string } | { valid: false; reason: string } {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, reason: 'Merchant product URL is missing' };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return { valid: false, reason: 'Merchant product URL cannot exceed 2048 characters' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Merchant product URL is malformed' };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { valid: false, reason: 'Merchant product URL must use http or https protocol' };
  }

  const host = parsed.hostname.toLowerCase();
  if (GOOGLE_SHOPPING_HOST_REGEX.test(host) || GOOGLE_SHORT_URL_HOSTS.has(host)) {
    return {
      valid: false,
      reason: 'Google Shopping or Google redirect URLs cannot be saved as merchant offer URLs',
    };
  }

  return {
    valid: true,
    url: trimmed,
    canonicalUrl: canonicalizeMerchantUrl(trimmed),
  };
}

/**
 * Produces a deterministic canonical URL for duplicate offer detection across imports.
 */
export function canonicalizeMerchantUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const port =
    (protocol === 'http:' && parsed.port === '80') ||
      (protocol === 'https:' && parsed.port === '443') ||
      !parsed.port
      ? ''
      : `:${parsed.port}`;

  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname) pathname = '/';

  const keptParams: Array<[string, string]> = [];
  parsed.searchParams.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (
      TRACKING_QUERY_PARAMS.has(lowerKey) ||
      lowerKey.startsWith('utm_') ||
      lowerKey.startsWith('pf_rd_') ||
      lowerKey.startsWith('pd_rd_')
    ) {
      return;
    }
    keptParams.push([key, value]);
  });

  keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
    aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
  );

  const search =
    keptParams.length > 0
      ? `?${keptParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`
      : '';

  return `${protocol}//${hostname}${port}${pathname}${search}`;
}

/**
 * Checks safely whether a hostname belongs to an approved domain for the resolved merchant slug.
 * Accepts exact domain match or dot-prefixed subdomain match only.
 */
export function isHostnameOwnedByMerchant(hostname: string, merchantSlug: string): boolean {
  const allowedDomains = VERIFIED_MERCHANT_DOMAINS[merchantSlug.toLowerCase()];
  if (!allowedDomains || allowedDomains.length === 0) {
    return false;
  }

  const normalizedHost = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalizedHost) {
    return false;
  }

  return allowedDomains.some(
    (domain) => normalizedHost === domain || normalizedHost.endsWith(`.${domain}`)
  );
}

/**
 * Validates that a discovery merchant productUrl's hostname belongs to the resolved merchant's allowlist.
 */
export function validateMerchantUrlOwnership(
  rawUrl: string,
  merchantSlug: string
): { valid: true; hostname: string } | { valid: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'Merchant product URL is malformed' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!isHostnameOwnedByMerchant(hostname, merchantSlug)) {
    return {
      valid: false,
      reason: `URL hostname "${hostname}" is not an authorized domain for merchant "${merchantSlug}"`,
    };
  }

  return { valid: true, hostname };
}

/**
 * Resolves a verified merchant slug strictly from explicit merchant aliases or verified domain ownership.
 * Never guesses or ignores contradictory/unverified merchant claims.
 */
export function resolveKnownMerchantSlug(input: {
  merchantSlug?: string | null;
  merchantName?: string | null;
  productUrl?: string | null;
}): string | null {
  const slugKey = normalizeText(input.merchantSlug);
  const nameKey = normalizeText(input.merchantName);

  const mappedFromSlug = slugKey ? VERIFIED_MERCHANT_ALIAS_MAP[slugKey] || null : null;
  const mappedFromName = nameKey ? VERIFIED_MERCHANT_ALIAS_MAP[nameKey] || null : null;

  // Reject contradictory claims (e.g. merchantSlug='amazon' with merchantName='Flipkart')
  if (mappedFromSlug && mappedFromName && mappedFromSlug !== mappedFromName) {
    return null;
  }

  // Reject unverified explicit merchant names/slugs instead of silently overriding via URL
  if (slugKey && !mappedFromSlug) {
    return null;
  }
  if (nameKey && !mappedFromName) {
    return null;
  }

  if (mappedFromSlug) return mappedFromSlug;
  if (mappedFromName) return mappedFromName;

  return null;
}

/**
 * Resolves an explicit active Category from database records.
 * Never falls back to categories[0] or guesses an unrelated category.
 */
export function resolveActiveCategory<
  T extends { id: string; name: string; slug: string; isActive?: boolean },
>(categories: T[], rawCategory?: string | null): T | null {
  const activeCategories = categories.filter((c) => c.isActive !== false);
  const key = normalizeText(rawCategory);
  if (!key) return null;

  // 1. Direct match on active category slug or name
  const direct = activeCategories.find(
    (c) => c.slug.toLowerCase() === key || c.name.toLowerCase() === key
  );
  if (direct) return direct;

  // 2. Explicit curated alias match
  const mappedSlug = EXPLICIT_CATEGORY_ALIAS_MAP[key];
  if (mappedSlug) {
    const aliased = activeCategories.find((c) => c.slug.toLowerCase() === mappedSlug);
    if (aliased) return aliased;
  }

  return null;
}

/**
 * Checks whether an existing catalog Product confidently matches an incoming discovery item.
 * Requires exact normalized title + same category + compatible brand + non-conflicting variant specs.
 */
export function isConfidentProductMatch(
  existing: {
    name: string;
    categoryId: string;
    brand?: string | null;
    specifications?: Record<string, any> | any;
  },
  incoming: {
    title: string;
    categoryId: string;
    brand?: string | null;
    specifications?: Record<string, any> | any;
  }
): boolean {
  if (existing.categoryId !== incoming.categoryId) {
    return false;
  }

  const existingTitle = normalizeText(existing.name);
  const incomingTitle = normalizeText(incoming.title);
  if (!existingTitle || existingTitle !== incomingTitle) {
    return false;
  }

  const existingBrand = normalizeText(existing.brand);
  const incomingBrand = normalizeText(incoming.brand);
  if (existingBrand && incomingBrand && existingBrand !== incomingBrand) {
    return false;
  }

  // Never merge products if both specify conflicting variant attributes (storage, color, size, model, etc.)
  const existingSpecs =
    existing.specifications && typeof existing.specifications === 'object' && !Array.isArray(existing.specifications)
      ? existing.specifications
      : null;
  const incomingSpecs =
    incoming.specifications && typeof incoming.specifications === 'object' && !Array.isArray(incoming.specifications)
      ? incoming.specifications
      : null;

  if (existingSpecs && incomingSpecs) {
    const normalizeSpecEntries = (specs: Record<string, any>) => {
      const map = new Map<string, string>();
      for (const [k, v] of Object.entries(specs)) {
        const normKey = normalizeText(k);
        if (VARIANT_SPEC_KEYS.includes(normKey) && v !== undefined && v !== null && String(v).trim() !== '') {
          map.set(normKey, normalizeText(String(v)));
        }
      }
      return map;
    };

    const existingVariantMap = normalizeSpecEntries(existingSpecs);
    const incomingVariantMap = normalizeSpecEntries(incomingSpecs);
    for (const [specKey, incomingVal] of incomingVariantMap.entries()) {
      const existingVal = existingVariantMap.get(specKey);
      if (existingVal && existingVal !== incomingVal) {
        return false;
      }
    }
  }

  return true;
}
