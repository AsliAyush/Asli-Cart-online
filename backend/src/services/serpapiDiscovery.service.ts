import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { env } from '../config/env.js';
import prisma from '../infra/database/prisma.js';
import { MODULES } from '../constants/modules.js';
import {
  SerpApiGlobalBudgetManager,
  serpApiGlobalBudget,
} from '../infra/cache/serpapiBudget.js';
import {
  SERPAPI_PREVIEW_CACHE_VERSION,
  SerpApiPreviewCache,
  buildSerpApiPreviewCacheKey,
  buildSerpApiPreviewFingerprint,
  serpApiPreviewCache,
} from '../infra/cache/serpapiPreviewCache.js';
import {
  serpApiClient,
  type SerpApiClient,
} from '../infra/integrations/serpapi/serpapiClient.js';
import { distributedLock, type DistributedLockManager } from '../infra/lock/distributedLock.js';
import {
  cleanSerpApiString,
  normalizeGoogleShoppingResponse,
  type NormalizedSerpApiProduct,
} from '../infra/integrations/serpapi/serpapiNormalizer.js';
import {
  serpApiUrlResolver,
  type SerpApiBatchUrlResolutionResult,
  type SerpApiProductUrlResolution,
  type SerpApiResolvedSellerCandidate,
  type SerpApiUrlClassification,
  type SerpApiUrlResolver,
} from '../infra/integrations/serpapi/serpapiUrlResolver.js';
import {
  categoryRepository,
  type CategoryRepository,
} from '../repositories/category.repository.js';
import {
  discoveredProductRepository,
  type DiscoveredProductRepository,
} from '../repositories/discoveredProduct.repository.js';
import {
  merchantRepository,
  type MerchantRepository,
} from '../repositories/merchant.repository.js';
import { auditLogRepository, type AuditLogRepository } from '../repositories/auditLog.repository.js';
import { offerRepository, type OfferRepository } from '../repositories/offer.repository.js';
import { productRepository, type ProductRepository } from '../repositories/product.repository.js';
import { offerService, type OfferService } from './offer.service.js';
import { productService, type ProductService } from './product.service.js';
import { serpapiDiscoveryImportSchema } from '../modules/product_manager/productDiscovery/productDiscovery.validator.js';
import { AppError } from '../utils/appError.js';
import {
  isConfidentProductMatch,
  normalizeText,
  resolveActiveCategory,
  resolveKnownMerchantSlug,
  slugifyProductTitle,
  validateDiscoveryImageUrl,
  validateDiscoveryMerchantUrl,
  validateMerchantUrlOwnership,
} from '../utils/discoveryValidation.js';
import { extractMerchantCanonicalIdentity } from '../utils/merchantCanonicalIdentity.js';
import { logger } from '../utils/logger.js';

export const SERPAPI_DISCOVERY_LIMITS = {
  HARD_MAX_SEARCH_REQUESTS: 5,
  HARD_MAX_PRODUCT_LOOKUPS: 25,
  HARD_MAX_PRODUCTS: 50,
  DEFAULT_MAX_PRODUCTS: 10,
  CATEGORY_INITIAL_POOL_LIMIT: 50,
  CATALOG_TARGETED_SEARCH_LIMIT: 20,
  MAX_CATALOG_TARGETED_QUERIES_PER_RUN: 15,
} as const;

export const SUPPORTED_SERPAPI_CURRENCIES = new Set(['INR']);

const KNOWN_BRANDS = [
  'apple',
  'samsung',
  'sony',
  'oneplus',
  'xiaomi',
  'redmi',
  'realme',
  'nothing',
  'google',
  'vivo',
  'oppo',
  'motorola',
  'dell',
  'hp',
  'lenovo',
  'asus',
  'acer',
  'lg',
  'boat',
  'jbl',
  'nike',
  'adidas',
  'puma',
  'dyson',
  'philips',
  'bose',
  'marshall',
  'sennheiser',
  'canon',
  'nikon',
  'microsoft',
  'nintendo',
  'garmin',
  'whirlpool',
  'panasonic',
  'bosch',
] as const;

const COLOR_PATTERNS: Array<{ canonical: string; regex: RegExp }> = [
  { canonical: 'natural titanium', regex: /\bnatural titanium\b/i },
  { canonical: 'desert titanium', regex: /\bdesert titanium\b/i },
  { canonical: 'black titanium', regex: /\bblack titanium\b/i },
  { canonical: 'white titanium', regex: /\bwhite titanium\b/i },
  { canonical: 'blue titanium', regex: /\bblue titanium\b/i },
  { canonical: 'space gray', regex: /\bspace gr(?:ay|ey)\b/i },
  { canonical: 'rose gold', regex: /\brose gold\b/i },
  { canonical: 'midnight', regex: /\bmidnight\b/i },
  { canonical: 'starlight', regex: /\bstarlight\b/i },
  { canonical: 'ultramarine', regex: /\bultramarine\b/i },
  { canonical: 'graphite', regex: /\bgraphite\b/i },
  { canonical: 'obsidian', regex: /\bobsidian\b/i },
  { canonical: 'porcelain', regex: /\bporcelain\b/i },
  { canonical: 'titanium', regex: /\btitanium\b/i },
  { canonical: 'black', regex: /\bblack\b/i },
  { canonical: 'white', regex: /\bwhite\b/i },
  { canonical: 'blue', regex: /\bblue\b/i },
  { canonical: 'red', regex: /\bred\b/i },
  { canonical: 'green', regex: /\bgreen\b/i },
  { canonical: 'silver', regex: /\bsilver\b/i },
  { canonical: 'gold', regex: /\bgold\b/i },
  { canonical: 'gray', regex: /\bgr(?:ay|ey)\b/i },
  { canonical: 'pink', regex: /\bpink\b/i },
  { canonical: 'purple', regex: /\bpurple\b/i },
  { canonical: 'yellow', regex: /\byellow\b/i },
  { canonical: 'orange', regex: /\borange\b/i },
  { canonical: 'teal', regex: /\bteal\b/i },
  { canonical: 'lavender', regex: /\blavender\b/i },
  { canonical: 'emerald', regex: /\bemerald\b/i },
  { canonical: 'cream', regex: /\bcream\b/i },
  { canonical: 'bronze', regex: /\bbronze\b/i },
];

const MODEL_QUALIFIERS = [
  'pro max',
  'ultra',
  'pro',
  'plus',
  'mini',
  'air',
  'fe',
  'se',
  'lite',
  'neo',
  'max',
] as const;

