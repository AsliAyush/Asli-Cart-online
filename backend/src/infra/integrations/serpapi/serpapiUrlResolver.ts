import { AppError } from '../../../utils/appError.js';
import {
  VERIFIED_MERCHANT_DOMAINS,
  isHostnameOwnedByMerchant,
  resolveKnownMerchantSlug,
} from '../../../utils/discoveryValidation.js';
import {
  extractMerchantCanonicalIdentity,
  type MerchantCanonicalIdentity,
} from '../../../utils/merchantCanonicalIdentity.js';
import { logger } from '../../../utils/logger.js';
import {
  SerpApiClient,
  serpApiClient,
  type SerpApiRawProductOffer,
} from './serpapiClient.js';
import {
  cleanSerpApiString,
  parseSerpApiCurrency,
  parseSerpApiPositiveNumber,
  type NormalizedSerpApiProduct,
} from './serpapiNormalizer.js';

export type SerpApiUrlClassification =
  | 'VERIFIED_DIRECT_MERCHANT_URL'
  | 'GOOGLE_SHOPPING_URL'
  | 'SHORTENER_URL'
  | 'INVALID_URL'
  | 'UNSUPPORTED_MERCHANT';

export interface SerpApiUrlClassificationResult {
  classification: SerpApiUrlClassification;
  normalizedUrl: string | null;
  merchantSlug: string | null;
  canonicalIdentity: MerchantCanonicalIdentity | null;
  reason: string;
}

export interface SerpApiResolvedSellerCandidate {
  eligibleForImport: boolean;
  classification: SerpApiUrlClassification;
  merchantSlug: string | null;
  merchantName: string | null;
  resolvedUrl: string | null;
  canonicalIdentity: MerchantCanonicalIdentity | null;
  price: number | null;
  originalPrice: number | null;
  currency: string | null;
  googleProductId: string | null;
  immersiveProductToken: string | null;
  resolutionSource:
  | 'direct_search_result'
  | 'google_product_api'
  | 'google_immersive_product_api';
  reason: string;
  sourceMetadata: {
    rawSellerName: string | null;
    rawOfferUrl: string | null;
    rawPriceText: string | null;
    rawOldPriceText: string | null;
    buyingOptions: string[];
    tag: string | null;
    logoUrl: string | null;
    thumbnailUrl: string | null;
  };
}

export interface SerpApiProductUrlResolution {
  item: NormalizedSerpApiProduct;
  classification: SerpApiUrlClassification;
  eligibleForImport: boolean;
  /**
   * Populated ONLY when a single unambiguous verified candidate exists (`eligibleCandidates.length === 1`).
   * Remains `null` when multiple verified sellers exist so no single seller is assumed best/cheapest.
   */
  resolvedMerchantSlug: string | null;
  resolvedUrl: string | null;
  canonicalIdentity: MerchantCanonicalIdentity | null;
  eligibleCandidates: SerpApiResolvedSellerCandidate[];
  rejectedCandidates: SerpApiResolvedSellerCandidate[];
  resolutionSource:
  | 'direct_search_result'
  | 'google_product_api'
  | 'google_immersive_product_api'
  | 'none';
  lookupPerformed: boolean;
  lookupDeduplicated: boolean;
  lookupErrorStatus: number | null;
  lookupSkippedReason?: 'budget_exhausted' | 'rate_limit' | null;
  reason: string;
}

export interface SerpApiBatchUrlResolutionResult {
  results: SerpApiProductUrlResolution[];
  summary: {
    total: number;
    eligibleItemCount: number;
    totalEligibleCandidates: number;
    totalRejectedCandidates: number;
    resolvedViaDirectUrl: number;
    resolvedViaFollowUpLookup: number;
    unresolvedCount: number;
    lookupRequestsIssued: number;
    lookupRequestsDeduplicated: number;
    lookupRequestsSkippedBudget: number;
    lookupRequestsSkippedRateLimit: number;
    rateLimited: boolean;
    countsByClassification: Record<SerpApiUrlClassification, number>;
  };
}

