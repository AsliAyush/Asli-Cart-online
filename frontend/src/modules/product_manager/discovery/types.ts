export interface DiscoveredProductItem {
  externalId: string;
  merchantSlug: string;
  merchantName: string;
  title: string;
  brand?: string;
  category?: string;
  originalPrice: number;
  sellingPrice: number;
  discountPercentage: number;
  currency: string;
  imageUrl?: string;
  productUrl: string;
  specifications?: Record<string, any>;
  imported?: boolean;
  isDemo?: boolean;
}

export interface SearchDiscoveryParams {
  keyword?: string;
  category?: string;
  merchant?: string;
  limit?: number;
}

export interface ImportProductResponse {
  product: {
    id: string;
    name: string;
    slug: string;
    status: string;
    brand?: string | null;
  };
  offer: {
    id: string;
    title: string;
    sellingPrice: number;
    status: string;
  };
  message: string;
}

// ==========================================
// SerpAPI Phase 2A / 2B Types
// ==========================================

export type SerpApiResolutionSource =
  | "direct_search_result"
  | "google_product_api"
  | "google_immersive_product_api";

export type SerpApiUrlClassification =
  | "VERIFIED_DIRECT_MERCHANT_URL"
  | "GOOGLE_SHOPPING_URL"
  | "SHORTENER_URL"
  | "INVALID_URL"
  | "UNSUPPORTED_MERCHANT";

export type SerpApiGroupingConfidence = "HIGH" | "MEDIUM_AMBIGUOUS" | "NEW_PRODUCT";

export type SerpApiPreviewProductAction =
  | "CREATE_NEW_PRODUCT"
  | "ATTACH_TO_EXISTING_PRODUCT"
  | "MANUAL_REVIEW_REQUIRED"
  | "NO_NEW_OFFERS";

export interface SerpApiPreviewRequest {
  query: string;
  category?: string;
  categoryId?: string;
  minPrice?: number;
  maxPrice?: number;
  gl?: string;
  hl?: string;
  location?: string;
  currency?: "INR";
  allowedMerchants?: string[];
  minRating?: number;
  maxProducts?: number;
  pageToken?: string;
  start?: number;
  num?: number;
  maxSearchRequests?: number;
  maxProductLookups?: number;
}

export interface SerpApiExtractedProductAttributes {
  brand: string | null;
  gtin: string | null;
  model: string | null;
  storage: string | null;
  ram: string | null;
  color: string | null;
  size: string | null;
  edition: string | null;
}

export interface SerpApiCatalogProductMatchSummary {
  id: string;
  name: string;
  slug: string;
  brand: string | null;
  status: string;
}

export interface SerpApiPreviewOfferCandidate {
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
  resolutionSource: SerpApiResolutionSource;
  googleProductId: string | null;
  immersiveProductToken: string | null;
  previewAction: "WOULD_CREATE_OFFER" | "SKIP_EXISTING_DUPLICATE_OFFER";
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

export interface SerpApiPreviewProductGroup {
  groupKey: string;
  proposedProduct: {
    name: string;
    slug: string;
    brand: string | null;
    categoryId: string;
    mainImage: string | null;
    hasValidMainImage: boolean;
    imageValidationReason: string | null;
    extractedAttributes: SerpApiExtractedProductAttributes;
    googleProductIds: string[];
  };
  grouping: {
    confidence: SerpApiGroupingConfidence;
    requiresManualReview: boolean;
    previewAction: SerpApiPreviewProductAction;
    matchReasons: string[];
    matchedCatalogProduct: SerpApiCatalogProductMatchSummary | null;
    candidateDuplicateCatalogProducts: SerpApiCatalogProductMatchSummary[];
  };
  offers: SerpApiPreviewOfferCandidate[];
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

export interface SerpApiPreviewExcludedItem {
  title: string | null;
  merchantName: string | null;
  price: number | null;
  currency: string | null;
  rating: number | null;
  googleProductId: string | null;
  stage: "pre_resolution_filter" | "url_resolution" | "post_resolution_filter";
  classification: SerpApiUrlClassification | null;
  reasons: string[];
  rejectedCandidatesCount: number;
}

export interface SerpApiPreviewResponse {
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
      | "completed"
      | "search_budget_exhausted"
      | "no_next_page"
      | "rate_limited"
      | "empty_results";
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
  products: SerpApiPreviewProductGroup[];
  excludedItems: SerpApiPreviewExcludedItem[];
}

export type SerpApiImportMode = "CREATE_NEW_PRODUCT" | "ATTACH_TO_EXISTING_PRODUCT";

export interface SerpApiImportRequest {
  mode: SerpApiImportMode;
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
    currency?: "INR";
    couponCode?: string;
    availability?: "IN_STOCK" | "OUT_OF_STOCK" | "PRE_ORDER";
    googleProductId?: string | null;
    immersiveProductToken?: string | null;
    resolutionSource?: SerpApiResolutionSource;
  };
}

export interface SerpApiImportResponse {
  mode: SerpApiImportMode;
  createdNewProduct: boolean;
  attachedToExistingProduct: boolean;
  product: {
    id: string;
    name: string;
    slug: string;
    status: string;
    brand?: string | null;
    categoryId: string;
    mainImage: string;
  };
  offer: {
    id: string;
    productId: string;
    merchantId: string;
    title: string;
    sellingPrice: string | number;
    originalPrice: string | number;
    discountPercentage: string | number;
    currency: string;
    originalUrl: string;
    canonicalKey?: string | null;
    canonicalUrl?: string | null;
    affiliateUrl?: string | null;
    isAffiliated: boolean;
    conversionStatus: string;
    status: string;
    priceSource: string;
  };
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