const EDITION_PATTERNS: Array<{ canonical: string; regex: RegExp }> = [
  { canonical: 'limited edition', regex: /\blimited edition\b/i },
  { canonical: 'special edition', regex: /\bspecial edition\b/i },
  { canonical: 'founders edition', regex: /\bfounders edition\b/i },
  { canonical: 'collectors edition', regex: /\bcollector'?s edition\b/i },
  { canonical: 'wi-fi + cellular', regex: /\bwi-?fi\s*(?:\+|&|and)\s*cellular\b/i },
  { canonical: 'gps + cellular', regex: /\bgps\s*(?:\+|&|and)\s*cellular\b/i },
];

export interface SerpApiDiscoveryPreviewRequest {
  query: string;
  category?: string;
  categoryId?: string;
  minPrice?: number;
  maxPrice?: number;
  gl?: string;
  hl?: string;
  location?: string;
  currency?: string;
  allowedMerchants?: string[];
  minRating?: number;
  maxProducts?: number;
  pageToken?: string;
  start?: number;
  num?: number;
  maxSearchRequests?: number;
  maxProductLookups?: number;
}

export interface ExtractedProductAttributes {
  brand: string | null;
  gtin: string | null;
  model: string | null;
  storage: string | null;
  ram: string | null;
  color: string | null;
  size: string | null;
  edition: string | null;
}

export type GroupingConfidence = 'HIGH' | 'MEDIUM_AMBIGUOUS' | 'NEW_PRODUCT';

export type PreviewProductAction =
  | 'CREATE_NEW_PRODUCT'
  | 'ATTACH_TO_EXISTING_PRODUCT'
  | 'MANUAL_REVIEW_REQUIRED'
  | 'NO_NEW_OFFERS';

export interface PreviewOfferCandidate {
  merchantId: string;
  merchantSlug: string;
  merchantName: string;
  resolvedUrl: string;
  canonicalUrl: string | null;
  canonicalKey: string;
  extractedIdentifier: string | null;
  sellingPrice: number;
  originalPrice: number | null;
  currency: string | null;
  resolutionSource:
    | 'direct_search_result'
    | 'google_product_api'
    | 'google_immersive_product_api';
  googleProductId: string | null;
  immersiveProductToken: string | null;
  previewAction: 'WOULD_CREATE_OFFER' | 'SKIP_EXISTING_DUPLICATE_OFFER';
  duplicateOffer: {
    id: string;
    productId: string;
    originalUrl: string;
    status: string;
  } | null;
  discoveredProductHint: {
    id: string;
    externalId: string;
    imported: boolean;
    importedProductId: string | null;
  } | null;
  sourceMetadata: SerpApiResolvedSellerCandidate['sourceMetadata'];
}

export interface CatalogProductMatchSummary {
  id: string;
  name: string;
  slug: string;
  brand: string | null;
  status: string;
}

export interface SerpApiDiscoveryPreviewProductGroup {
  groupKey: string;
  proposedProduct: {
    name: string;
    slug: string;
    brand: string | null;
    categoryId: string;
    mainImage: string | null;
    hasValidMainImage: boolean;
    imageValidationReason: string | null;
    extractedAttributes: ExtractedProductAttributes;
    googleProductIds: string[];
  };
  grouping: {
    confidence: GroupingConfidence;
    requiresManualReview: boolean;
    previewAction: PreviewProductAction;
    matchReasons: string[];
    matchedCatalogProduct: CatalogProductMatchSummary | null;
    candidateDuplicateCatalogProducts: CatalogProductMatchSummary[];
  };
  offers: PreviewOfferCandidate[];
  offersSummary: {
    totalVerifiedCandidates: number;
    newEligibleOffersCount: number;
    duplicateExistingOffersCount: number;
    merchantSlugs: string[];
    lowestPrice: number | null;
    highestPrice: number | null;
  };
  sourceItemsCount: number;
}

export interface SerpApiDiscoveryExcludedItem {
  title: string | null;
  merchantName: string | null;
  price: number | null;
  currency: string | null;
  rating: number | null;
  googleProductId: string | null;
  stage: 'pre_resolution_filter' | 'url_resolution' | 'post_resolution_filter';
  classification: SerpApiUrlClassification | null;
  reasons: string[];
  rejectedCandidatesCount: number;
}

export interface SerpApiDiscoveryPreviewResponse {
  dryRun: true;
  databaseWritesPerformed: false;
  query: string;
  category: {
    id: string;
    name: string;
    slug: string;
  };
  filtersApplied: {
    gl: string;
    hl: string;
    location: string | null;
    currency: string | null;
    minPrice: number | null;
    maxPrice: number | null;
    minRating: number | null;
    allowedMerchants: string[] | null;
    maxProducts: number;
  };
  budget: {
    maxSearchRequests: number;
    searchRequestsIssued: number;
    maxProductLookups: number;
    lookupRequestsIssued: number;
    lookupRequestsDeduplicated: number;
    lookupRequestsSkippedBudget: number;
    lookupRequestsSkippedRateLimit: number;
    rateLimited: boolean;
    paginationStoppedReason:
      | 'completed'
      | 'search_budget_exhausted'
      | 'no_next_page'
      | 'rate_limited'
      | 'empty_results';
    nextPageToken: string | null;
  };
  cache: {
    hit: boolean;
    keyVersion: string;
    ttlSeconds: number;
    cachedAt: string;
    ageSeconds: number;
  };
  summary: {
    rawSearchResultsCount: number;
    skippedMalformedCount: number;
    excludedBeforeResolutionCount: number;
    excludedAfterResolutionCount: number;
    groupedProductCount: number;
    truncatedByMaxProductsCount: number;
    newProductGroupCount: number;
    existingProductMatchCount: number;
    manualReviewRequiredCount: number;
    totalCandidateOffersCount: number;
    newEligibleOffersCount: number;
    duplicateExistingOffersCount: number;
    rejectedCandidatesCount: number;
    countsByUrlClassification: Record<SerpApiUrlClassification, number>;
    catalogLookup: {
      categoryProductsTotal: number;
      initialPoolCount: number;
      targetedSearchQueriesIssued: number;
      distinctCatalogProductsInspected: number;
      incompleteCatalogCoverage: boolean;
    };
  };
  products: SerpApiDiscoveryPreviewProductGroup[];
  excludedItems: SerpApiDiscoveryExcludedItem[];
}

export interface SerpApiDiscoveryImportRequest {
  mode: 'CREATE_NEW_PRODUCT' | 'ATTACH_TO_EXISTING_PRODUCT';
  existingProductId?: string;
  product?: {
    name: string;
    slug?: string;
    description?: string;
    brand?: string | null;
    categoryId: string;
    mainImage: string;
    additionalImages?: string[];
    specifications?: Record<string, unknown>;
  };
  selectedOffer: {
    merchantId: string;
    merchantSlug?: string;
    title: string;
    resolvedUrl: string;
    sellingPrice: number;
    originalPrice?: number | null;
    useSellingPriceAsOriginalPrice?: boolean;
    currency?: string;
    couponCode?: string;
    availability?: 'IN_STOCK' | 'OUT_OF_STOCK' | 'PRE_ORDER';
    googleProductId?: string | null;
    immersiveProductToken?: string | null;
    resolutionSource?: 'direct_search_result' | 'google_product_api' | 'google_immersive_product_api';
  };
}

export interface SerpApiDiscoveryImportResult {
  mode: 'CREATE_NEW_PRODUCT' | 'ATTACH_TO_EXISTING_PRODUCT';
  createdNewProduct: boolean;
  attachedToExistingProduct: boolean;
  product: any;
  offer: any;
  canonicalIdentity: {
    canonicalKey: string;
    canonicalUrl: string;
    extractedIdentifier: string | null;
  };
  affiliateConversion: {
    conversionStatus: string;
    isAffiliated: boolean;
    affiliateUrl: string | null;
    originalUrlPreserved: string;
  };
  message: string;
}

export interface SerpApiDiscoveryServiceDependencies {
  client?: SerpApiClient;
  urlResolver?: SerpApiUrlResolver;
  categoryRepo?: CategoryRepository;
  merchantRepo?: MerchantRepository;
  productRepo?: ProductRepository;
  offerRepo?: OfferRepository;
  discoveredProductRepo?: DiscoveredProductRepository;
  productSvc?: ProductService;
  offerSvc?: OfferService;
  auditRepo?: AuditLogRepository;
  db?: typeof prisma;
  previewCache?: SerpApiPreviewCache;
  lockManager?: DistributedLockManager;
  globalBudget?: SerpApiGlobalBudgetManager;
  previewLockWaitMs?: number;
  previewLockPollMs?: number;
  previewLockRenewIntervalMs?: number;
}

interface ResolvedOfferWrapper {
  resolution: SerpApiProductUrlResolution;
  item: NormalizedSerpApiProduct;
  attributes: ExtractedProductAttributes;
  verifiedOffers: PreviewOfferCandidate[];
  rejectedReasons: string[];
  rejectedCount: number;
}

interface InternalGroupBuilder {
  groupKey: string;
  primaryItem: NormalizedSerpApiProduct;
  attributes: ExtractedProductAttributes;
  memberAttributes: ExtractedProductAttributes[];
  googleProductIds: Set<string>;
  offers: PreviewOfferCandidate[];
  offerDedupKeys: Set<string>;
  matchReasons: Set<string>;
  sourceItemsCount: number;
}

function normalizeVariantMap(attrs: ExtractedProductAttributes): Map<string, string> {
  const map = new Map<string, string>();
  if (attrs.storage) map.set('storage', attrs.storage);
  if (attrs.ram) map.set('ram', attrs.ram);
  if (attrs.color) map.set('color', attrs.color);
  if (attrs.size) map.set('size', attrs.size);
  if (attrs.edition) map.set('edition', attrs.edition);
  if (attrs.model) map.set('model', attrs.model);
  return map;
}

function hasVariantAttributeConflict(
  left: ExtractedProductAttributes,
  right: ExtractedProductAttributes
): boolean {
  if (left.gtin && right.gtin && left.gtin !== right.gtin) {
    return true;
  }

  if (left.brand && right.brand && left.brand !== right.brand) {
    return true;
  }

  const leftMap = normalizeVariantMap(left);
  const rightMap = normalizeVariantMap(right);

  for (const [k, leftVal] of leftMap.entries()) {
    const rightVal = rightMap.get(k);
    if (rightVal && rightVal !== leftVal) {
      return true;
    }
  }

  return false;
}

function mergeCompatibleAttributes(
  target: ExtractedProductAttributes,
  incoming: ExtractedProductAttributes
): ExtractedProductAttributes {
  return {
    brand: target.brand ?? incoming.brand,
    gtin: target.gtin ?? incoming.gtin,
    model: target.model ?? incoming.model,
    storage: target.storage ?? incoming.storage,
    ram: target.ram ?? incoming.ram,
    color: target.color ?? incoming.color,
    size: target.size ?? incoming.size,
    edition: target.edition ?? incoming.edition,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholeWord(haystack: string, needle: string): boolean {
  const normHaystack = normalizeText(haystack);
  const normNeedle = normalizeText(needle);
  if (!normHaystack || !normNeedle) return false;
  return new RegExp(`\\b${escapeRegExp(normNeedle)}\\b`, 'i').test(normHaystack);
}

function hasAsymmetricVariantSpecification(
  left: ExtractedProductAttributes,
  right: ExtractedProductAttributes
): boolean {
  const leftMap = normalizeVariantMap(left);
  const rightMap = normalizeVariantMap(right);

  const keys = new Set([...leftMap.keys(), ...rightMap.keys()]);
  for (const key of keys) {
    const l = leftMap.get(key);
    const r = rightMap.get(key);
    if ((l && !r) || (!l && r)) {
      return true;
    }
  }
  return false;
}

function countCorroboratingAttributes(attrs: ExtractedProductAttributes): number {
  let count = 0;
  if (attrs.gtin) count += 2;
  if (attrs.brand) count += 1;
  if (attrs.model) count += 1;
  if (attrs.storage) count += 1;
  if (attrs.ram) count += 1;
  if (attrs.color) count += 1;
  if (attrs.size) count += 1;
  if (attrs.edition) count += 1;
  return count;
}

/**
 * Extracts explicit brand, GTIN, model, and variant attributes solely from text present in the
 * product record. Never invents or guesses unstated values.
 */
export function extractProductAttributesFromText(input: {
  title: string | null;
  description?: string | null;
  extensions?: string[];
  brandHint?: string | null;
}): ExtractedProductAttributes {
  const title = cleanSerpApiString(input.title) ?? '';
  const combined = [title, input.description ?? '', ...(input.extensions ?? [])]
    .filter(Boolean)
    .join(' ');

  // 1. Explicit GTIN / UPC / EAN / ISBN only
  let gtin: string | null = null;
  const gtinMatch = /\b(?:gtin|upc|ean|barcode|isbn)[:#\s-]*(\d{8}|\d{12,14})\b/i.exec(combined);
  if (gtinMatch) {
    gtin = gtinMatch[1];
  }

  // 2. Explicit brand from brandHint or curated known-brand tokens
  let brand: string | null = null;
  const cleanedBrandHint = cleanSerpApiString(input.brandHint);
  if (cleanedBrandHint) {
    brand = normalizeText(cleanedBrandHint);
  } else {
    const lowerTitle = ` ${normalizeText(title)} `;
    for (const candidateBrand of KNOWN_BRANDS) {
      const regex = new RegExp(`\\b${candidateBrand}\\b`, 'i');
      if (regex.test(lowerTitle)) {
        brand = candidateBrand;
        break;
      }
    }
  }

  // 3. Explicit RAM extraction (e.g. "8GB RAM", "12 GB LPDDR5")
  let ram: string | null = null;
  const ramMatch = /\b(\d{1,2})\s*gb\s*(?:ram|lpddr\d*)\b/i.exec(combined);
  if (ramMatch) {
    ram = `${ramMatch[1]}gb`;
  }

  // 4. Explicit storage extraction (excluding explicit RAM token matches)
  let storage: string | null = null;
  const storageExplicitMatch =
    /\b(\d{1,4})\s*(gb|tb)\s*(?:rom|storage|internal|ssd|hdd)\b/i.exec(combined);
  if (storageExplicitMatch) {
    storage = `${storageExplicitMatch[1]}${storageExplicitMatch[2].toLowerCase()}`;
  } else {
    const capMatches = Array.from(combined.matchAll(/\b(\d{1,4})\s*(gb|tb)\b/gi));
    for (const m of capMatches) {
      const qty = parseInt(m[1], 10);
      const unit = m[2].toLowerCase();
      const idx = m.index ?? 0;
      const tail = combined.slice(idx + m[0].length, idx + m[0].length + 12);
      if (/^\s*(?:ram|lpddr)/i.test(tail)) {
        continue;
      }
      if (unit === 'tb' || qty >= 32) {
        storage = `${qty}${unit}`;
        break;
      }
    }
  }

  // 5. Explicit color extraction
  let color: string | null = null;
  for (const entry of COLOR_PATTERNS) {
    if (entry.regex.test(title) || entry.regex.test(combined)) {
      color = entry.canonical;
      break;
    }
  }

  // 6. Explicit size extraction (inches / footwear UK-US-EU-IND / prefixed apparel & numeric sizes / explicit XS-5XL & delimited S/M/L)
  let size: string | null = null;
  const displaySize = /\b(\d{2}(?:\.\d)?)\s*(?:inch|inches|")\b/i.exec(combined);
  const shoeSize = /\b(?:uk|us|eu|ind)\s*[-]?\s*(\d{1,2}(?:\.\d)?)\b/i.exec(combined);
  const prefixedApparelSize =
    /\b(?:size|waist)\s*[:-]?\s*(xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl|\d{2})\b/i.exec(
      combined
    );
  const explicitMultiLetterSize =
    /\b(xxxs|xxs|xs|xxxl|xxl|2xl|3xl|4xl|5xl|xl)\b/i.exec(title);
  const delimitedApparelSize =
    /(?:\(|\[|[-,|]\s*)(xs|s|m|l|xl|xxl|xxxl|2xl|3xl)\s*(?:\)|\]|$|,)/i.exec(title);

  if (displaySize) {
    size = `${displaySize[1]}inch`;
  } else if (shoeSize) {
    size = normalizeText(shoeSize[0]);
  } else if (prefixedApparelSize) {
    size = prefixedApparelSize[1].toLowerCase();
  } else if (explicitMultiLetterSize) {
    size = explicitMultiLetterSize[1].toLowerCase();
  } else if (delimitedApparelSize) {
    size = delimitedApparelSize[1].toLowerCase();
  }

  // 7. Explicit edition
  let edition: string | null = null;
  for (const ed of EDITION_PATTERNS) {
    if (ed.regex.test(combined)) {
      edition = ed.canonical;
      break;
    }
  }

  // 8. Model identifier / flagship tier token to prevent merging Pro vs Ultra vs base models
  const modelParts: string[] = [];
  const lowerCombined = normalizeText(combined);
  for (const qual of MODEL_QUALIFIERS) {
    const escaped = qual.replace(/\s+/g, '\\s+');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(lowerCombined)) {
      modelParts.push(qual);
      break;
    }
  }
  if (/\b5g\b/i.test(lowerCombined)) modelParts.push('5g');
  if (/\b4g\b/i.test(lowerCombined)) modelParts.push('4g');
  const skuCode = /\b(?:sm-[a-z0-9-]+|[a-z]{1,4}-?\d{2,5}[a-z0-9-]*|m[1-5])\b/i.exec(title);
  if (skuCode) {
    modelParts.push(skuCode[0].toLowerCase());
  }

  const model = modelParts.length > 0 ? Array.from(new Set(modelParts)).join(' ') : null;

  return {
    brand,
    gtin,
    model,
    storage,
    ram,
    color,
    size,
    edition,
  };
}

function buildAttributesRecord(attrs: ExtractedProductAttributes): Record<string, string> {
  const rec: Record<string, string> = {};
  if (attrs.storage) rec.storage = attrs.storage;
  if (attrs.ram) rec.ram = attrs.ram;
  if (attrs.color) rec.color = attrs.color;
  if (attrs.size) rec.size = attrs.size;
  if (attrs.edition) rec.edition = attrs.edition;
  if (attrs.model) rec.model = attrs.model;
  if (attrs.gtin) rec.gtin = attrs.gtin;
  return rec;
}

function extractAttributesFromCatalogProduct(product: {
  name: string;
  brand?: string | null;
  specifications?: any;
}): ExtractedProductAttributes {
  const fromTitle = extractProductAttributesFromText({
    title: product.name,
    brandHint: product.brand ?? null,
  });

  if (
    product.specifications &&
    typeof product.specifications === 'object' &&
    !Array.isArray(product.specifications)
  ) {
    const specs = product.specifications as Record<string, any>;
    return {
      brand: fromTitle.brand,
      gtin:
        fromTitle.gtin ??
        (specs.gtin ? normalizeText(String(specs.gtin)) : null) ??
        (specs.upc ? normalizeText(String(specs.upc)) : null) ??
        (specs.ean ? normalizeText(String(specs.ean)) : null),
      model: fromTitle.model ?? (specs.model ? normalizeText(String(specs.model)) : null),
      storage: fromTitle.storage ?? (specs.storage ? normalizeText(String(specs.storage)) : null),
      ram: fromTitle.ram ?? (specs.ram ? normalizeText(String(specs.ram)) : null),
      color: fromTitle.color ?? (specs.color ? normalizeText(String(specs.color)) : null),
      size: fromTitle.size ?? (specs.size ? normalizeText(String(specs.size)) : null),
      edition: fromTitle.edition ?? (specs.edition ? normalizeText(String(specs.edition)) : null),
    };
  }

  return fromTitle;
}

function computeTokenJaccard(left: string, right: string): number {
  const leftTokens = new Set(normalizeText(left).split(/\s+/).filter(Boolean));
  const rightTokens = new Set(normalizeText(right).split(/\s+/).filter(Boolean));
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;

  let intersection = 0;
  for (const t of leftTokens) {
    if (rightTokens.has(t)) intersection += 1;
  }
  const union = leftTokens.size + rightTokens.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export class SerpApiDiscoveryService {
  private readonly client: SerpApiClient;
  private readonly urlResolver: SerpApiUrlResolver;
  private readonly categoryRepo: CategoryRepository;
  private readonly merchantRepo: MerchantRepository;
  private readonly productRepo: ProductRepository;
  private readonly offerRepo: OfferRepository;
  private readonly discoveredProductRepo: DiscoveredProductRepository;
  private readonly productSvc: ProductService;
  private readonly offerSvc: OfferService;
  private readonly auditRepo: AuditLogRepository;
  private readonly db: typeof prisma;
  private readonly previewCache: SerpApiPreviewCache;
  private readonly lockManager: DistributedLockManager;
  private readonly globalBudget: SerpApiGlobalBudgetManager;
  private readonly explicitPreviewLockWaitMs?: number;
  private readonly previewLockPollMs: number;
  private readonly explicitPreviewLockRenewIntervalMs?: number;
  private readonly IMPORT_LOCK_TTL_SECONDS = 60;

  constructor(deps?: SerpApiDiscoveryServiceDependencies) {
    this.client = deps?.client ?? serpApiClient;
    this.urlResolver = deps?.urlResolver ?? serpApiUrlResolver;
    this.categoryRepo = deps?.categoryRepo ?? categoryRepository;
    this.merchantRepo = deps?.merchantRepo ?? merchantRepository;
    this.productRepo = deps?.productRepo ?? productRepository;
    this.offerRepo = deps?.offerRepo ?? offerRepository;
    this.discoveredProductRepo = deps?.discoveredProductRepo ?? discoveredProductRepository;
    this.productSvc = deps?.productSvc ?? productService;
    this.offerSvc = deps?.offerSvc ?? offerService;
    this.auditRepo = deps?.auditRepo ?? auditLogRepository;
    this.db = deps?.db ?? prisma;
    this.previewCache = deps?.previewCache ?? serpApiPreviewCache;
    this.lockManager = deps?.lockManager ?? distributedLock;
    this.globalBudget = deps?.globalBudget ?? serpApiGlobalBudget;
    this.explicitPreviewLockWaitMs = deps?.previewLockWaitMs;
    this.previewLockPollMs = Math.max(10, deps?.previewLockPollMs ?? 150);
    this.explicitPreviewLockRenewIntervalMs = deps?.previewLockRenewIntervalMs;
  }

  private getResolvedLockRenewIntervalMs(lockTtlSeconds: number): number {
    const ttlMs = lockTtlSeconds * 1000;
    const maxSafeIntervalMs = Math.max(100, Math.floor(ttlMs / 2));
    if (
      this.explicitPreviewLockRenewIntervalMs !== undefined &&
      Number.isFinite(this.explicitPreviewLockRenewIntervalMs)
    ) {
      return Math.max(20, Math.min(Math.trunc(this.explicitPreviewLockRenewIntervalMs), maxSafeIntervalMs));
    }
    return Math.min(maxSafeIntervalMs, Math.max(1000, Math.floor(ttlMs / 3)));
  }

  private formatCacheHitResponse(
    cached: SerpApiDiscoveryPreviewResponse,
    ttlSeconds: number
  ): SerpApiDiscoveryPreviewResponse {
    const cachedAt = cached.cache?.cachedAt || new Date().toISOString();
    const cachedAtMs = Date.parse(cachedAt);
    const ageSeconds = Number.isFinite(cachedAtMs)
      ? Math.max(0, Math.floor((Date.now() - cachedAtMs) / 1000))
      : 0;
    return {
      ...cached,
      cache: {
        hit: true,
        keyVersion: SERPAPI_PREVIEW_CACHE_VERSION,
        ttlSeconds,
        cachedAt,
        ageSeconds,
      },
    };
  }

  private getResolvedLockTtlSeconds(): number {
    const raw =
      process.env.SERPAPI_PREVIEW_LOCK_TTL_SECONDS !== undefined
        ? Number(process.env.SERPAPI_PREVIEW_LOCK_TTL_SECONDS)
        : env.SERPAPI_PREVIEW_LOCK_TTL_SECONDS;
    const candidate = Number.isFinite(raw) ? raw : env.SERPAPI_PREVIEW_LOCK_TTL_SECONDS;
    return Math.min(120, Math.max(5, Math.trunc(candidate)));
  }

  private getResolvedLockWaitMs(): number {
    if (this.explicitPreviewLockWaitMs !== undefined && Number.isFinite(this.explicitPreviewLockWaitMs)) {
      return Math.min(5000, Math.max(0, Math.trunc(this.explicitPreviewLockWaitMs)));
    }
    const raw =
      process.env.SERPAPI_PREVIEW_LOCK_WAIT_MS !== undefined
        ? Number(process.env.SERPAPI_PREVIEW_LOCK_WAIT_MS)
        : env.SERPAPI_PREVIEW_LOCK_WAIT_MS;
    const candidate = Number.isFinite(raw) ? raw : env.SERPAPI_PREVIEW_LOCK_WAIT_MS;
    return Math.min(5000, Math.max(0, Math.trunc(candidate)));
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
    });
  }

  /**
   * Executes a strictly read-only Google Shopping discovery run through SerpAPI, resolves
   * verified direct merchant seller URLs, conservatively groups matching catalog items, and
   * previews new vs duplicate offers and product matches WITHOUT writing anything to the database.
   */
  public async previewDiscovery(
    request: SerpApiDiscoveryPreviewRequest,
    options?: { cacheScope?: string; signal?: AbortSignal }
  ): Promise<SerpApiDiscoveryPreviewResponse> {
    if (options?.signal?.aborted) {
      throw new AppError('SerpAPI discovery preview request was cancelled', 499);
    }
    if (!this.client.isEnabled()) {
      throw AppError.serviceUnavailable('SerpAPI integration is disabled (SERPAPI_ENABLED=false)');
    }
    if (!this.client.isConfigured()) {
      throw AppError.serviceUnavailable(
        'SerpAPI integration is not configured (missing SERPAPI_API_KEY)'
      );
    }

    const query = cleanSerpApiString(request.query);
    if (!query) {
      throw AppError.badRequest('Search query is required');
    }

    const activeCategory = await this.resolveValidatedCategory(request.categoryId, request.category);
    const activeMerchants = (await this.merchantRepo.findAll()).filter(
      (m: any) => m.isActive !== false
    );
    const merchantBySlug = new Map<string, { id: string; slug: string; name: string }>();
    for (const m of activeMerchants) {
      merchantBySlug.set(String(m.slug).toLowerCase(), {
        id: m.id,
        slug: String(m.slug).toLowerCase(),
        name: m.name,
      });
    }

    const allowedMerchantSlugs = this.resolveAllowedMerchants(
      request.allowedMerchants,
      merchantBySlug
    );

    const gl = (cleanSerpApiString(request.gl) ?? 'in').toLowerCase();
    const hl = (cleanSerpApiString(request.hl) ?? 'en').toLowerCase();
    const location = cleanSerpApiString(request.location) ?? null;
    const currencyFilter = cleanSerpApiString(request.currency)?.toUpperCase() ?? null;
    if (currencyFilter && !SUPPORTED_SERPAPI_CURRENCIES.has(currencyFilter)) {
      throw AppError.badRequest(
        `Unsupported currency "${currencyFilter}": Asli Cart currently supports INR only`
      );
    }

    const minPrice = request.minPrice ?? null;
    const maxPrice = request.maxPrice ?? null;
    const minRating = request.minRating ?? null;

    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      throw AppError.badRequest('minPrice cannot be greater than maxPrice');
    }

    const maxProducts = Math.max(
      1,
      Math.min(
        request.maxProducts ?? SERPAPI_DISCOVERY_LIMITS.DEFAULT_MAX_PRODUCTS,
        SERPAPI_DISCOVERY_LIMITS.HARD_MAX_PRODUCTS
      )
    );
    const maxSearchRequests = Math.max(
      1,
      Math.min(
        request.maxSearchRequests ?? env.SERPAPI_MAX_SEARCH_REQUESTS_PER_RUN,
        SERPAPI_DISCOVERY_LIMITS.HARD_MAX_SEARCH_REQUESTS
      )
    );
    const maxProductLookups = Math.max(
      0,
      Math.min(
        request.maxProductLookups ?? env.SERPAPI_MAX_PRODUCT_LOOKUPS_PER_RUN,
        SERPAPI_DISCOVERY_LIMITS.HARD_MAX_PRODUCT_LOOKUPS
      )
    );

    const ttlSeconds = this.previewCache.getResolvedTtlSeconds();
    const fingerprint = buildSerpApiPreviewFingerprint({
      query,
      categoryId: activeCategory.id,
      gl,
      hl,
      location,
      currency: currencyFilter,
      minPrice,
      maxPrice,
      minRating,
      allowedMerchants: allowedMerchantSlugs ? Array.from(allowedMerchantSlugs) : null,
      pageToken: request.pageToken ?? null,
      start: request.start ?? null,
      num: request.num ?? null,
      maxProducts,
      maxSearchRequests,
      maxProductLookups,
      scope: options?.cacheScope,
    });
    const cacheKey = buildSerpApiPreviewCacheKey(fingerprint);
    const lockKey = `serpapi:preview:${SERPAPI_PREVIEW_CACHE_VERSION}:${fingerprint}`;

    const initialCached = await this.previewCache.get<SerpApiDiscoveryPreviewResponse>(cacheKey);
    if (initialCached) {
      return this.formatCacheHitResponse(initialCached, ttlSeconds);
    }

    const lockTtlSeconds = this.getResolvedLockTtlSeconds();
    const lockWaitMs = this.getResolvedLockWaitMs();
    let lock = await this.lockManager.acquireLock(lockKey, lockTtlSeconds);

    if (!lock.acquired && lockWaitMs > 0) {
      const deadline = Date.now() + lockWaitMs;
      while (!lock.acquired && Date.now() < deadline) {
        const remainingMs = deadline - Date.now();
        await this.sleep(Math.min(this.previewLockPollMs, Math.max(10, remainingMs)));

        const waitCached = await this.previewCache.get<SerpApiDiscoveryPreviewResponse>(cacheKey);
        if (waitCached) {
          return this.formatCacheHitResponse(waitCached, ttlSeconds);
        }

        lock = await this.lockManager.acquireLock(lockKey, lockTtlSeconds);
      }
    }

    if (!lock.acquired || !lock.token) {
      throw AppError.conflict(
        'An identical SerpAPI discovery preview is already in progress; please retry shortly'
      );
    }

    let renewTimer: ReturnType<typeof setInterval> | null = null;
    const clearRenewTimer = () => {
      if (renewTimer !== null) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
    };

    try {
      const postLockCached = await this.previewCache.get<SerpApiDiscoveryPreviewResponse>(cacheKey);
      if (postLockCached) {
        return this.formatCacheHitResponse(postLockCached, ttlSeconds);
      }

      // Reserve worst-case upstream HTTP calls atomically against global UTC daily & monthly budgets
      const reservedCalls = maxSearchRequests + maxProductLookups;
      const reservation = await this.globalBudget.reserveBudget(reservedCalls, {
        timeoutMs: this.client.getResolvedTimeoutMs(),
      });
      let actualOutgoingCalls = 0;

      const lockAbortController = new AbortController();
      let executionAborted = false;
      let abortError: AppError | null = null;
      let renewalInFlight = false;

      const markAborted = (error: AppError) => {
        if (executionAborted) return;
        executionAborted = true;
        abortError = error;
        clearRenewTimer();
        lockAbortController.abort(error);
      };

      const assertLockHeld = () => {
        if (executionAborted || lockAbortController.signal.aborted || options?.signal?.aborted) {
          throw (
            abortError ??
            AppError.conflict('SerpAPI preview lock ownership was lost; operation aborted')
          );
        }
      };

      const onExternalAbort = () => {
        const reason = options?.signal?.reason;
        const cancelErr =
          reason instanceof AppError
            ? reason
            : new AppError('SerpAPI discovery preview request was cancelled', 499);
        markAborted(cancelErr);
      };

      if (options?.signal) {
        if (options.signal.aborted) {
          onExternalAbort();
        } else {
          options.signal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      const renewIntervalMs = this.getResolvedLockRenewIntervalMs(lockTtlSeconds);
      renewTimer = setInterval(() => {
        if (executionAborted || renewalInFlight) return;
        renewalInFlight = true;
        Promise.resolve(this.lockManager.renewLock(lockKey, lock.token!, lockTtlSeconds))
          .then((renewed) => {
            if (!renewed) {
              logger.warn(
                { provider: 'serpapi', action: 'renewPreviewLock', query },
                'SerpAPI preview distributed lock renewal returned false; aborting upstream work'
              );
              markAborted(
                AppError.conflict(
                  'SerpAPI preview lock expired or ownership was lost during execution; upstream calls aborted'
                )
              );
            }
          })
          .catch((err: any) => {
            logger.warn(
              { provider: 'serpapi', action: 'renewPreviewLock', errorMessage: err?.message },
              'SerpAPI preview distributed lock renewal failed; aborting upstream work'
            );
            markAborted(
              AppError.conflict(
                'SerpAPI preview lock renewal failed during execution; upstream calls aborted'
              )
            );
          })
          .finally(() => {
            renewalInFlight = false;
          });
      }, renewIntervalMs);
      if (typeof renewTimer.unref === 'function') {
        renewTimer.unref();
      }

      try {
        assertLockHeld();
        const freshResponse = await this.executePreviewPipeline({
          query,
          activeCategory,
          merchantBySlug,
          allowedMerchantSlugs,
          gl,
          hl,
          location,
          currencyFilter,
          minPrice,
          maxPrice,
          minRating,
          maxProducts,
          maxSearchRequests,
          maxProductLookups,
          pageToken: request.pageToken,
          start: request.start,
          num: request.num,
          ttlSeconds,
          signal: lockAbortController.signal,
          assertLockHeld,
          onBeforeHttpRequest: () => {
            assertLockHeld();
            if (actualOutgoingCalls >= reservation.reservedCalls) {
              throw new AppError(
                'SerpAPI reserved call budget exhausted mid-run; blocking additional upstream calls',
                429
              );
            }
            actualOutgoingCalls += 1;
          },
        });

        assertLockHeld();
        await this.previewCache.set(cacheKey, freshResponse);
        return freshResponse;
      } finally {
        clearRenewTimer();
        if (options?.signal) {
          options.signal.removeEventListener('abort', onExternalAbort);
        }
        try {
          await this.globalBudget.settleBudget(reservation, actualOutgoingCalls);
        } catch (settleErr: any) {
          logger.warn(
            { provider: 'serpapi', action: 'settleGlobalBudget', errorMessage: settleErr?.message },
            'Unexpected error during SerpAPI global budget settlement; conservative deduction retained'
          );
        }
      }
    } finally {
      clearRenewTimer();
      await this.lockManager.releaseLock(lockKey, lock.token);
    }
  }

  private async executePreviewPipeline(params: {
    query: string;
    activeCategory: { id: string; name: string; slug: string };
    merchantBySlug: Map<string, { id: string; slug: string; name: string }>;
    allowedMerchantSlugs: Set<string> | null;
    gl: string;
    hl: string;
    location: string | null;
    currencyFilter: string | null;
    minPrice: number | null;
    maxPrice: number | null;
    minRating: number | null;
    maxProducts: number;
    maxSearchRequests: number;
    maxProductLookups: number;
    pageToken?: string;
    start?: number;
    num?: number;
    ttlSeconds: number;
    signal?: AbortSignal;
    assertLockHeld?: () => void;
    onBeforeHttpRequest?: () => void;
  }): Promise<SerpApiDiscoveryPreviewResponse> {
    const {
      query,
      activeCategory,
      merchantBySlug,
      allowedMerchantSlugs,
      gl,
      hl,
      location,
      currencyFilter,
      minPrice,
      maxPrice,
      minRating,
      maxProducts,
      maxSearchRequests,
      maxProductLookups,
      pageToken,
      start,
      num,
      ttlSeconds,
      signal,
      assertLockHeld,
      onBeforeHttpRequest,
    } = params;

    // 1. Bounded Google Shopping Search Loop
    const searchExecution = await this.executeBoundedSearch({
      query,
      gl,
      hl,
      location,
      num,
      start,
      pageToken,
      minPrice: minPrice ?? undefined,
      maxPrice: maxPrice ?? undefined,
      maxSearchRequests,
      signal,
      assertLockHeld,
      onBeforeHttpRequest,
    });

    // 2. Pre-resolution Filtering (prevents spending follow-up lookup quota on excluded items)
    const excludedItems: SerpApiDiscoveryExcludedItem[] = [];
    const itemsEligibleForResolution: NormalizedSerpApiProduct[] = [];

    for (const item of searchExecution.items) {
      const preReasons = this.evaluatePreResolutionFilters(item, {
        currencyFilter,
        minPrice,
        maxPrice,
        minRating,
        allowedMerchantSlugs,
      });

      if (preReasons.length > 0) {
        excludedItems.push({
          title: item.title,
          merchantName: item.merchantName,
          price: item.price,
          currency: item.currency,
          rating: item.rating,
          googleProductId: item.externalProductId ?? item.sourceMetadata.googleProductId,
          stage: 'pre_resolution_filter',
          classification: null,
          reasons: preReasons,
          rejectedCandidatesCount: 0,
        });
      } else {
        itemsEligibleForResolution.push(item);
      }
    }

    const excludedBeforeResolutionCount = excludedItems.length;

    // 3. Multi-Seller URL Resolution with per-run lookup cap & 429 short-circuiting
    assertLockHeld?.();
    const resolutionBatch: SerpApiBatchUrlResolutionResult =
      await this.urlResolver.resolveProductUrls(itemsEligibleForResolution, {
        gl,
        hl,
        maxProductLookups,
        stopOnRateLimit: true,
        signal,
        onBeforeHttpRequest,
        assertExecutionAllowed: assertLockHeld,
      });

    // 4. Filter resolved seller candidates + enrich read-only Offer duplicate & DiscoveredProduct hints
    const resolvedWrappers: ResolvedOfferWrapper[] = [];
    let rejectedCandidatesCount = resolutionBatch.summary.totalRejectedCandidates;

    for (const res of resolutionBatch.results) {
      const item = res.item;
      const attrs = extractProductAttributesFromText({
        title: item.title,
        description: item.description,
        extensions: item.sourceMetadata.extensions,
      });

      if (!res.eligibleForImport || res.eligibleCandidates.length === 0) {
        excludedItems.push({
          title: item.title,
          merchantName: item.merchantName,
          price: item.price,
          currency: item.currency,
          rating: item.rating,
          googleProductId: item.externalProductId ?? item.sourceMetadata.googleProductId,
          stage: 'url_resolution',
          classification: res.classification,
          reasons: [res.reason],
          rejectedCandidatesCount: res.rejectedCandidates.length,
        });
        continue;
      }

      const verifiedOffers: PreviewOfferCandidate[] = [];
      const postReasons: string[] = [];

      for (const candidate of res.eligibleCandidates) {
        const rejectionReason = this.evaluateSellerCandidateFilters(candidate, merchantBySlug, {
          allowedMerchantSlugs,
          currencyFilter,
          minPrice,
          maxPrice,
        });

        if (rejectionReason) {
          postReasons.push(`${candidate.merchantSlug ?? candidate.merchantName ?? 'seller'}: ${rejectionReason}`);
          rejectedCandidatesCount += 1;
          continue;
        }

        const merchant = merchantBySlug.get(candidate.merchantSlug!)!;
        const canonicalIdentity = candidate.canonicalIdentity!;
        const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
          merchantId: merchant.id,
          merchantSlug: merchant.slug,
          canonicalIdentity,
          rawUrl: candidate.resolvedUrl!,
        });

        let discoveredProductHint: PreviewOfferCandidate['discoveredProductHint'] = null;
        if (candidate.googleProductId) {
          const existingDiscovered = await this.discoveredProductRepo.findByExternalId(
            merchant.id,
            candidate.googleProductId
          );
          if (existingDiscovered) {
            discoveredProductHint = {
              id: existingDiscovered.id,
              externalId: existingDiscovered.externalId,
              imported: Boolean(existingDiscovered.imported),
              importedProductId: existingDiscovered.importedProductId ?? null,
            };
          }
        }

        verifiedOffers.push({
          merchantId: merchant.id,
          merchantSlug: merchant.slug,
          merchantName: merchant.name,
          resolvedUrl: candidate.resolvedUrl!,
          canonicalUrl: canonicalIdentity.canonicalUrl,
          canonicalKey: canonicalIdentity.canonicalKey!,
          extractedIdentifier: canonicalIdentity.extractedIdentifier,
          sellingPrice: candidate.price!,
          originalPrice: candidate.originalPrice,
          currency: candidate.currency,
          resolutionSource: candidate.resolutionSource,
          googleProductId: candidate.googleProductId,
          immersiveProductToken: candidate.immersiveProductToken,
          previewAction: duplicateOffer ? 'SKIP_EXISTING_DUPLICATE_OFFER' : 'WOULD_CREATE_OFFER',
          duplicateOffer: duplicateOffer
            ? {
                id: duplicateOffer.id,
                productId: duplicateOffer.productId,
                originalUrl: duplicateOffer.originalUrl,
                status: duplicateOffer.status,
              }
            : null,
          discoveredProductHint,
          sourceMetadata: candidate.sourceMetadata,
        });
      }

      if (verifiedOffers.length === 0) {
        excludedItems.push({
          title: item.title,
          merchantName: item.merchantName,
          price: item.price,
          currency: item.currency,
          rating: item.rating,
          googleProductId: item.externalProductId ?? item.sourceMetadata.googleProductId,
          stage: 'post_resolution_filter',
          classification: res.classification,
          reasons: postReasons.length > 0 ? postReasons : [res.reason],
          rejectedCandidatesCount: res.rejectedCandidates.length + res.eligibleCandidates.length,
        });
        continue;
      }

      resolvedWrappers.push({
        resolution: res,
        item,
        attributes: attrs,
        verifiedOffers,
        rejectedReasons: postReasons,
        rejectedCount: res.rejectedCandidates.length,
      });
    }

    const excludedAfterResolutionCount = excludedItems.length - excludedBeforeResolutionCount;

    // 5. Conservative Within-Batch Product Grouping
    const groupBuilders = this.groupResolvedItemsConservatively(resolvedWrappers);

    // 6. Read-only Existing Catalog Product Matching (initial category slice + bounded targeted token lookups)
    const { items: categoryCatalogProducts, total: categoryProductsTotal } =
      await this.productRepo.findMany({
        categoryId: activeCategory.id,
        page: 1,
        limit: SERPAPI_DISCOVERY_LIMITS.CATEGORY_INITIAL_POOL_LIMIT,
      });

    const catalogSearchState = {
      queriesIssued: 0,
      maxQueries: SERPAPI_DISCOVERY_LIMITS.MAX_CATALOG_TARGETED_QUERIES_PER_RUN,
      cache: new Map<string, any[]>(),
      inspectedProductIds: new Set<string>(categoryCatalogProducts.map((p: any) => p.id)),
      categoryProductsTotal,
      initialPoolCount: categoryCatalogProducts.length,
      needsTargetedLookup: categoryProductsTotal > categoryCatalogProducts.length,
    };

    const allGroups: SerpApiDiscoveryPreviewProductGroup[] = [];
    for (const builder of groupBuilders) {
      const evaluatedGroup = await this.evaluateCatalogProductMatch(
        builder,
        activeCategory,
        categoryCatalogProducts,
        catalogSearchState
      );
      allGroups.push(evaluatedGroup);
    }

    const truncatedByMaxProductsCount = Math.max(0, allGroups.length - maxProducts);
    const groups = allGroups.slice(0, maxProducts);

    // 7. Compute Summary Statistics strictly from preview groups & batch telemetry
    let newProductGroupCount = 0;
    let existingProductMatchCount = 0;
    let manualReviewRequiredCount = 0;
    let totalCandidateOffersCount = 0;
    let newEligibleOffersCount = 0;
    let duplicateExistingOffersCount = 0;

    for (const g of groups) {
      if (g.grouping.requiresManualReview) {
        manualReviewRequiredCount += 1;
      } else if (g.grouping.matchedCatalogProduct) {
        existingProductMatchCount += 1;
      } else {
        newProductGroupCount += 1;
      }

      totalCandidateOffersCount += g.offersSummary.totalVerifiedCandidates;
      newEligibleOffersCount += g.offersSummary.newEligibleOffersCount;
      duplicateExistingOffersCount += g.offersSummary.duplicateExistingOffersCount;
    }

    logger.info(
      {
        provider: 'serpapi',
        action: 'previewDiscovery',
        query,
        categorySlug: activeCategory.slug,
        searchRequestsIssued: searchExecution.searchRequestsIssued,
        lookupRequestsIssued: resolutionBatch.summary.lookupRequestsIssued,
        groupedProductCount: groups.length,
        newEligibleOffersCount,
        duplicateExistingOffersCount,
      },
      'Completed read-only SerpAPI discovery preview'
    );

    return {
      dryRun: true,
      databaseWritesPerformed: false,
      query,
      category: {
        id: activeCategory.id,
        name: activeCategory.name,
        slug: activeCategory.slug,
      },
      filtersApplied: {
        gl,
        hl,
        location,
        currency: currencyFilter,
        minPrice,
        maxPrice,
        minRating,
        allowedMerchants: allowedMerchantSlugs ? Array.from(allowedMerchantSlugs) : null,
        maxProducts,
      },
      budget: {
        maxSearchRequests,
        searchRequestsIssued: searchExecution.searchRequestsIssued,
        maxProductLookups,
        lookupRequestsIssued: resolutionBatch.summary.lookupRequestsIssued,
        lookupRequestsDeduplicated: resolutionBatch.summary.lookupRequestsDeduplicated,
        lookupRequestsSkippedBudget: resolutionBatch.summary.lookupRequestsSkippedBudget,
        lookupRequestsSkippedRateLimit: resolutionBatch.summary.lookupRequestsSkippedRateLimit,
        rateLimited:
          searchExecution.rateLimited || resolutionBatch.summary.rateLimited,
        paginationStoppedReason: searchExecution.paginationStoppedReason,
        nextPageToken: searchExecution.nextPageToken,
      },
      cache: {
        hit: false,
        keyVersion: SERPAPI_PREVIEW_CACHE_VERSION,
        ttlSeconds,
        cachedAt: new Date().toISOString(),
        ageSeconds: 0,
      },
      summary: {
        rawSearchResultsCount: searchExecution.rawResultsCount,
        skippedMalformedCount: searchExecution.skippedMalformedCount,
        excludedBeforeResolutionCount,
        excludedAfterResolutionCount,
        groupedProductCount: groups.length,
        truncatedByMaxProductsCount,
        newProductGroupCount,
        existingProductMatchCount,
        manualReviewRequiredCount,
        totalCandidateOffersCount,
        newEligibleOffersCount,
        duplicateExistingOffersCount,
        rejectedCandidatesCount,
        countsByUrlClassification: resolutionBatch.summary.countsByClassification,
        catalogLookup: {
          categoryProductsTotal: catalogSearchState.categoryProductsTotal,
          initialPoolCount: catalogSearchState.initialPoolCount,
          targetedSearchQueriesIssued: catalogSearchState.queriesIssued,
          distinctCatalogProductsInspected: catalogSearchState.inspectedProductIds.size,
          incompleteCatalogCoverage:
            catalogSearchState.categoryProductsTotal >
            catalogSearchState.inspectedProductIds.size,
        },
      },
      products: groups,
      excludedItems,
    };
  }

  private async resolveValidatedCategory(categoryId?: string, category?: string) {
    const cleanId = cleanSerpApiString(categoryId);
    const cleanCat = cleanSerpApiString(category);

    if (!cleanId && !cleanCat) {
      throw AppError.badRequest('Either categoryId or category is required');
    }

    if (cleanId) {
      const found = await this.categoryRepo.findById(cleanId);
      if (!found || found.isActive === false) {
        throw AppError.badRequest(`Active category not found for categoryId "${cleanId}"`);
      }
      if (cleanCat) {
        const activeCategories = await this.categoryRepo.findAll();
        const resolvedByName = resolveActiveCategory(activeCategories, cleanCat);
        if (!resolvedByName || resolvedByName.id !== found.id) {
          throw AppError.badRequest(
            'Provided categoryId and category do not resolve to the same active category'
          );
        }
      }
      return found;
    }

    const activeCategories = await this.categoryRepo.findAll();
    const resolved = resolveActiveCategory(activeCategories, cleanCat);
    if (!resolved) {
      throw AppError.badRequest(`Active category not found for "${cleanCat}"`);
    }
    return resolved;
  }

  private resolveAllowedMerchants(
    allowedMerchants: string[] | undefined,
    merchantBySlug: Map<string, { id: string; slug: string; name: string }>
  ): Set<string> | null {
    if (!allowedMerchants || allowedMerchants.length === 0) {
      return null;
    }

    const slugs = new Set<string>();
    for (const rawMerchant of allowedMerchants) {
      const cleaned = cleanSerpApiString(rawMerchant);
      if (!cleaned) continue;

      const resolvedSlug =
        resolveKnownMerchantSlug({ merchantName: cleaned }) ?? cleaned.toLowerCase();
      if (!merchantBySlug.has(resolvedSlug)) {
        throw AppError.badRequest(
          `Allowed merchant "${cleaned}" is unsupported or inactive in the database`
        );
      }
      slugs.add(resolvedSlug);
    }

    return slugs.size > 0 ? slugs : null;
  }

  private async executeBoundedSearch(params: {
    query: string;
    gl: string;
    hl: string;
    location: string | null;
    num?: number;
    start?: number;
    pageToken?: string;
    minPrice?: number;
    maxPrice?: number;
    maxSearchRequests: number;
    signal?: AbortSignal;
    assertLockHeld?: () => void;
    onBeforeHttpRequest?: () => void;
  }) {
    let searchRequestsIssued = 0;
    let skippedMalformedCount = 0;
    let rawResultsCount = 0;
    const allItems: NormalizedSerpApiProduct[] = [];
    let currentPageToken = params.pageToken;
    let currentStart = params.start;
    let rateLimited = false;
    let nextPageToken: string | null = null;
    let paginationStoppedReason: SerpApiDiscoveryPreviewResponse['budget']['paginationStoppedReason'] =
      'completed';

    while (searchRequestsIssued < params.maxSearchRequests) {
      params.assertLockHeld?.();
      let rawResponse;
      try {
        rawResponse = await this.client.searchGoogleShopping(
          {
            q: params.query,
            gl: params.gl,
            hl: params.hl,
            location: params.location ?? undefined,
            num: params.num,
            start: currentStart,
            pageToken: currentPageToken,
          },
          {
            signal: params.signal,
            onBeforeHttpRequest: params.onBeforeHttpRequest,
          }
        );
      } catch (err: any) {
        if (searchRequestsIssued > 0 && err instanceof AppError && err.statusCode === 429) {
          rateLimited = true;
          paginationStoppedReason = 'rate_limited';
          nextPageToken = null;
          break;
        }
        throw err;
      }

      searchRequestsIssued += 1;
      const normalized = normalizeGoogleShoppingResponse(rawResponse);
      rawResultsCount += normalized.searchMetadata.totalResultsReturned;
      skippedMalformedCount += normalized.skippedMalformedCount;
      allItems.push(...normalized.items);

      if (normalized.items.length === 0) {
        paginationStoppedReason = 'empty_results';
        nextPageToken = null;
        break;
      }

      const candidateNextToken = cleanSerpApiString(normalized.searchMetadata.nextPageToken);
      if (!candidateNextToken) {
        paginationStoppedReason = 'no_next_page';
        nextPageToken = null;
        break;
      }

      if (searchRequestsIssued >= params.maxSearchRequests) {
        paginationStoppedReason = 'search_budget_exhausted';
        nextPageToken = candidateNextToken;
        break;
      }

      currentPageToken = candidateNextToken;
      currentStart = undefined;
    }

    return {
      searchRequestsIssued,
      rawResultsCount,
      skippedMalformedCount,
      items: allItems,
      rateLimited,
      paginationStoppedReason,
      nextPageToken,
    };
  }

  private evaluatePreResolutionFilters(
    item: NormalizedSerpApiProduct,
    filters: {
      currencyFilter: string | null;
      minPrice: number | null;
      maxPrice: number | null;
      minRating: number | null;
      allowedMerchantSlugs: Set<string> | null;
    }
  ): string[] {
    const reasons: string[] = [];

    if (!cleanSerpApiString(item.title)) {
      reasons.push('Missing product title');
    }

    if (filters.minRating !== null) {
      if (item.rating === null) {
        reasons.push(`Missing rating required for minRating (${filters.minRating}) filter`);
      } else if (item.rating < filters.minRating) {
        reasons.push(`Rating ${item.rating} is below minRating (${filters.minRating})`);
      }
    }

    if (item.currency !== null && !SUPPORTED_SERPAPI_CURRENCIES.has(item.currency.toUpperCase())) {
      reasons.push(
        `Unsupported currency "${item.currency}": Asli Cart currently supports INR only (no silent currency conversion)`
      );
    } else if (filters.currencyFilter) {
      if (item.currency === null) {
        reasons.push(`Missing currency required for currency (${filters.currencyFilter}) filter`);
      } else if (item.currency.toUpperCase() !== filters.currencyFilter) {
        reasons.push(
          `Currency "${item.currency}" does not match required "${filters.currencyFilter}"`
        );
      }
    }

    if (filters.minPrice !== null || filters.maxPrice !== null) {
      if (item.price === null) {
        reasons.push('Missing price required for price range filter');
      } else {
        if (filters.minPrice !== null && item.price < filters.minPrice) {
          reasons.push(`Price ${item.price} is below minPrice (${filters.minPrice})`);
        }
        if (filters.maxPrice !== null && item.price > filters.maxPrice) {
          reasons.push(`Price ${item.price} exceeds maxPrice (${filters.maxPrice})`);
        }
      }
    }

    // If item carries a direct non-Google merchant URL or merchant identity, check allowedMerchants early
    const candidateUrl = item.productUrl ?? item.sourceMetadata.productLink;
    const isGoogleWrapper = Boolean(
      candidateUrl && /^https?:\/\/(?:[a-z0-9-]+\.)*google\.[a-z.]+/i.test(candidateUrl)
    );
    const hasGoogleRef = Boolean(
      isGoogleWrapper ||
        item.sourceMetadata.immersiveProductToken ||
        item.externalProductId ||
        item.sourceMetadata.googleProductId
    );
    if (filters.allowedMerchantSlugs && !hasGoogleRef) {
      const directSlug = resolveKnownMerchantSlug({
        merchantName: item.merchantName,
        productUrl: candidateUrl,
      });
      if (!directSlug || !filters.allowedMerchantSlugs.has(directSlug)) {
        reasons.push(
          `Direct merchant "${item.merchantName ?? 'unknown'}" is excluded by allowedMerchants filter`
        );
      }
    }

    return reasons;
  }

  private evaluateSellerCandidateFilters(
    candidate: SerpApiResolvedSellerCandidate,
    merchantBySlug: Map<string, { id: string; slug: string; name: string }>,
    filters: {
      allowedMerchantSlugs: Set<string> | null;
      currencyFilter: string | null;
      minPrice: number | null;
      maxPrice: number | null;
    }
  ): string | null {
    if (!candidate.merchantSlug || !merchantBySlug.has(candidate.merchantSlug)) {
      return `Merchant "${candidate.merchantSlug ?? candidate.merchantName ?? 'unknown'}" is not active in database`;
    }

    if (filters.allowedMerchantSlugs && !filters.allowedMerchantSlugs.has(candidate.merchantSlug)) {
      return `Merchant "${candidate.merchantSlug}" excluded by allowedMerchants filter`;
    }

    if (!candidate.canonicalIdentity?.isConfirmedProductUrl || !candidate.canonicalIdentity.canonicalKey) {
      return 'URL lacks a confirmed canonical merchant identity';
    }

    if (candidate.price === null || !Number.isFinite(candidate.price) || candidate.price <= 0) {
      return 'Missing valid positive selling price';
    }

    if (filters.minPrice !== null && candidate.price < filters.minPrice) {
      return `Seller price ${candidate.price} is below minPrice (${filters.minPrice})`;
    }

    if (filters.maxPrice !== null && candidate.price > filters.maxPrice) {
      return `Seller price ${candidate.price} exceeds maxPrice (${filters.maxPrice})`;
    }

    if (
      candidate.currency !== null &&
      !SUPPORTED_SERPAPI_CURRENCIES.has(candidate.currency.toUpperCase())
    ) {
      return `Unsupported seller currency "${candidate.currency}": Asli Cart currently supports INR only (no silent currency conversion)`;
    }

    if (filters.currencyFilter) {
      if (!candidate.currency) {
        return `Missing seller currency required for currency (${filters.currencyFilter}) filter`;
      }
      if (candidate.currency.toUpperCase() !== filters.currencyFilter) {
        return `Seller currency "${candidate.currency}" does not match "${filters.currencyFilter}"`;
      }
    }

    return null;
  }

  private buildTargetedCatalogSearchTerms(title: string): string[] {
    const cleaned = title
      .replace(/\b\d{1,4}\s*(?:gb|tb)\s*(?:ram|rom|storage|ssd|hdd)?\b/gi, ' ')
      .replace(/\b(?:uk|us|eu|ind)\s*[-]?\s*\d{1,2}(?:\.\d)?\b/gi, ' ')
      .replace(/\bsize\s*[:-]?\s*(?:xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl|\d{2})\b/gi, ' ')
      .replace(/\b(?:xxxs|xxs|xs|xxxl|xxl|2xl|3xl|4xl|5xl|xl)\b/gi, ' ');

    const tokens = normalizeText(cleaned)
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    if (tokens.length === 0) return [];

    const terms: string[] = [];
    const seen = new Set<string>();
    const pushTerm = (term: string) => {
      const norm = term.trim().toLowerCase();
      if (norm.length >= 3 && !seen.has(norm)) {
        seen.add(norm);
        terms.push(norm);
      }
    };

    // 1. Core multi-word phrase (up to 3 leading non-variant tokens)
    if (tokens.length >= 2) {
      pushTerm(tokens.slice(0, Math.min(3, tokens.length)).join(' '));
    } else {
      pushTerm(tokens[0]);
    }

    // 2. Distinctive model/anchor token (e.g. alphanumeric SKU/model code or longest word >= 4 chars)
    const modelLikeToken = tokens.find((t) => /[a-z]/i.test(t) && /\d/.test(t) && t.length >= 3);
    if (modelLikeToken) {
      pushTerm(modelLikeToken);
    } else if (tokens.length >= 2) {
      pushTerm(tokens.slice(0, 2).join(' '));
    }

    return terms.slice(0, 2);
  }

  private groupResolvedItemsConservatively(wrappers: ResolvedOfferWrapper[]): InternalGroupBuilder[] {
    const groups: InternalGroupBuilder[] = [];

    for (const wrapper of wrappers) {
      const title = cleanSerpApiString(wrapper.item.title) ?? 'Untitled Product';
      const normalizedTitle = normalizeText(title);
      const gpId =
        wrapper.item.externalProductId ?? wrapper.item.sourceMetadata.googleProductId ?? null;

      let matchedGroup: InternalGroupBuilder | null = null;
      let matchReason: string | null = null;

      for (const existingGroup of groups) {
        // Never merge if incoming item conflicts on variants, GTIN, or brand with the accumulated group OR any existing member
        if (
          hasVariantAttributeConflict(existingGroup.attributes, wrapper.attributes) ||
          existingGroup.memberAttributes.some((memberAttrs) =>
            hasVariantAttributeConflict(memberAttrs, wrapper.attributes)
          )
        ) {
          continue;
        }

        // 1. Exact explicit GTIN match + non-conflicting variant attributes across all members
        const hasGtinMatch =
          Boolean(wrapper.attributes.gtin) &&
          (existingGroup.attributes.gtin === wrapper.attributes.gtin ||
            existingGroup.memberAttributes.some((m) => m.gtin === wrapper.attributes.gtin));
        if (hasGtinMatch) {
          matchedGroup = existingGroup;
          matchReason = `Grouped by identical GTIN (${wrapper.attributes.gtin}) with compatible variants`;
          break;
        }

        // 2. Same Google Product ID within batch + non-conflicting title/model/variant attributes across all members
        if (gpId && existingGroup.googleProductIds.has(gpId)) {
          matchedGroup = existingGroup;
          matchReason = `Grouped by identical Google Product ID (${gpId}) with compatible variants`;
          break;
        }

        // 3. Exact normalized title + corroborated brand + symmetric explicit variant attributes
        const existingNormalizedTitle = normalizeText(existingGroup.primaryItem.title);
        if (
          normalizedTitle &&
          existingNormalizedTitle === normalizedTitle &&
          Boolean(wrapper.attributes.brand && existingGroup.attributes.brand) &&
          countCorroboratingAttributes(wrapper.attributes) >= 2 &&
          !hasAsymmetricVariantSpecification(existingGroup.attributes, wrapper.attributes)
        ) {
          matchedGroup = existingGroup;
          matchReason =
            'Grouped by identical normalized title with matching brand and consistent variant attributes';
          break;
        }
      }

      if (!matchedGroup) {
        const groupKey = gpId
          ? `gp:${gpId}:${groups.length + 1}`
          : `item:${slugifyProductTitle(title)}:${groups.length + 1}`;
        matchedGroup = {
          groupKey,
          primaryItem: wrapper.item,
          attributes: { ...wrapper.attributes },
          memberAttributes: [{ ...wrapper.attributes }],
          googleProductIds: new Set(gpId ? [gpId] : []),
          offers: [],
          offerDedupKeys: new Set<string>(),
          matchReasons: new Set<string>(),
          sourceItemsCount: 0,
        };
        if (wrapper.verifiedOffers.length > 1) {
          matchedGroup.matchReasons.add(
            `Aggregated ${wrapper.verifiedOffers.length} verified seller offers from single SerpAPI product resolution`
          );
        }
        groups.push(matchedGroup);
      } else {
        matchedGroup.memberAttributes.push({ ...wrapper.attributes });
        matchedGroup.attributes = mergeCompatibleAttributes(
          matchedGroup.attributes,
          wrapper.attributes
        );
        if (matchReason) {
          matchedGroup.matchReasons.add(matchReason);
        }
      }

      matchedGroup.sourceItemsCount += 1;
      if (gpId) {
        matchedGroup.googleProductIds.add(gpId);
      }

      // Deduplicate identical (merchantId, canonicalKey) offers within the same group
      for (const offer of wrapper.verifiedOffers) {
        const dedupKey = `${offer.merchantId}:${offer.canonicalKey}`;
        if (!matchedGroup.offerDedupKeys.has(dedupKey)) {
          matchedGroup.offerDedupKeys.add(dedupKey);
          matchedGroup.offers.push(offer);
        }
      }
    }

    return groups;
  }

  private async evaluateCatalogProductMatch(
    builder: InternalGroupBuilder,
    category: { id: string; name: string; slug: string },
    categoryCatalogProducts: any[],
    catalogSearchState: {
      queriesIssued: number;
      maxQueries: number;
      cache: Map<string, any[]>;
      inspectedProductIds: Set<string>;
      categoryProductsTotal: number;
      initialPoolCount: number;
      needsTargetedLookup: boolean;
    }
  ): Promise<SerpApiDiscoveryPreviewProductGroup> {
    const title = cleanSerpApiString(builder.primaryItem.title) ?? 'Untitled Product';
    const slug = slugifyProductTitle(title);
    const attrs = builder.attributes;
    const specsRecord = buildAttributesRecord(attrs);

    // Ensure direct slug check is included even if category list exceeded initial pool limit
    const slugMatch = await this.productRepo.findBySlug(slug);
    const candidatePoolMap = new Map<string, any>();
    for (const p of categoryCatalogProducts) {
      candidatePoolMap.set(p.id, p);
      catalogSearchState.inspectedProductIds.add(p.id);
    }
    if (slugMatch && slugMatch.categoryId === category.id) {
      candidatePoolMap.set(slugMatch.id, slugMatch);
      catalogSearchState.inspectedProductIds.add(slugMatch.id);
    }

    // Targeted bounded token-based lookups when category exceeds the initial 50-record slice
    let targetedLookupHitLimit = false;
    if (catalogSearchState.needsTargetedLookup) {
      const searchTerms = this.buildTargetedCatalogSearchTerms(title);
      for (const term of searchTerms) {
        const cacheKey = `${category.id}:${term}`;
        let matchedRows = catalogSearchState.cache.get(cacheKey);
        if (!matchedRows) {
          if (catalogSearchState.queriesIssued >= catalogSearchState.maxQueries) {
            targetedLookupHitLimit = true;
            break;
          }
          catalogSearchState.queriesIssued += 1;
          const res = await this.productRepo.findMany({
            categoryId: category.id,
            search: term,
            page: 1,
            limit: SERPAPI_DISCOVERY_LIMITS.CATALOG_TARGETED_SEARCH_LIMIT,
          });
          matchedRows = res.items;
          catalogSearchState.cache.set(cacheKey, matchedRows);
        }
        for (const p of matchedRows) {
          candidatePoolMap.set(p.id, p);
          catalogSearchState.inspectedProductIds.add(p.id);
        }
      }
    }

    // Read-only corroboration from existing active offers pointing to known products
    const duplicateOfferProductIds = new Set(
      builder.offers
        .map((o) => o.duplicateOffer?.productId)
        .filter((pid): pid is string => Boolean(pid))
    );

    const exactConfidentMatches: any[] = [];
    const ambiguousCandidates: any[] = [];
    const matchReasons = new Set<string>(builder.matchReasons);
    let corroboratedBrandFromCatalog: string | null = attrs.brand;

    for (const catalogProduct of candidatePoolMap.values()) {
      const catalogAttrs = extractAttributesFromCatalogProduct(catalogProduct);
      const variantConflict =
        hasVariantAttributeConflict(attrs, catalogAttrs) ||
        builder.memberAttributes.some((memberAttrs) =>
          hasVariantAttributeConflict(memberAttrs, catalogAttrs)
        );

      if (variantConflict) {
        continue;
      }

      // Optional P2: corroborate unlisted brands only when DB catalog brand matches whole-word token in incoming title
      const catalogBrandAppearsInTitle =
        Boolean(catalogProduct.brand) &&
        !attrs.brand &&
        containsWholeWord(title, String(catalogProduct.brand));
      const effectiveIncomingBrand =
        attrs.brand ??
        (catalogBrandAppearsInTitle ? normalizeText(String(catalogProduct.brand)) : null);

      if (
        isConfidentProductMatch(
          {
            name: catalogProduct.name,
            categoryId: catalogProduct.categoryId,
            brand: catalogProduct.brand,
            specifications: catalogProduct.specifications ?? buildAttributesRecord(catalogAttrs),
          },
          {
            title,
            categoryId: category.id,
            brand: effectiveIncomingBrand,
            specifications: specsRecord,
          }
        )
      ) {
        const hasCorroboration =
          (effectiveIncomingBrand !== null &&
            normalizeText(catalogProduct.brand) === effectiveIncomingBrand) ||
          (attrs.gtin !== null && attrs.gtin === catalogAttrs.gtin) ||
          duplicateOfferProductIds.has(catalogProduct.id) ||
          (!hasAsymmetricVariantSpecification(attrs, catalogAttrs) &&
            countCorroboratingAttributes(attrs) >= 2);

        if (hasCorroboration) {
          if (!corroboratedBrandFromCatalog && catalogBrandAppearsInTitle) {
            corroboratedBrandFromCatalog = effectiveIncomingBrand;
          }
          exactConfidentMatches.push(catalogProduct);
        } else {
          ambiguousCandidates.push(catalogProduct);
        }
        continue;
      }

      // Near title match or asymmetric variants in the same category -> never auto-merge
      const normalizedIncoming = normalizeText(title);
      const normalizedCatalog = normalizeText(catalogProduct.name);
      const stripVariantTail = (text: string) =>
        normalizeText(
          text
            .replace(/\b\d{1,4}\s*(?:gb|tb)\s*(?:ram|rom|storage|ssd|hdd)?\b/gi, ' ')
            .replace(/\b(?:uk|us|eu|ind)\s*[-]?\s*\d{1,2}(?:\.\d)?\b/gi, ' ')
            .replace(
              /\b(?:size|waist)\s*[:-]?\s*(?:xxxs|xxs|xs|s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|5xl|\d{2})\b/gi,
              ' '
            )
            .replace(/\b(?:xxxs|xxs|xs|xxxl|xxl|2xl|3xl|4xl|5xl|xl)\b/gi, ' ')
            .replace(
              /\b(?:black|white|blue|red|green|silver|gold|gr(?:ay|ey)|pink|purple|titanium|midnight|starlight|ultramarine|graphite|obsidian|porcelain)\b/gi,
              ' '
            )
        );
      const jaccard = Math.max(
        computeTokenJaccard(normalizedIncoming, normalizedCatalog),
        computeTokenJaccard(
          stripVariantTail(normalizedIncoming),
          stripVariantTail(normalizedCatalog)
        )
      );
      const brandCompatible =
        !effectiveIncomingBrand ||
        !catalogAttrs.brand ||
        effectiveIncomingBrand === catalogAttrs.brand;

      const leftNums: string[] = normalizedIncoming.match(/\b\d+\b/g) ?? [];
      const rightNums: string[] = normalizedCatalog.match(/\b\d+\b/g) ?? [];
      const conflictingSeriesNumbers =
        leftNums.length > 0 &&
        rightNums.length > 0 &&
        leftNums.some((n) => !rightNums.includes(n)) &&
        rightNums.some((n) => !leftNums.includes(n));

      if (
        brandCompatible &&
        !conflictingSeriesNumbers &&
        (normalizedIncoming === normalizedCatalog || jaccard >= 0.72)
      ) {
        ambiguousCandidates.push(catalogProduct);
      }
    }

    let confidence: GroupingConfidence = 'NEW_PRODUCT';
    let requiresManualReview = false;
    let matchedCatalogProduct: CatalogProductMatchSummary | null = null;
    let candidateDuplicateCatalogProducts: CatalogProductMatchSummary[] = [];

    const toSummary = (p: any): CatalogProductMatchSummary => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      brand: p.brand ?? null,
      status: p.status,
    });

    if (exactConfidentMatches.length === 1 && ambiguousCandidates.length === 0) {
      const matched = exactConfidentMatches[0];
      confidence = 'HIGH';
      requiresManualReview = false;
      matchedCatalogProduct = toSummary(matched);
      matchReasons.add(
        `Matched existing catalog product "${matched.name}" (${matched.id}) via normalized title, category, brand/variant corroboration`
      );
    } else if (exactConfidentMatches.length > 1 || ambiguousCandidates.length > 0) {
      confidence = 'MEDIUM_AMBIGUOUS';
      requiresManualReview = true;
      candidateDuplicateCatalogProducts = [...exactConfidentMatches, ...ambiguousCandidates].map(
        toSummary
      );
      if (exactConfidentMatches.length > 1) {
        matchReasons.add(
          `Found ${exactConfidentMatches.length} competing catalog product matches; manual review required`
        );
      } else {
        matchReasons.add(
          'Similar catalog product exists in category without sufficient identifier/variant certainty; manual review required instead of auto-merging'
        );
      }
    } else if (duplicateOfferProductIds.size > 0) {
      // Offer URL already exists on a different catalog product not matched confidently above
      const existingIds = Array.from(duplicateOfferProductIds);
      const linkedProducts: CatalogProductMatchSummary[] = [];
      for (const pid of existingIds) {
        const linked = await this.productRepo.findById(pid);
        if (linked) linkedProducts.push(toSummary(linked));
      }
      if (linkedProducts.length > 0) {
        confidence = 'MEDIUM_AMBIGUOUS';
        requiresManualReview = true;
        candidateDuplicateCatalogProducts = linkedProducts;
        matchReasons.add(
          'Existing active offer canonical key already links to another catalog product; manual review required'
        );
      }
    } else {
      confidence = 'NEW_PRODUCT';
      requiresManualReview = false;
      if (catalogSearchState.categoryProductsTotal > catalogSearchState.inspectedProductIds.size) {
        matchReasons.add(
          `No match found across initial ${catalogSearchState.initialPoolCount} products and ${targetedLookupHitLimit ? 'budget-capped' : 'bounded'} token queries (category has ${catalogSearchState.categoryProductsTotal} total products; verify before creating new Product)`
        );
      } else {
        matchReasons.add('No conflicting or matching catalog product found; would create new Product');
      }
    }

    const finalAttributes: ExtractedProductAttributes =
      corroboratedBrandFromCatalog && !attrs.brand
        ? { ...attrs, brand: corroboratedBrandFromCatalog }
        : attrs;

    const newEligibleOffersCount = builder.offers.filter(
      (o) => o.previewAction === 'WOULD_CREATE_OFFER'
    ).length;
    const duplicateExistingOffersCount = builder.offers.length - newEligibleOffersCount;

    let previewAction: PreviewProductAction;
    if (requiresManualReview) {
      previewAction = 'MANUAL_REVIEW_REQUIRED';
    } else if (newEligibleOffersCount === 0) {
      previewAction = 'NO_NEW_OFFERS';
    } else if (matchedCatalogProduct) {
      previewAction = 'ATTACH_TO_EXISTING_PRODUCT';
    } else {
      previewAction = 'CREATE_NEW_PRODUCT';
    }

    const prices = builder.offers.map((o) => o.sellingPrice);
    const merchantSlugs = Array.from(new Set(builder.offers.map((o) => o.merchantSlug)));

    const mainImage =
      builder.primaryItem.hasValidImageUrl && builder.primaryItem.imageUrl
        ? builder.primaryItem.imageUrl
        : null;
    const hasValidMainImage = mainImage !== null;
    const imageValidationReason = hasValidMainImage
      ? null
      : builder.primaryItem.validationIssues.includes('invalid_image_url')
        ? 'Product image URL failed strict HTTPS / placeholder validation'
        : 'Product image URL is missing';

    if (!hasValidMainImage && !matchedCatalogProduct) {
      matchReasons.add(
        `Missing valid HTTPS product image (${imageValidationReason}; required before importing a new Product)`
      );
    }

    return {
      groupKey: builder.groupKey,
      proposedProduct: {
        name: title,
        slug,
        brand: finalAttributes.brand,
        categoryId: category.id,
        mainImage,
        hasValidMainImage,
        imageValidationReason,
        extractedAttributes: finalAttributes,
        googleProductIds: Array.from(builder.googleProductIds),
      },
      grouping: {
        confidence,
        requiresManualReview,
        previewAction,
        matchReasons: Array.from(matchReasons),
        matchedCatalogProduct,
        candidateDuplicateCatalogProducts,
      },
      offers: builder.offers,
      offersSummary: {
        totalVerifiedCandidates: builder.offers.length,
        newEligibleOffersCount,
        duplicateExistingOffersCount,
        merchantSlugs,
        lowestPrice: prices.length > 0 ? Math.min(...prices) : null,
        highestPrice: prices.length > 0 ? Math.max(...prices) : null,
      },
      sourceItemsCount: builder.sourceItemsCount,
    };
  }

  private isUniqueConstraintError(err: unknown): boolean {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return true;
    }
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    );
  }

  /**
   * Phase 2B — Imports a single explicitly selected merchant offer from SerpAPI discovery into
   * either an existing Product or a newly created DRAFT Product inside a single Prisma transaction.
   *
   * - Never guesses sellers or auto-publishes records (new Product and Offer start in DRAFT).
   * - Reuses merchant canonical identity, distributed locks, and partial unique index duplicate guard.
   * - Executes external Cuelinks conversion outside DB transactions and preserves originalUrl on failure.
   */
  public async importDiscovery(
    rawRequest: SerpApiDiscoveryImportRequest,
    actorId: string
  ): Promise<SerpApiDiscoveryImportResult> {
    if (!actorId || !actorId.trim()) {
      throw AppError.unauthorized('Authenticated actor ID is required for SerpAPI import');
    }

    const parsed = serpapiDiscoveryImportSchema.safeParse(rawRequest);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      throw AppError.badRequest(
        `SerpAPI import validation failed: ${firstIssue?.message || 'Invalid import payload'}`
      );
    }

    const input = parsed.data;
    const { mode, existingProductId, product: newProductInput, selectedOffer } = input;

    // 1. Verify selected Merchant explicitly exists & is active (never guess sellers)
    const merchant = await this.merchantRepo.findById(selectedOffer.merchantId, this.db);
    if (!merchant || !merchant.isActive) {
      throw AppError.badRequest(
        `Selected merchant "${selectedOffer.merchantId}" does not exist or is inactive`
      );
    }

    if (
      selectedOffer.merchantSlug &&
      selectedOffer.merchantSlug.trim().toLowerCase() !== merchant.slug.toLowerCase()
    ) {
      throw AppError.badRequest(
        `Selected merchantSlug "${selectedOffer.merchantSlug}" does not match merchant "${merchant.slug}"`
      );
    }

    // 2. Validate direct merchant product URL & ownership & extract deterministic canonical identity
    const urlValidation = validateDiscoveryMerchantUrl(selectedOffer.resolvedUrl);
    if (!urlValidation.valid) {
      throw AppError.badRequest(`SerpAPI import rejected: ${urlValidation.reason}`);
    }

    const ownershipValidation = validateMerchantUrlOwnership(urlValidation.url, merchant.slug);
    if (!ownershipValidation.valid) {
      throw AppError.badRequest(`SerpAPI import rejected: ${ownershipValidation.reason}`);
    }

    const canonicalIdentity = extractMerchantCanonicalIdentity(urlValidation.url, merchant.slug);
    if (!canonicalIdentity.isConfirmedProductUrl || !canonicalIdentity.canonicalKey) {
      throw AppError.badRequest(
        `SerpAPI import rejected: ${canonicalIdentity.urlClassification === 'NON_PRODUCT_URL'
          ? 'category, search, homepage, or promotional URLs cannot be imported as product offers'
          : 'URL must resolve to a confirmed product page for the selected merchant'
        }`
      );
    }

    // 3. Resolve pricing explicitly (never silently mutate preview pricing without opt-in)
    const effectiveOriginalPrice =
      selectedOffer.originalPrice !== undefined && selectedOffer.originalPrice !== null
        ? selectedOffer.originalPrice
        : selectedOffer.useSellingPriceAsOriginalPrice
          ? selectedOffer.sellingPrice
          : null;

    if (effectiveOriginalPrice === null || selectedOffer.sellingPrice > effectiveOriginalPrice) {
      throw AppError.badRequest(
        'Invalid offer pricing: originalPrice must be provided (>= sellingPrice) or useSellingPriceAsOriginalPrice=true'
      );
    }

    // 4. Validate mode-specific target BEFORE acquiring lock or making Cuelinks HTTP requests
    let preCheckedExistingProduct: any = null;
    let normalizedProductTitle = '';
    if (mode === 'ATTACH_TO_EXISTING_PRODUCT') {
      preCheckedExistingProduct = await this.productRepo.findById(existingProductId!, this.db);
      if (!preCheckedExistingProduct) {
        throw AppError.notFound('Target existing product not found');
      }
      if (preCheckedExistingProduct.status === 'ARCHIVED') {
        throw AppError.badRequest('Cannot attach a new offer to an ARCHIVED product');
      }
    } else {
      const mainImgCheck = validateDiscoveryImageUrl(newProductInput!.mainImage);
      if (!mainImgCheck.valid) {
        throw AppError.badRequest(`SerpAPI import rejected: ${mainImgCheck.reason}`);
      }
      for (const extraImg of newProductInput!.additionalImages ?? []) {
        const extraCheck = validateDiscoveryImageUrl(extraImg);
        if (!extraCheck.valid) {
          throw AppError.badRequest(`SerpAPI import rejected: ${extraCheck.reason}`);
        }
      }

      const category = await this.categoryRepo.findById(newProductInput!.categoryId, this.db);
      if (!category || !category.isActive) {
        throw AppError.badRequest('Specified category does not exist or is inactive');
      }

      normalizedProductTitle = newProductInput!.name.trim().replace(/\s+/g, ' ');
    }

    // 5. Acquire distributed canonical lock to serialize concurrent imports for the same merchant offer
    const canonicalHash = crypto
      .createHash('sha256')
      .update(canonicalIdentity.canonicalKey)
      .digest('hex');
    const lockKey = `offer:canonical:${merchant.id}:${canonicalHash}`;
    const lockResult = await this.lockManager.acquireLock(lockKey, this.IMPORT_LOCK_TTL_SECONDS);

    if (!lockResult.acquired || !lockResult.token) {
      throw AppError.conflict(
        'A concurrent import or catalog update for this merchant product URL is already in progress'
      );
    }

    try {
      // 6. Fast-fail canonical duplicate check before external Cuelinks HTTP call
      const preDuplicate = await this.offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: merchant.id,
        merchantSlug: merchant.slug,
        canonicalIdentity,
        rawUrl: urlValidation.url,
        db: this.db,
      });
      if (preDuplicate) {
        throw AppError.conflict(
          'An active offer with this canonical merchant URL already exists in the catalog'
        );
      }

      // 7. Convert affiliate link externally via existing backend service (never fails import on error)
      const precomputedConversion = await this.offerSvc.resolveAffiliateConversion(
        urlValidation.url,
        {
          subId1: preCheckedExistingProduct?.id,
          subId2: merchant.slug,
        }
      );

      // 8. Renew lock lease right before opening Prisma DB transaction
      const renewed = await this.lockManager.renewLock(
        lockKey,
        lockResult.token,
        this.IMPORT_LOCK_TTL_SECONDS
      );
      if (!renewed) {
        throw AppError.conflict(
          'Import distributed lock expired before database commit; please retry'
        );
      }

      // 9. Persist Product (if new) + Offer (always DRAFT) + PriceHistory + AffiliateLink + AuditLog atomically
      return await this.db.$transaction(async (tx) => {
        const txDuplicate = await this.offerRepo.findDuplicateByCanonicalIdentity({
          merchantId: merchant.id,
          merchantSlug: merchant.slug,
          canonicalIdentity,
          rawUrl: urlValidation.url,
          db: tx,
        });
        if (txDuplicate) {
          throw AppError.conflict(
            'An active offer with this canonical merchant URL already exists in the catalog'
          );
        }

        let targetProduct: any;
        if (mode === 'ATTACH_TO_EXISTING_PRODUCT') {
          targetProduct = await this.productRepo.findById(existingProductId!, tx);
          if (!targetProduct) {
            throw AppError.notFound('Target existing product not found');
          }
          if (targetProduct.status === 'ARCHIVED') {
            throw AppError.badRequest('Cannot attach a new offer to an ARCHIVED product');
          }
        } else {
          const category = await this.categoryRepo.findById(newProductInput!.categoryId, tx);
          if (!category || !category.isActive) {
            throw AppError.badRequest('Specified category does not exist or is inactive');
          }

          const baseSlug =
            slugifyProductTitle(newProductInput!.slug || normalizedProductTitle) ||
            `product-${crypto.randomUUID().slice(0, 8)}`;
          const existingBySlug = await this.productRepo.findBySlug(baseSlug, tx);
          const uniqueSlug = existingBySlug
            ? `${baseSlug}-${crypto.randomUUID().slice(0, 6)}`
            : baseSlug;

          targetProduct = await this.productSvc.createProduct(
            {
              name: normalizedProductTitle,
              slug: uniqueSlug,
              description: newProductInput!.description,
              brand: newProductInput!.brand ?? undefined,
              categoryId: newProductInput!.categoryId,
              mainImage: newProductInput!.mainImage,
              additionalImages: newProductInput!.additionalImages ?? [],
              specifications: newProductInput!.specifications,
            },
            actorId,
            tx
          );
        }

        const createdOffer = await this.offerSvc.createOffer(
          {
            productId: targetProduct.id,
            merchantId: merchant.id,
            title: selectedOffer.title.trim().replace(/\s+/g, ' ').slice(0, 255),
            originalPrice: effectiveOriginalPrice,
            sellingPrice: selectedOffer.sellingPrice,
            currency: 'INR',
            couponCode: selectedOffer.couponCode,
            originalUrl: urlValidation.url,
            availability: selectedOffer.availability ?? 'IN_STOCK',
            priceSource: 'serpapi_discovery',
          },
          actorId,
          {
            db: tx,
            precomputedConversion,
            precomputedIdentity: canonicalIdentity,
            skipCanonicalLock: true,
          }
        );

        await this.auditRepo.create(
          {
            actorUserId: actorId,
            action: 'discovery.serpapi_import',
            moduleName: MODULES.PRODUCT_DISCOVERY,
            entityId: createdOffer.id,
            metadata: {
              mode,
              productId: targetProduct.id,
              offerId: createdOffer.id,
              merchantId: merchant.id,
              merchantSlug: merchant.slug,
              canonicalKey: canonicalIdentity.canonicalKey,
              googleProductId: selectedOffer.googleProductId ?? null,
              resolutionSource: selectedOffer.resolutionSource ?? null,
              originalUrlPreserved: createdOffer.originalUrl,
              affiliateConversionStatus: createdOffer.conversionStatus,
            },
          },
          tx
        );

        logger.info(
          {
            provider: 'serpapi',
            action: 'importDiscovery',
            mode,
            productId: targetProduct.id,
            offerId: createdOffer.id,
            merchantSlug: merchant.slug,
            conversionStatus: createdOffer.conversionStatus,
          },
          'Imported SerpAPI discovery selection into DRAFT catalog state'
        );

        return {
          mode,
          createdNewProduct: mode === 'CREATE_NEW_PRODUCT',
          attachedToExistingProduct: mode === 'ATTACH_TO_EXISTING_PRODUCT',
          product: targetProduct,
          offer: createdOffer,
          canonicalIdentity: {
            canonicalKey: canonicalIdentity.canonicalKey,
            canonicalUrl: canonicalIdentity.canonicalUrl,
            extractedIdentifier: canonicalIdentity.extractedIdentifier,
          },
          affiliateConversion: {
            conversionStatus: createdOffer.conversionStatus,
            isAffiliated: createdOffer.isAffiliated,
            affiliateUrl: createdOffer.affiliateUrl ?? null,
            originalUrlPreserved: createdOffer.originalUrl,
          },
          message:
            mode === 'CREATE_NEW_PRODUCT'
              ? 'New product and merchant offer imported in DRAFT status for approval review'
              : 'Merchant offer imported in DRAFT status and attached to existing product',
        };
      });
    } catch (err: any) {
      if (this.isUniqueConstraintError(err)) {
        throw AppError.conflict(
          'An active offer with this canonical merchant URL already exists in the catalog'
        );
      }
      throw err;
    } finally {
      try {
        await this.lockManager.releaseLock(lockKey, lockResult.token);
      } catch {
        // Safe cleanup: preserve primary transaction error if release fails
      }
    }
  }
}

export const serpApiDiscoveryService = new SerpApiDiscoveryService();