const GOOGLE_HOST_REGEX = /^(?:[a-z0-9-]+\.)*google\.[a-z.]+$/i;
const SHORTENER_HOSTS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'ow.ly',
  'rb.gy',
  'shorturl.at',
  'is.gd',
  'buff.ly',
  'goo.gl',
  'g.co',
  'share.google',
  'amzn.to',
  'fkrt.it',
]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, '');
}

function findVerifiedMerchantSlugByHostname(hostname: string): string | null {
  for (const slug of Object.keys(VERIFIED_MERCHANT_DOMAINS)) {
    if (isHostnameOwnedByMerchant(hostname, slug)) {
      return slug;
    }
  }
  return null;
}

function extractProductIdFromSerpApiUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const id = parsed.searchParams.get('product_id')?.trim();
    return id && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

function normalizeBuyingOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => cleanSerpApiString(entry))
    .filter((entry): entry is string => entry !== null);
}

/**
 * Classifies a SerpAPI merchant/product candidate URL strictly without following redirects.
 * Verifies domain ownership against VERIFIED_MERCHANT_DOMAINS and rejects real merchant identity
 * conflicts, while allowing third-party/generic storefront display names on verified domains when
 * they do not claim another verified merchant.
 */
export function classifySerpApiUrl(
  rawUrl?: string | null,
  merchantNameHint?: string | null
): SerpApiUrlClassificationResult {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: 'Product URL is missing',
    };
  }

  const trimmed = rawUrl.trim();
  if (trimmed.length > 2048) {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: 'Product URL exceeds 2048 characters',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: 'Malformed URL syntax',
    };
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: `Unsupported URL protocol "${parsed.protocol}"`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: 'URL must not contain embedded credentials',
    };
  }

  const host = normalizeHost(parsed.hostname);
  const bareHost = host.replace(/^www\./, '');

  if (SHORTENER_HOSTS.has(host) || SHORTENER_HOSTS.has(bareHost)) {
    return {
      classification: 'SHORTENER_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: `URL shortener domain "${host}" is not allowed as a direct merchant URL`,
    };
  }

  if (GOOGLE_HOST_REGEX.test(host)) {
    return {
      classification: 'GOOGLE_SHOPPING_URL',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: `Google Shopping/redirect URL "${host}" requires follow-up store URL resolution`,
    };
  }

  const domainMerchantSlug = findVerifiedMerchantSlugByHostname(host);
  if (!domainMerchantSlug) {
    return {
      classification: 'UNSUPPORTED_MERCHANT',
      normalizedUrl: null,
      merchantSlug: null,
      canonicalIdentity: null,
      reason: `Domain "${host}" is not in the verified merchant allowlist`,
    };
  }

  // Reject real merchant identity conflict when seller name claims a DIFFERENT verified merchant
  const cleanedHint = cleanSerpApiString(merchantNameHint);
  if (cleanedHint) {
    const claimedSlug = resolveKnownMerchantSlug({ merchantName: cleanedHint });
    if (claimedSlug && claimedSlug !== domainMerchantSlug) {
      return {
        classification: 'UNSUPPORTED_MERCHANT',
        normalizedUrl: null,
        merchantSlug: null,
        canonicalIdentity: null,
        reason: `Merchant claim "${cleanedHint}" (${claimedSlug}) contradicts URL domain "${host}" (${domainMerchantSlug})`,
      };
    }
  }

  try {
    const identity = extractMerchantCanonicalIdentity(trimmed, domainMerchantSlug);
    if (!identity.isConfirmedProductUrl) {
      return {
        classification: 'INVALID_URL',
        normalizedUrl: null,
        merchantSlug: domainMerchantSlug,
        canonicalIdentity: null,
        reason: `Verified merchant URL classified as ${identity.urlClassification} and cannot be imported`,
      };
    }

    return {
      classification: 'VERIFIED_DIRECT_MERCHANT_URL',
      normalizedUrl: trimmed,
      merchantSlug: domainMerchantSlug,
      canonicalIdentity: identity,
      reason: 'Verified direct merchant product URL',
    };
  } catch (err: any) {
    return {
      classification: 'INVALID_URL',
      normalizedUrl: null,
      merchantSlug: domainMerchantSlug,
      canonicalIdentity: null,
      reason: err?.message || 'Merchant URL is not a confirmed product page',
    };
  }
}

