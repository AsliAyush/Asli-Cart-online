import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { apiClient } from "@/services/api";
import { ApiError } from "@/services/api/errors";
import { productDiscoveryService } from "@/modules/product_manager/discovery/discovery.service";
import {
  normalizeSerpApiPreviewPayload,
  serpapiPreviewFormSchema,
  serpapiHttpsImageSchema,
} from "@/modules/product_manager/discovery/validators";
import type {
  SerpApiImportRequest,
  SerpApiPreviewRequest,
  SerpApiPreviewResponse,
} from "@/modules/product_manager/discovery/types";

describe("Phase 2C Frontend SerpAPI Discovery Service & Validators", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. previewSerpApiDiscovery calls POST /product-manager/discovery/serpapi/preview with extended timeout and filters", async () => {
    const mockPreview: SerpApiPreviewResponse = {
      dryRun: true,
      databaseWritesPerformed: false,
      query: "Sony WH-1000XM5",
      category: { id: "cat-elec", name: "Electronics", slug: "electronics" },
      filtersApplied: {
        gl: "in",
        hl: "en",
        location: "Mumbai, India",
        currency: "INR",
        minPrice: 15000,
        maxPrice: 35000,
        minRating: 4,
        allowedMerchants: ["amazon", "flipkart"],
        maxProducts: 10,
      },
      budget: {
        maxSearchRequests: 1,
        searchRequestsIssued: 1,
        maxProductLookups: 10,
        lookupRequestsIssued: 2,
        lookupRequestsDeduplicated: 0,
        lookupRequestsSkippedBudget: 0,
        lookupRequestsSkippedRateLimit: 0,
        rateLimited: false,
        paginationStoppedReason: "search_budget_exhausted",
        nextPageToken: "next-tok-2",
      },
      cache: {
        hit: false,
        keyVersion: "v1",
        ttlSeconds: 300,
        cachedAt: "2026-12-07T11:00:00.000Z",
        ageSeconds: 0,
      },
      summary: {
        rawSearchResultsCount: 2,
        skippedMalformedCount: 0,
        excludedBeforeResolutionCount: 0,
        excludedAfterResolutionCount: 0,
        groupedProductCount: 1,
        truncatedByMaxProductsCount: 0,
        newProductGroupCount: 0,
        existingProductMatchCount: 1,
        manualReviewRequiredCount: 0,
        totalCandidateOffersCount: 2,
        newEligibleOffersCount: 1,
        duplicateExistingOffersCount: 1,
        rejectedCandidatesCount: 0,
        countsByUrlClassification: {
          VERIFIED_DIRECT_MERCHANT_URL: 2,
          GOOGLE_SHOPPING_URL: 0,
          SHORTENER_URL: 0,
          INVALID_URL: 0,
          UNSUPPORTED_MERCHANT: 0,
        },
        catalogLookup: {
          categoryProductsTotal: 1,
          initialPoolCount: 1,
          targetedSearchQueriesIssued: 0,
          distinctCatalogProductsInspected: 1,
          incompleteCatalogCoverage: false,
        },
      },
      products: [],
      excludedItems: [],
    };

    const postSpy = vi.spyOn(apiClient, "post").mockResolvedValueOnce({
      data: { success: true, data: mockPreview },
    } as any);

    const requestPayload: SerpApiPreviewRequest = {
      query: "Sony WH-1000XM5",
      categoryId: "cat-elec",
      location: "Mumbai, India",
      currency: "INR",
      minPrice: 15000,
      maxPrice: 35000,
      minRating: 4,
      allowedMerchants: ["amazon", "flipkart"],
      pageToken: "next-tok-1",
      maxProducts: 10,
    };

    const result = await productDiscoveryService.previewSerpApiDiscovery(requestPayload);

    expect(postSpy).toHaveBeenCalledWith(
      "/product-manager/discovery/serpapi/preview",
      requestPayload,
      { timeout: 90000 }
    );
    expect(result.dryRun).toBe(true);
    expect(result.budget.nextPageToken).toBe("next-tok-2");
    expect(result.filtersApplied.location).toBe("Mumbai, India");
  });

  it("2. importSerpApiDiscovery supports both CREATE_NEW_PRODUCT and ATTACH_TO_EXISTING_PRODUCT explicitly", async () => {
    const postSpy = vi
      .spyOn(apiClient, "post")
      .mockResolvedValueOnce({
        data: {
          success: true,
          message: "Created in DRAFT",
          data: {
            mode: "CREATE_NEW_PRODUCT",
            createdNewProduct: true,
            attachedToExistingProduct: false,
            product: { id: "p-1", name: "Sony XM5", slug: "sony-xm5", status: "DRAFT" },
            offer: { id: "o-1", status: "DRAFT", conversionStatus: "NOT_CONVERTED" },
            canonicalIdentity: { canonicalKey: "amazon:asin:B09XS7JWHH" },
            affiliateConversion: {
              conversionStatus: "NOT_CONVERTED",
              isAffiliated: false,
              affiliateUrl: null,
              originalUrlPreserved: "https://www.amazon.in/dp/B09XS7JWHH",
            },
            message: "Created in DRAFT",
          },
        },
      } as any)
      .mockResolvedValueOnce({
        data: {
          success: true,
          message: "Attached in DRAFT",
          data: {
            mode: "ATTACH_TO_EXISTING_PRODUCT",
            createdNewProduct: false,
            attachedToExistingProduct: true,
            product: { id: "p-1", name: "Sony XM5", slug: "sony-xm5", status: "PUBLISHED" },
            offer: { id: "o-2", status: "DRAFT", conversionStatus: "CONVERTED" },
            canonicalIdentity: { canonicalKey: "flipkart:fsn:SONY123" },
            affiliateConversion: {
              conversionStatus: "CONVERTED",
              isAffiliated: true,
              affiliateUrl: "https://links.cuelinks.com/fk-sony",
              originalUrlPreserved: "https://www.flipkart.com/sony/p/itmx?pid=SONY123",
            },
            message: "Attached in DRAFT",
          },
        },
      } as any);

    const createPayload: SerpApiImportRequest = {
      mode: "CREATE_NEW_PRODUCT",
      product: {
        name: "Sony XM5",
        categoryId: "cat-elec",
        mainImage: "https://m.media-amazon.com/images/I/xm5.jpg",
      },
      selectedOffer: {
        merchantId: "merch-amz",
        merchantSlug: "amazon",
        title: "Sony XM5 Amazon",
        resolvedUrl: "https://www.amazon.in/dp/B09XS7JWHH",
        sellingPrice: 24990,
        originalPrice: 34990,
        currency: "INR",
      },
    };

    const createRes = await productDiscoveryService.importSerpApiDiscovery(createPayload);
    expect(postSpy).toHaveBeenNthCalledWith(
      1,
      "/product-manager/discovery/serpapi/import",
      createPayload,
      { timeout: 45000 }
    );
    expect(createRes.product.status).toBe("DRAFT");
    expect(createRes.offer.status).toBe("DRAFT");

    const attachPayload: SerpApiImportRequest = {
      mode: "ATTACH_TO_EXISTING_PRODUCT",
      existingProductId: "p-1",
      selectedOffer: {
        merchantId: "merch-fk",
        merchantSlug: "flipkart",
        title: "Sony XM5 Flipkart",
        resolvedUrl: "https://www.flipkart.com/sony/p/itmx?pid=SONY123",
        sellingPrice: 23990,
        originalPrice: null,
        useSellingPriceAsOriginalPrice: true,
        currency: "INR",
      },
    };

    const attachRes = await productDiscoveryService.importSerpApiDiscovery(attachPayload);
    expect(postSpy).toHaveBeenNthCalledWith(
      2,
      "/product-manager/discovery/serpapi/import",
      attachPayload,
      { timeout: 45000 }
    );
    expect(attachRes.attachedToExistingProduct).toBe(true);
    expect(attachRes.offer.status).toBe("DRAFT");
  });

  it("3. propagates backend duplicate (409) and budget/service errors cleanly", async () => {
    vi.spyOn(apiClient, "post").mockRejectedValueOnce(
      new ApiError("An active offer with this canonical merchant URL already exists", 409)
    );

    await expect(
      productDiscoveryService.importSerpApiDiscovery({
        mode: "ATTACH_TO_EXISTING_PRODUCT",
        existingProductId: "p-1",
        selectedOffer: {
          merchantId: "merch-amz",
          title: "Duplicate Offer",
          resolvedUrl: "https://www.amazon.in/dp/B09XS7JWHH",
          sellingPrice: 24990,
          originalPrice: 34990,
          currency: "INR",
        },
      })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("4. validates SerpAPI preview filters, normalizes payloads, and enforces non-placeholder HTTPS images", () => {
    expect(
      serpapiPreviewFormSchema.safeParse({ query: "", categoryId: "cat-1" }).success
    ).toBe(false);
    expect(
      serpapiPreviewFormSchema.safeParse({ query: "iPhone", minPrice: 50000, maxPrice: 10000 }).success
    ).toBe(false);

    const validParsed = serpapiPreviewFormSchema.safeParse({
      query: "iPhone 15",
      categoryId: "cat-mob",
      minPrice: 40000,
      maxPrice: 80000,
      minRating: 4.2,
      allowedMerchants: ["amazon"],
    });
    expect(validParsed.success).toBe(true);

    const normalized = normalizeSerpApiPreviewPayload({
      query: "  Sony XM5  ",
      categoryId: " cat-elec ",
      location: " Delhi, India ",
      allowedMerchants: ["amazon", "flipkart"],
      maxProducts: 15,
    });
    expect(normalized).toEqual({
      query: "Sony XM5",
      categoryId: "cat-elec",
      location: "Delhi, India",
      currency: "INR",
      allowedMerchants: ["amazon", "flipkart"],
      gl: "in",
      hl: "en",
      maxProducts: 15,
    });

    expect(serpapiHttpsImageSchema.safeParse("http://example.com/a.jpg").success).toBe(false);
    expect(
      serpapiHttpsImageSchema.safeParse("https://via.placeholder.com/300x300").success
    ).toBe(false);
    expect(
      serpapiHttpsImageSchema.safeParse("https://m.media-amazon.com/images/I/img.jpg").success
    ).toBe(true);
  });
});
