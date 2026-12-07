import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ProductManagerDiscoveryPage from "@/app/product-manager/discovery/page";
import { productDiscoveryService } from "@/modules/product_manager/discovery/discovery.service";
import { pmProductService } from "@/modules/product_manager/products/product.service";
import { ApiError } from "@/services/api/errors";
import type {
  SerpApiImportResponse,
  SerpApiPreviewResponse,
} from "@/modules/product_manager/discovery/types";

function renderWithQueryClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
  );
}

function buildMockPreviewResponse(
  overrides: Partial<SerpApiPreviewResponse> = {}
): SerpApiPreviewResponse {
  return {
    dryRun: true,
    databaseWritesPerformed: false,
    query: "Sony WH-1000XM5",
    category: { id: "cat-elec", name: "Electronics", slug: "electronics" },
    filtersApplied: {
      gl: "in",
      hl: "en",
      location: null,
      currency: "INR",
      minPrice: null,
      maxPrice: null,
      minRating: null,
      allowedMerchants: null,
      maxProducts: 10,
    },
    budget: {
      maxSearchRequests: 1,
      searchRequestsIssued: 1,
      maxProductLookups: 10,
      lookupRequestsIssued: 1,
      lookupRequestsDeduplicated: 0,
      lookupRequestsSkippedBudget: 0,
      lookupRequestsSkippedRateLimit: 0,
      rateLimited: false,
      paginationStoppedReason: "no_next_page",
      nextPageToken: null,
    },
    cache: {
      hit: false,
      keyVersion: "v1",
      ttlSeconds: 300,
      cachedAt: "2026-12-07T11:30:00.000Z",
      ageSeconds: 0,
    },
    summary: {
      rawSearchResultsCount: 2,
      skippedMalformedCount: 0,
      excludedBeforeResolutionCount: 0,
      excludedAfterResolutionCount: 0,
      groupedProductCount: 1,
      truncatedByMaxProductsCount: 0,
      newProductGroupCount: 1,
      existingProductMatchCount: 0,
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
    products: [
      {
        groupKey: "grp-sony-xm5",
        proposedProduct: {
          name: "Sony WH-1000XM5 Wireless Headphones",
          slug: "sony-wh-1000xm5-wireless-headphones",
          brand: "Sony",
          categoryId: "cat-elec",
          mainImage: "https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg",
          hasValidMainImage: true,
          imageValidationReason: null,
          extractedAttributes: {
            brand: "Sony",
            gtin: null,
            model: "WH-1000XM5",
            storage: null,
            ram: null,
            color: "Black",
            size: null,
            edition: null,
          },
          googleProductIds: ["gp-xm5-1"],
        },
        grouping: {
          confidence: "NEW_PRODUCT",
          requiresManualReview: false,
          previewAction: "CREATE_NEW_PRODUCT",
          matchReasons: ["Clean multi-seller product group"],
          matchedCatalogProduct: null,
          candidateDuplicateCatalogProducts: [],
        },
        offers: [
          {
            merchantId: "merch-amz",
            merchantSlug: "amazon",
            merchantName: "Amazon India",
            resolvedUrl: "https://www.amazon.in/dp/B09XS7JWHH",
            canonicalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
            canonicalKey: "amazon:asin:B09XS7JWHH",
            extractedIdentifier: "B09XS7JWHH",
            sellingPrice: 24990,
            originalPrice: null,
            currency: "INR",
            resolutionSource: "google_product_api",
            googleProductId: "gp-xm5-1",
            immersiveProductToken: null,
            previewAction: "WOULD_CREATE_OFFER",
            duplicateOffer: null,
            discoveredProductHint: null,
            sourceMetadata: {
              rawSellerName: "Amazon.in",
              rawOfferUrl: "https://www.amazon.in/dp/B09XS7JWHH",
              rawPriceText: "₹24,990",
              rawOldPriceText: null,
              buyingOptions: [],
              tag: "Best Seller",
              logoUrl: null,
              thumbnailUrl: null,
            },
          },
          {
            merchantId: "merch-fk",
            merchantSlug: "flipkart",
            merchantName: "Flipkart",
            resolvedUrl: "https://www.flipkart.com/sony-xm5/p/itm123?pid=FKXM5",
            canonicalUrl: "https://www.flipkart.com/sony-xm5/p/itm123?pid=FKXM5",
            canonicalKey: "flipkart:fsn:FKXM5",
            extractedIdentifier: "FKXM5",
            sellingPrice: 23990,
            originalPrice: 34990,
            currency: "INR",
            resolutionSource: "google_product_api",
            googleProductId: "gp-xm5-1",
            immersiveProductToken: null,
            previewAction: "SKIP_EXISTING_DUPLICATE_OFFER",
            duplicateOffer: {
              id: "offer-dup-1",
              productId: "prod-existing-1",
              originalUrl: "https://www.flipkart.com/sony-xm5/p/itm123?pid=FKXM5",
              status: "PUBLISHED",
            },
            discoveredProductHint: null,
            sourceMetadata: {
              rawSellerName: "Flipkart",
              rawOfferUrl: "https://www.flipkart.com/sony-xm5/p/itm123?pid=FKXM5",
              rawPriceText: "₹23,990",
              rawOldPriceText: "₹34,990",
              buyingOptions: [],
              tag: null,
              logoUrl: null,
              thumbnailUrl: null,
            },
          },
        ],
        offersSummary: {
          totalVerifiedCandidates: 2,
          newEligibleOffersCount: 1,
          duplicateExistingOffersCount: 1,
          merchantSlugs: ["amazon", "flipkart"],
          lowestPrice: 23990,
          highestPrice: 24990,
        },
        sourceItemsCount: 1,
      },
    ],
    excludedItems: [],
    ...overrides,
  };
}

describe("Phase 2D.3 Frontend SerpAPI Discovery UI & Hook Integration Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(pmProductService, "getCategories").mockResolvedValue([
      { id: "cat-elec", name: "Electronics", slug: "electronics" },
      { id: "cat-mob", name: "Mobiles", slug: "mobiles" },
    ] as any);
    vi.spyOn(pmProductService, "listProducts").mockResolvedValue({
      items: [
        {
          id: "prod-existing-catalog-1",
          name: "Existing Sony WH-1000XM5 Catalog Item",
          slug: "existing-sony-wh-1000xm5",
          status: "PUBLISHED",
        },
      ],
      total: 1,
      page: 1,
      limit: 15,
      totalPages: 1,
    } as any);
    vi.spyOn(productDiscoveryService, "searchDiscovered").mockResolvedValue([
      {
        externalId: "DEMO-SONY-1",
        merchantSlug: "amazon",
        merchantName: "Amazon India",
        title: "Demo Sony XM5 Feed Item",
        brand: "Sony",
        category: "Electronics",
        originalPrice: 34990,
        sellingPrice: 24990,
        discountPercentage: 28.58,
        currency: "INR",
        productUrl: "https://www.amazon.in/dp/B09XS7JWHH",
        isDemo: true,
      },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1 & 2. validates SerpApiFiltersBar inputs and submits normalized filter parameters cleanly", async () => {
    const user = userEvent.setup();
    const previewSpy = vi
      .spyOn(productDiscoveryService, "previewSerpApiDiscovery")
      .mockResolvedValue(buildMockPreviewResponse());

    renderWithQueryClient(<ProductManagerDiscoveryPage />);

    // Wait for categories to populate default selection
    await waitFor(() => {
      expect(pmProductService.getCategories).toHaveBeenCalledTimes(1);
    });

    // Empty query validation blocks preview call
    await user.click(screen.getByRole("button", { name: /^preview$/i }));
    expect(await screen.findByText(/search query is required/i)).toBeInTheDocument();
    expect(previewSpy).not.toHaveBeenCalled();

    // Invalid minPrice > maxPrice blocks preview call
    await user.type(screen.getByLabelText(/product search query/i), "Sony WH-1000XM5");
    await user.type(screen.getByLabelText(/min ₹ price/i), "50000");
    await user.type(screen.getByLabelText(/max ₹ price/i), "10000");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));
    expect(
      await screen.findByText(/min price cannot be greater than max price/i)
    ).toBeInTheDocument();
    expect(previewSpy).not.toHaveBeenCalled();

    // Fix price range, add location/minRating, select allowed store chips, submit
    await user.clear(screen.getByLabelText(/min ₹ price/i));
    await user.clear(screen.getByLabelText(/max ₹ price/i));
    await user.type(screen.getByLabelText(/min ₹ price/i), "15000");
    await user.type(screen.getByLabelText(/max ₹ price/i), "35000");
    await user.type(screen.getByLabelText(/min rating/i), "4.2");
    await user.type(screen.getByLabelText(/location/i), "Mumbai, India");
    await user.click(screen.getByRole("button", { name: "Amazon India" }));
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });
    expect(previewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "Sony WH-1000XM5",
        categoryId: "cat-elec",
        location: "Mumbai, India",
        currency: "INR",
        minPrice: 15000,
        maxPrice: 35000,
        minRating: 4.2,
        allowedMerchants: ["amazon"],
        start: 0,
      })
    );
  });

  it("3 & 4a. never auto-selects sellers, disables duplicate offers, and completes CREATE_NEW_PRODUCT modal workflow", async () => {
    const user = userEvent.setup();
    vi.spyOn(productDiscoveryService, "previewSerpApiDiscovery").mockResolvedValue(
      buildMockPreviewResponse()
    );

    const mockImportRes: SerpApiImportResponse = {
      mode: "CREATE_NEW_PRODUCT",
      createdNewProduct: true,
      attachedToExistingProduct: false,
      product: {
        id: "prod-draft-1",
        name: "Sony WH-1000XM5 Wireless Headphones",
        slug: "sony-wh-1000xm5-wireless-headphones",
        status: "DRAFT",
        categoryId: "cat-elec",
        mainImage: "https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg",
      },
      offer: {
        id: "offer-draft-1",
        productId: "prod-draft-1",
        merchantId: "merch-amz",
        title: "Sony WH-1000XM5 Wireless Headphones",
        sellingPrice: 24990,
        originalPrice: 24990,
        discountPercentage: 0,
        currency: "INR",
        originalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
        isAffiliated: false,
        conversionStatus: "NOT_CONVERTED",
        status: "DRAFT",
        priceSource: "serpapi_discovery",
      },
      canonicalIdentity: {
        canonicalKey: "amazon:asin:B09XS7JWHH",
        canonicalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
        extractedIdentifier: "B09XS7JWHH",
      },
      affiliateConversion: {
        conversionStatus: "NOT_CONVERTED",
        isAffiliated: false,
        affiliateUrl: null,
        originalUrlPreserved: "https://www.amazon.in/dp/B09XS7JWHH",
      },
      message: "New product and merchant offer imported in DRAFT status for approval review",
    };

    const importSpy = vi
      .spyOn(productDiscoveryService, "importSerpApiDiscovery")
      .mockResolvedValueOnce(mockImportRes);

    renderWithQueryClient(<ProductManagerDiscoveryPage />);
    await waitFor(() => expect(pmProductService.getCategories).toHaveBeenCalled());

    await user.type(screen.getByLabelText(/product search query/i), "Sony WH-1000XM5");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    // Modal must NOT open automatically without explicit seller click
    expect(
      screen.queryByText(/import explicitly selected merchant offer/i)
    ).not.toBeInTheDocument();

    // Duplicate Flipkart offer shows warning and disabled button; Amazon eligible button enabled
    const duplicateBtn = await screen.findByRole("button", { name: /duplicate offer/i });
    expect(duplicateBtn).toBeDisabled();
    expect(screen.getByText(/offer offer-dup-1/i)).toBeInTheDocument();

    const selectBtn = screen.getByRole("button", { name: /select & import/i });
    expect(selectBtn).toBeEnabled();
    await user.click(selectBtn);

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/import explicitly selected merchant offer/i)
    ).toBeInTheDocument();

    // Missing MRP without opt-in triggers validation error and does not call import API
    await user.click(
      within(dialog).getByRole("button", { name: /create draft product & offer/i })
    );
    expect(
      await within(dialog).findByText(/please enter original price/i)
    ).toBeInTheDocument();
    expect(importSpy).not.toHaveBeenCalled();

    // Explicit opt-in checkbox enables 0% discount submission cleanly
    await user.click(
      within(dialog).getByLabelText(/upstream mrp unavailable/i)
    );
    await user.click(
      within(dialog).getByRole("button", { name: /create draft product & offer/i })
    );

    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(importSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "CREATE_NEW_PRODUCT",
        product: expect.objectContaining({
          name: "Sony WH-1000XM5 Wireless Headphones",
          categoryId: "cat-elec",
          mainImage: "https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg",
        }),
        selectedOffer: expect.objectContaining({
          merchantId: "merch-amz",
          resolvedUrl: "https://www.amazon.in/dp/B09XS7JWHH",
          sellingPrice: 24990,
          originalPrice: null,
          useSellingPriceAsOriginalPrice: true,
          currency: "INR",
        }),
      })
    );

    // Success summary shows DRAFT status and governance links
    expect(
      await within(dialog).findByText(/imported in draft status for approval review/i)
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: /go to products queue/i })).toHaveAttribute(
      "href",
      "/product-manager/products"
    );
  });

  it("4b. supports ATTACH_TO_EXISTING_PRODUCT modal workflow using suggested match without sending product payload", async () => {
    const user = userEvent.setup();
    const matchedPreview = buildMockPreviewResponse({
      products: [
        {
          ...buildMockPreviewResponse().products[0],
          grouping: {
            confidence: "HIGH",
            requiresManualReview: false,
            previewAction: "ATTACH_TO_EXISTING_PRODUCT",
            matchReasons: ["Matched existing catalog product"],
            matchedCatalogProduct: {
              id: "prod-existing-catalog-1",
              name: "Existing Sony WH-1000XM5 Catalog Item",
              slug: "existing-sony-wh-1000xm5",
              brand: "Sony",
              status: "PUBLISHED",
            },
            candidateDuplicateCatalogProducts: [],
          },
        },
      ],
    });
    vi.spyOn(productDiscoveryService, "previewSerpApiDiscovery").mockResolvedValue(
      matchedPreview
    );

    const importSpy = vi
      .spyOn(productDiscoveryService, "importSerpApiDiscovery")
      .mockResolvedValueOnce({
        mode: "ATTACH_TO_EXISTING_PRODUCT",
        createdNewProduct: false,
        attachedToExistingProduct: true,
        product: {
          id: "prod-existing-catalog-1",
          name: "Existing Sony WH-1000XM5 Catalog Item",
          slug: "existing-sony-wh-1000xm5",
          status: "PUBLISHED",
          categoryId: "cat-elec",
          mainImage: "https://m.media-amazon.com/images/I/61SUj2aKoEL._SL1500_.jpg",
        },
        offer: {
          id: "offer-attached-2",
          productId: "prod-existing-catalog-1",
          merchantId: "merch-amz",
          title: "Sony WH-1000XM5 Wireless Headphones",
          sellingPrice: 24990,
          originalPrice: 34990,
          discountPercentage: 28.58,
          currency: "INR",
          originalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
          isAffiliated: true,
          conversionStatus: "CONVERTED",
          status: "DRAFT",
          priceSource: "serpapi_discovery",
        },
        canonicalIdentity: {
          canonicalKey: "amazon:asin:B09XS7JWHH",
          canonicalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
          extractedIdentifier: "B09XS7JWHH",
        },
        affiliateConversion: {
          conversionStatus: "CONVERTED",
          isAffiliated: true,
          affiliateUrl: "https://links.cuelinks.com/amz-attached",
          originalUrlPreserved: "https://www.amazon.in/dp/B09XS7JWHH",
        },
        message: "Merchant offer imported in DRAFT status and attached to existing product",
      });

    renderWithQueryClient(<ProductManagerDiscoveryPage />);
    await waitFor(() => expect(pmProductService.getCategories).toHaveBeenCalled());

    await user.type(screen.getByLabelText(/product search query/i), "Sony WH-1000XM5");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    await user.click(await screen.findByRole("button", { name: /select & import/i }));
    const dialog = await screen.findByRole("dialog");

    // Pre-selected ATTACH_TO_EXISTING_PRODUCT mode & candidate catalog match
    expect(within(dialog).getByText(/select target catalog product/i)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/original price \/ mrp/i), "34990");

    await user.click(within(dialog).getByRole("button", { name: /attach draft offer/i }));

    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    const submittedPayload = importSpy.mock.calls[0][0];
    expect(submittedPayload.mode).toBe("ATTACH_TO_EXISTING_PRODUCT");
    expect(submittedPayload.existingProductId).toBe("prod-existing-catalog-1");
    expect(submittedPayload.product).toBeUndefined();
    expect(submittedPayload.selectedOffer.originalPrice).toBe(34990);
  });

  it("5. handles pagination with nextPageToken and disables Next Page when rate_limited", async () => {
    const user = userEvent.setup();
    const page1 = buildMockPreviewResponse({
      budget: {
        ...buildMockPreviewResponse().budget,
        paginationStoppedReason: "search_budget_exhausted",
        nextPageToken: "tok_page_2",
      },
    });
    const page2RateLimited = buildMockPreviewResponse({
      budget: {
        ...buildMockPreviewResponse().budget,
        rateLimited: true,
        lookupRequestsSkippedRateLimit: 2,
        paginationStoppedReason: "rate_limited",
        nextPageToken: null,
      },
    });

    const previewSpy = vi
      .spyOn(productDiscoveryService, "previewSerpApiDiscovery")
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2RateLimited);

    renderWithQueryClient(<ProductManagerDiscoveryPage />);
    await waitFor(() => expect(pmProductService.getCategories).toHaveBeenCalled());

    await user.type(screen.getByLabelText(/product search query/i), "Sony WH-1000XM5");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    const nextBtn = await screen.findByRole("button", { name: /next page/i });
    const prevBtn = screen.getByRole("button", { name: /previous page/i });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    // Navigate to Page 2 using pageToken
    await user.click(nextBtn);
    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));
    expect(previewSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pageToken: "tok_page_2" })
    );

    // Rate-limited page 2 disables Next Page (canGoNext guard) while Previous Page is enabled
    expect(
      await screen.findByText(/upstream serpapi rate limit encountered mid-run/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /next page/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /previous page/i })).toBeEnabled();
  });

  it("6. displays loading skeletons and handles 400, 409, 429, and 503 error states without automatic retries", async () => {
    const user = userEvent.setup();

    let resolvePending!: (value: SerpApiPreviewResponse) => void;
    const pendingPreview = new Promise<SerpApiPreviewResponse>((res) => {
      resolvePending = res;
    });

    const previewSpy = vi
      .spyOn(productDiscoveryService, "previewSerpApiDiscovery")
      .mockReturnValueOnce(pendingPreview)
      .mockRejectedValueOnce(new ApiError("Global daily SerpAPI budget reached", 429))
      .mockRejectedValueOnce(new ApiError("SerpAPI service is currently disabled", 503))
      .mockRejectedValueOnce(new ApiError("Identical preview already running", 409))
      .mockResolvedValue(buildMockPreviewResponse());

    renderWithQueryClient(<ProductManagerDiscoveryPage />);
    await waitFor(() => expect(pmProductService.getCategories).toHaveBeenCalled());

    await user.type(screen.getByLabelText(/product search query/i), "Headphones");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    // Loading state
    expect(await screen.findByRole("button", { name: /searching/i })).toBeDisabled();
    resolvePending(buildMockPreviewResponse());
    await screen.findByText("Sony WH-1000XM5 Wireless Headphones");

    // 429 error state
    await user.clear(screen.getByLabelText(/product search query/i));
    await user.type(screen.getByLabelText(/product search query/i), "Trigger 429");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));
    expect(
      await screen.findByText(/serpapi budget or rate limit reached/i)
    ).toBeInTheDocument();

    // 503 error state
    await user.clear(screen.getByLabelText(/product search query/i));
    await user.type(screen.getByLabelText(/product search query/i), "Trigger 503");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));
    expect(
      await screen.findByText(/serpapi discovery service unavailable/i)
    ).toBeInTheDocument();

    // 409 preview conflict
    await user.clear(screen.getByLabelText(/product search query/i));
    await user.type(screen.getByLabelText(/product search query/i), "Trigger 409");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));
    expect(
      await screen.findByText(/concurrent preview lock conflict/i)
    ).toBeInTheDocument();
    expect(previewSpy).toHaveBeenCalledTimes(4);

    // 409 duplicate import & 400 validation error inside import modal
    await user.clear(screen.getByLabelText(/product search query/i));
    await user.type(screen.getByLabelText(/product search query/i), "Sony Import Error");
    await user.click(screen.getByRole("button", { name: /^preview$/i }));

    await user.click(await screen.findByRole("button", { name: /select & import/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByLabelText(/upstream mrp unavailable/i));

    const importSpy = vi
      .spyOn(productDiscoveryService, "importSerpApiDiscovery")
      .mockRejectedValueOnce(new ApiError("An active offer already exists", 409))
      .mockRejectedValueOnce(new ApiError("Invalid category or offer fields", 400));

    await user.click(
      within(dialog).getByRole("button", { name: /create draft product & offer/i })
    );
    expect(
      await within(dialog).findByText(/duplicate or concurrent conflict/i)
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: /create draft product & offer/i })
    );
    expect(await within(dialog).findByText(/import failed/i)).toBeInTheDocument();
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it("7. switches cleanly between SerpAPI Preview and legacy Demo Feed without breaking Demo Feed imports", async () => {
    const user = userEvent.setup();
    const demoImportSpy = vi
      .spyOn(productDiscoveryService, "importProduct")
      .mockResolvedValueOnce({
        product: { id: "demo-p-1", name: "Demo Sony XM5 Feed Item", slug: "demo-sony", status: "DRAFT" },
        offer: { id: "demo-o-1", title: "Demo Sony XM5 Feed Item", sellingPrice: 24990, status: "DRAFT" },
        message: "Product successfully imported from discovery feed",
      });

    renderWithQueryClient(<ProductManagerDiscoveryPage />);
    await waitFor(() => expect(pmProductService.getCategories).toHaveBeenCalled());

    expect(
      screen.getByText(/search google shopping via serpapi/i)
    ).toBeInTheDocument();

    // Switch to Demo Feed tab
    await user.click(screen.getByRole("button", { name: /^demo feed$/i }));
    expect(await screen.findByText("Demo Sony XM5 Feed Item")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /import to catalog/i }));
    const demoDialog = await screen.findByRole("dialog");
    await user.click(within(demoDialog).getByRole("button", { name: /confirm import/i }));
    await waitFor(() => expect(demoImportSpy).toHaveBeenCalledWith("DEMO-SONY-1"));

    // Switch back to SerpAPI Preview tab cleanly
    await user.click(screen.getByRole("button", { name: /^serpapi preview$/i }));
    expect(
      await screen.findByText(/search google shopping via serpapi/i)
    ).toBeInTheDocument();
  });
});