interface FollowUpLookupResult {
  source: 'google_product_api' | 'google_immersive_product_api';
  offers: SerpApiRawProductOffer[];
  errorStatusCode: number | null;
  errorMessage: string | null;
}

interface FollowUpLookupBudgetState {
  lookupsIssued: number;
  maxLookups?: number;
  rateLimited: boolean;
  stopOnRateLimit: boolean;
}

export class SerpApiUrlResolver {
  constructor(private readonly client: SerpApiClient = serpApiClient) { }

  /**
   * Resolves all verified direct merchant seller candidates across a batch of normalized SerpAPI
   * Google Shopping results while deduplicating follow-up lookups for identical product IDs and
   * enforcing optional per-run lookup budgets and HTTP 429 rate-limit short-circuiting.
   */
  public async resolveProductUrls(
    items: NormalizedSerpApiProduct[],
    options?: {
      gl?: string;
      hl?: string;
      maxProductLookups?: number;
      stopOnRateLimit?: boolean;
      signal?: AbortSignal;
      onBeforeHttpRequest?: () => void;
      assertExecutionAllowed?: () => void;
    }
  ): Promise<SerpApiBatchUrlResolutionResult> {
    const lookupCache = new Map<string, Promise<FollowUpLookupResult>>();
    const seenLookupKeys = new Set<string>();
    const budgetState: FollowUpLookupBudgetState = {
      lookupsIssued: 0,
      maxLookups: options?.maxProductLookups,
      rateLimited: false,
      stopOnRateLimit: options?.stopOnRateLimit ?? false,
    };

    const results: SerpApiProductUrlResolution[] = [];
    for (const item of items) {
      options?.assertExecutionAllowed?.();
      const resolved = await this.resolveSingleProduct(
        item,
        options,
        lookupCache,
        seenLookupKeys,
        budgetState
      );
      results.push(resolved);
    }

    const countsByClassification: Record<SerpApiUrlClassification, number> = {
      VERIFIED_DIRECT_MERCHANT_URL: 0,
      GOOGLE_SHOPPING_URL: 0,
      SHORTENER_URL: 0,
      INVALID_URL: 0,
      UNSUPPORTED_MERCHANT: 0,
    };

    let eligibleItemCount = 0;
    let totalEligibleCandidates = 0;
    let totalRejectedCandidates = 0;
    let resolvedViaDirectUrl = 0;
    let resolvedViaFollowUpLookup = 0;
    let unresolvedCount = 0;
    let lookupRequestsIssued = 0;
    let lookupRequestsDeduplicated = 0;
    let lookupRequestsSkippedBudget = 0;
    let lookupRequestsSkippedRateLimit = 0;

    for (const r of results) {
      countsByClassification[r.classification] += 1;
      totalEligibleCandidates += r.eligibleCandidates.length;
      totalRejectedCandidates += r.rejectedCandidates.length;

      if (r.eligibleForImport) {
        eligibleItemCount += 1;
        if (r.resolutionSource === 'direct_search_result') {
          resolvedViaDirectUrl += 1;
        } else {
          resolvedViaFollowUpLookup += 1;
        }
      } else {
        unresolvedCount += 1;
      }

      if (r.lookupPerformed) {
        if (r.lookupDeduplicated) {
          lookupRequestsDeduplicated += 1;
        } else {
          lookupRequestsIssued += 1;
        }
      } else if (r.lookupSkippedReason === 'budget_exhausted') {
        lookupRequestsSkippedBudget += 1;
      } else if (r.lookupSkippedReason === 'rate_limit') {
        lookupRequestsSkippedRateLimit += 1;
      }
    }

    return {
      results,
      summary: {
        total: results.length,
        eligibleItemCount,
        totalEligibleCandidates,
        totalRejectedCandidates,
        resolvedViaDirectUrl,
        resolvedViaFollowUpLookup,
        unresolvedCount,
        lookupRequestsIssued,
        lookupRequestsDeduplicated,
        lookupRequestsSkippedBudget,
        lookupRequestsSkippedRateLimit,
        rateLimited: budgetState.rateLimited,
        countsByClassification,
      },
    };
  }

  public async resolveSingleProduct(
    item: NormalizedSerpApiProduct,
    options?: {
      gl?: string;
      hl?: string;
      signal?: AbortSignal;
      onBeforeHttpRequest?: () => void;
      assertExecutionAllowed?: () => void;
    },
    lookupCache: Map<string, Promise<FollowUpLookupResult>> = new Map(),
    seenLookupKeys: Set<string> = new Set(),
    budgetState?: FollowUpLookupBudgetState
  ): Promise<SerpApiProductUrlResolution> {
    options?.assertExecutionAllowed?.();
    const primaryRawUrl = item.productUrl ?? item.sourceMetadata.rawProductUrl;
    const initialUrl = primaryRawUrl ?? item.sourceMetadata.productLink;
    const initialClassification = classifySerpApiUrl(initialUrl, item.merchantName);

    const immersiveToken = item.sourceMetadata.immersiveProductToken;
    const googleProductId =
      item.externalProductId ??
      item.sourceMetadata.googleProductId ??
      extractProductIdFromSerpApiUrl(item.sourceMetadata.serpapiProductApiUrl);

    // 1. Direct verified merchant URL (no follow-up lookup needed)
    if (initialClassification.classification === 'VERIFIED_DIRECT_MERCHANT_URL') {
      const directCandidate: SerpApiResolvedSellerCandidate = {
        eligibleForImport: true,
        classification: 'VERIFIED_DIRECT_MERCHANT_URL',
        merchantSlug: initialClassification.merchantSlug,
        merchantName: item.merchantName ?? initialClassification.merchantSlug,
        resolvedUrl: initialClassification.normalizedUrl,
        canonicalIdentity: initialClassification.canonicalIdentity,
        price: item.price,
        originalPrice: item.originalPrice,
        currency: item.currency,
        googleProductId,
        immersiveProductToken: immersiveToken,
        resolutionSource: 'direct_search_result',
        reason: initialClassification.reason,
        sourceMetadata: {
          rawSellerName: item.merchantName,
          rawOfferUrl: primaryRawUrl,
          rawPriceText: item.sourceMetadata.rawPriceText,
          rawOldPriceText: item.sourceMetadata.rawOldPriceText,
          buyingOptions: item.sourceMetadata.extensions,
          tag: item.sourceMetadata.badge,
          logoUrl: null,
          thumbnailUrl: item.imageUrl,
        },
      };

      return {
        item,
        classification: 'VERIFIED_DIRECT_MERCHANT_URL',
        eligibleForImport: true,
        resolvedMerchantSlug: directCandidate.merchantSlug,
        resolvedUrl: directCandidate.resolvedUrl,
        canonicalIdentity: directCandidate.canonicalIdentity,
        eligibleCandidates: [directCandidate],
        rejectedCandidates: [],
        resolutionSource: 'direct_search_result',
        lookupPerformed: false,
        lookupDeduplicated: false,
        lookupErrorStatus: null,
        reason: initialClassification.reason,
      };
    }

    // 2. Non-Google invalid, shortener, or unsupported direct merchant URLs never trigger Google lookup
    if (
      initialClassification.classification === 'SHORTENER_URL' ||
      initialClassification.classification === 'UNSUPPORTED_MERCHANT' ||
      (initialClassification.classification === 'INVALID_URL' && primaryRawUrl !== null)
    ) {
      const rejectedDirect: SerpApiResolvedSellerCandidate = {
        eligibleForImport: false,
        classification: initialClassification.classification,
        merchantSlug: null,
        merchantName: item.merchantName,
        resolvedUrl: null,
        canonicalIdentity: null,
        price: item.price,
        originalPrice: item.originalPrice,
        currency: item.currency,
        googleProductId,
        immersiveProductToken: immersiveToken,
        resolutionSource: 'direct_search_result',
        reason: initialClassification.reason,
        sourceMetadata: {
          rawSellerName: item.merchantName,
          rawOfferUrl: primaryRawUrl,
          rawPriceText: item.sourceMetadata.rawPriceText,
          rawOldPriceText: item.sourceMetadata.rawOldPriceText,
          buyingOptions: item.sourceMetadata.extensions,
          tag: item.sourceMetadata.badge,
          logoUrl: null,
          thumbnailUrl: item.imageUrl,
        },
      };

      return {
        item,
        classification: initialClassification.classification,
        eligibleForImport: false,
        resolvedMerchantSlug: null,
        resolvedUrl: null,
        canonicalIdentity: null,
        eligibleCandidates: [],
        rejectedCandidates: [rejectedDirect],
        resolutionSource: 'none',
        lookupPerformed: false,
        lookupDeduplicated: false,
        lookupErrorStatus: null,
        reason: initialClassification.reason,
      };
    }

    // 3. Google Shopping URL (or missing direct link with Google product reference): resolve via documented API
    let cacheKey: string | null = null;
    if (immersiveToken) {
      cacheKey = `immersive:${immersiveToken}`;
    } else if (googleProductId) {
      cacheKey = `product:${googleProductId}`;
    }

    if (!cacheKey) {
      return {
        item,
        classification: initialClassification.classification,
        eligibleForImport: false,
        resolvedMerchantSlug: null,
        resolvedUrl: null,
        canonicalIdentity: null,
        eligibleCandidates: [],
        rejectedCandidates: [],
        resolutionSource: 'none',
        lookupPerformed: false,
        lookupDeduplicated: false,
        lookupErrorStatus: null,
        reason:
          'Google Shopping URL cannot be resolved: missing both immersiveProductToken and googleProductId',
      };
    }

    const wasAlreadySeen = seenLookupKeys.has(cacheKey);
    let lookupPromise = lookupCache.get(cacheKey);

    if (!lookupPromise) {
      if (budgetState?.rateLimited && budgetState.stopOnRateLimit) {
        return {
          item,
          classification: initialClassification.classification,
          eligibleForImport: false,
          resolvedMerchantSlug: null,
          resolvedUrl: null,
          canonicalIdentity: null,
          eligibleCandidates: [],
          rejectedCandidates: [],
          resolutionSource: 'none',
          lookupPerformed: false,
          lookupDeduplicated: false,
          lookupErrorStatus: 429,
          lookupSkippedReason: 'rate_limit',
          reason: 'Skipped follow-up lookup: SerpAPI rate limit (429) reached',
        };
      }

      if (
        budgetState?.maxLookups !== undefined &&
        budgetState.lookupsIssued >= budgetState.maxLookups
      ) {
        return {
          item,
          classification: initialClassification.classification,
          eligibleForImport: false,
          resolvedMerchantSlug: null,
          resolvedUrl: null,
          canonicalIdentity: null,
          eligibleCandidates: [],
          rejectedCandidates: [],
          resolutionSource: 'none',
          lookupPerformed: false,
          lookupDeduplicated: false,
          lookupErrorStatus: null,
          lookupSkippedReason: 'budget_exhausted',
          reason: 'Skipped follow-up lookup: product lookup budget exhausted',
        };
      }

      options?.assertExecutionAllowed?.();

      if (budgetState) {
        budgetState.lookupsIssued += 1;
      }
      seenLookupKeys.add(cacheKey);
      lookupPromise = this.performFollowUpLookup({
        immersiveToken,
        googleProductId,
        gl: options?.gl,
        hl: options?.hl,
        signal: options?.signal,
        onBeforeHttpRequest: options?.onBeforeHttpRequest,
      });
      lookupCache.set(cacheKey, lookupPromise);
    } else {
      seenLookupKeys.add(cacheKey);
    }

    const lookupResult = await lookupPromise;

    if (lookupResult.errorStatusCode === 429 && budgetState) {
      budgetState.rateLimited = true;
    }

    if (lookupResult.errorMessage) {
      return {
        item,
        classification: initialClassification.classification,
        eligibleForImport: false,
        resolvedMerchantSlug: null,
        resolvedUrl: null,
        canonicalIdentity: null,
        eligibleCandidates: [],
        rejectedCandidates: [],
        resolutionSource: 'none',
        lookupPerformed: true,
        lookupDeduplicated: wasAlreadySeen,
        lookupErrorStatus: lookupResult.errorStatusCode,
        reason: `SerpAPI follow-up lookup failed: ${lookupResult.errorMessage}`,
      };
    }

    return this.evaluateLookupOffers(
      item,
      lookupResult,
      initialClassification.classification,
      googleProductId,
      immersiveToken,
      wasAlreadySeen
    );
  }

  private async performFollowUpLookup(params: {
    immersiveToken: string | null;
    googleProductId: string | null;
    gl?: string;
    hl?: string;
    signal?: AbortSignal;
    onBeforeHttpRequest?: () => void;
  }): Promise<FollowUpLookupResult> {
    if (params.signal?.aborted) {
      const reason = params.signal.reason;
      if (reason instanceof AppError) {
        throw reason;
      }
      throw AppError.conflict('SerpAPI follow-up lookup aborted because execution lock was lost');
    }

    if (params.immersiveToken) {
      try {
        const res = await this.client.getGoogleImmersiveProduct(
          {
            pageToken: params.immersiveToken,
            gl: params.gl,
            hl: params.hl,
            moreStores: true,
          },
          {
            signal: params.signal,
            onBeforeHttpRequest: params.onBeforeHttpRequest,
          }
        );
        const stores = Array.isArray(res.product_results?.stores)
          ? res.product_results!.stores
          : [];
        return {
          source: 'google_immersive_product_api',
          offers: stores,
          errorStatusCode: null,
          errorMessage: null,
        };
      } catch (err: any) {
        if (params.signal?.aborted) {
          throw err;
        }
        const statusCode = err instanceof AppError ? err.statusCode : 502;
        const safeMsg = this.client.sanitizeString(err?.message || 'Immersive product lookup error');
        logger.warn(
          { provider: 'serpapi', engine: 'google_immersive_product', statusCode, errorMessage: safeMsg },
          'SerpAPI immersive product lookup failed'
        );
        return {
          source: 'google_immersive_product_api',
          offers: [],
          errorStatusCode: statusCode,
          errorMessage: safeMsg,
        };
      }
    }

    try {
      const res = await this.client.getGoogleProduct(
        {
          productId: params.googleProductId!,
          gl: params.gl,
          hl: params.hl,
          offers: true,
        },
        {
          signal: params.signal,
          onBeforeHttpRequest: params.onBeforeHttpRequest,
        }
      );
      const onlineSellers = Array.isArray(res.sellers_results?.online_sellers)
        ? res.sellers_results!.online_sellers
        : [];
      return {
        source: 'google_product_api',
        offers: onlineSellers,
        errorStatusCode: null,
        errorMessage: null,
      };
    } catch (err: any) {
      if (params.signal?.aborted) {
        throw err;
      }
      const statusCode = err instanceof AppError ? err.statusCode : 502;
      const safeMsg = this.client.sanitizeString(err?.message || 'Google Product lookup error');
      logger.warn(
        { provider: 'serpapi', engine: 'google_product', statusCode, errorMessage: safeMsg },
        'SerpAPI product lookup failed'
      );
      return {
        source: 'google_product_api',
        offers: [],
        errorStatusCode: statusCode,
        errorMessage: safeMsg,
      };
    }
  }

  private evaluateLookupOffers(
    item: NormalizedSerpApiProduct,
    lookupResult: FollowUpLookupResult,
    fallbackClassification: SerpApiUrlClassification,
    googleProductId: string | null,
    immersiveProductToken: string | null,
    lookupDeduplicated: boolean
  ): SerpApiProductUrlResolution {
    if (lookupResult.offers.length === 0) {
      return {
        item,
        classification: fallbackClassification,
        eligibleForImport: false,
        resolvedMerchantSlug: null,
        resolvedUrl: null,
        canonicalIdentity: null,
        eligibleCandidates: [],
        rejectedCandidates: [],
        resolutionSource: 'none',
        lookupPerformed: true,
        lookupDeduplicated,
        lookupErrorStatus: null,
        reason: 'Follow-up SerpAPI product lookup returned no merchant store offers',
      };
    }

    const eligibleCandidates: SerpApiResolvedSellerCandidate[] = [];
    const rejectedCandidates: SerpApiResolvedSellerCandidate[] = [];

    for (const offer of lookupResult.offers) {
      if (!offer || typeof offer !== 'object' || Array.isArray(offer)) {
        continue;
      }

      const rawSellerName = cleanSerpApiString(offer.name);
      const rawOfferUrl = cleanSerpApiString(offer.link);
      const rawPriceText = cleanSerpApiString(
        offer.price ?? (offer as any).total_price ?? (offer as any).base_price
      );
      const rawOldPriceText = cleanSerpApiString(offer.original_price);
      const price = parseSerpApiPositiveNumber(offer.extracted_price, rawPriceText);
      const originalPrice = parseSerpApiPositiveNumber(
        offer.extracted_original_price,
        rawOldPriceText
      );
      const currency = parseSerpApiCurrency(undefined, rawPriceText, rawOldPriceText);

      // Classify each seller independently against its own name and link
      const sellerClassification = classifySerpApiUrl(rawOfferUrl, rawSellerName);
      const isVerified = sellerClassification.classification === 'VERIFIED_DIRECT_MERCHANT_URL';

      const candidate: SerpApiResolvedSellerCandidate = {
        eligibleForImport: isVerified,
        classification: sellerClassification.classification,
        merchantSlug: sellerClassification.merchantSlug,
        merchantName: rawSellerName ?? sellerClassification.merchantSlug,
        resolvedUrl: sellerClassification.normalizedUrl,
        canonicalIdentity: sellerClassification.canonicalIdentity,
        price,
        originalPrice,
        currency,
        googleProductId,
        immersiveProductToken,
        resolutionSource: lookupResult.source,
        reason: sellerClassification.reason,
        sourceMetadata: {
          rawSellerName,
          rawOfferUrl,
          rawPriceText,
          rawOldPriceText,
          buyingOptions: normalizeBuyingOptions(offer.buying_options),
          tag: cleanSerpApiString(offer.tag),
          logoUrl: cleanSerpApiString(offer.logo),
          thumbnailUrl: cleanSerpApiString(offer.thumbnail),
        },
      };

      if (isVerified) {
        eligibleCandidates.push(candidate);
      } else {
        rejectedCandidates.push(candidate);
      }
    }

    if (eligibleCandidates.length === 1) {
      const single = eligibleCandidates[0];
      return {
        item,
        classification: 'VERIFIED_DIRECT_MERCHANT_URL',
        eligibleForImport: true,
        resolvedMerchantSlug: single.merchantSlug,
        resolvedUrl: single.resolvedUrl,
        canonicalIdentity: single.canonicalIdentity,
        eligibleCandidates,
        rejectedCandidates,
        resolutionSource: lookupResult.source,
        lookupPerformed: true,
        lookupDeduplicated,
        lookupErrorStatus: null,
        reason: 'Resolved verified direct merchant URL from SerpAPI product lookup',
      };
    }

    if (eligibleCandidates.length > 1) {
      return {
        item,
        classification: 'VERIFIED_DIRECT_MERCHANT_URL',
        eligibleForImport: true,
        // Never silently choose or merge a winner across multiple verified sellers in Phase 3.1.2
        resolvedMerchantSlug: null,
        resolvedUrl: null,
        canonicalIdentity: null,
        eligibleCandidates,
        rejectedCandidates,
        resolutionSource: lookupResult.source,
        lookupPerformed: true,
        lookupDeduplicated,
        lookupErrorStatus: null,
        reason: `Resolved ${eligibleCandidates.length} verified seller candidates; merchant selection deferred`,
      };
    }

    const firstRejected = rejectedCandidates[0];
    return {
      item,
      classification: firstRejected ? firstRejected.classification : fallbackClassification,
      eligibleForImport: false,
      resolvedMerchantSlug: null,
      resolvedUrl: null,
      canonicalIdentity: null,
      eligibleCandidates: [],
      rejectedCandidates,
      resolutionSource: 'none',
      lookupPerformed: true,
      lookupDeduplicated,
      lookupErrorStatus: null,
      reason:
        firstRejected?.reason ||
        'No verified direct merchant product URLs found in SerpAPI store offers',
    };
  }
}

export const serpApiUrlResolver = new SerpApiUrlResolver();
