"use client";

import React, { useState } from "react";
import { StaffPageHeader } from "@/components/layout/staff";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/services/api/errors";
import {
  RefreshCw,
  Compass,
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Search,
  Database,
  ShieldCheck,
} from "lucide-react";
import {
  useProductDiscovery,
  useSerpApiDiscovery,
  DiscoveryFilters,
  DiscoveredItemCard,
  ImportProductDialog,
  DiscoveryEmptyState,
  SerpApiFiltersBar,
  SerpApiPreviewGroupCard,
  SerpApiImportDialog,
  type DiscoveredProductItem,
  type SerpApiPreviewOfferCandidate,
  type SerpApiPreviewProductGroup,
} from "@/modules/product_manager/discovery";

export default function ProductManagerDiscoveryPage() {
  const [activeSource, setActiveSource] = useState<"serpapi" | "demo">("serpapi");

  // SerpAPI Live Discovery State
  const serpapi = useSerpApiDiscovery();
  const [selectedGroup, setSelectedGroup] =
    useState<SerpApiPreviewProductGroup | null>(null);
  const [selectedOffer, setSelectedOffer] =
    useState<SerpApiPreviewOfferCandidate | null>(null);
  const [isSerpApiDialogOpen, setIsSerpApiDialogOpen] = useState(false);
  const [showExcluded, setShowExcluded] = useState(false);

  // Legacy Demo Feed State (preserved)
  const legacy = useProductDiscovery();
  const [legacySelectedItem, setLegacySelectedItem] =
    useState<DiscoveredProductItem | null>(null);
  const [isLegacyDialogOpen, setIsLegacyDialogOpen] = useState(false);

  const handleSelectOfferForImport = (
    group: SerpApiPreviewProductGroup,
    offer: SerpApiPreviewOfferCandidate
  ) => {
    setSelectedGroup(group);
    setSelectedOffer(offer);
    setIsSerpApiDialogOpen(true);
  };

  const handleCloseSerpApiDialog = () => {
    setIsSerpApiDialogOpen(false);
    setSelectedGroup(null);
    setSelectedOffer(null);
    serpapi.resetImportState();
  };

  const handleOpenLegacyImport = (item: DiscoveredProductItem) => {
    setLegacySelectedItem(item);
    setIsLegacyDialogOpen(true);
  };

  const handleConfirmLegacyImport = async () => {
    if (!legacySelectedItem) return;
    try {
      await legacy.importProduct(legacySelectedItem.externalId);
      setIsLegacyDialogOpen(false);
      setLegacySelectedItem(null);
    } catch {
      // Handled by hook
    }
  };

  const serpApiErrStatus = isApiError(serpapi.error)
    ? serpapi.error.statusCode
    : undefined;

  return (
    <div className="space-y-6">
      <StaffPageHeader
        title="Product & Deal Discovery"
        description="Search verified merchant offers via SerpAPI Google Shopping preview and import explicitly selected sellers into DRAFT catalog status."
        badge={
          <Badge variant={activeSource === "serpapi" ? "success" : "deal"} className="text-xs">
            {activeSource === "serpapi" ? "SerpAPI Live Discovery" : "Legacy Demo Feed"}
          </Badge>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveSource("serpapi")}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  activeSource === "serpapi"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                SerpAPI Preview
              </button>
              <button
                type="button"
                onClick={() => setActiveSource("demo")}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  activeSource === "demo"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Demo Feed
              </button>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                activeSource === "serpapi" ? serpapi.refetch() : legacy.refetch()
              }
              disabled={
                activeSource === "serpapi"
                  ? serpapi.isLoading || !serpapi.submittedRequest
                  : legacy.isLoading
              }
              className="gap-2"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  (activeSource === "serpapi" ? serpapi.isLoading : legacy.isLoading)
                    ? "animate-spin"
                    : ""
                }`}
              />
              Refresh
            </Button>
          </div>
        }
      />

      {activeSource === "serpapi" ? (
        <div className="space-y-5">
          {/* Read-only Safety & Approval Governance Banner */}
          <div className="rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-xs flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-foreground">
                Read-Only Preview & Explicit Seller Selection Workflow
              </p>
              <p className="text-muted-foreground leading-relaxed">
                Preview searches perform zero database writes. Sellers are never auto-chosen: review
                catalog matches and canonical duplicate warnings below, then select one verified
                merchant offer to import in strict <strong>DRAFT</strong> status for Super Admin
                approval.
              </p>
            </div>
          </div>

          {/* Search Filters */}
          <SerpApiFiltersBar
            categories={serpapi.categories}
            isCategoriesLoading={serpapi.isCategoriesLoading}
            isLoading={serpapi.isLoading}
            onSearch={serpapi.runPreviewSearch}
            onReset={serpapi.resetSearch}
          />

          {/* Error State */}
          {serpapi.isError && (
            <div
              className={`rounded-lg border p-4 text-xs flex items-start gap-3 ${
                serpApiErrStatus === 429 || serpApiErrStatus === 409
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                  : "border-destructive/30 bg-destructive/10 text-destructive"
              }`}
            >
              <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {serpApiErrStatus === 503
                    ? "SerpAPI Discovery Service Unavailable"
                    : serpApiErrStatus === 429
                    ? "SerpAPI Budget or Rate Limit Reached"
                    : serpApiErrStatus === 409
                    ? "Concurrent Preview Lock Conflict"
                    : "SerpAPI Preview Failed"}
                </p>
                <p>
                  {(serpapi.error as Error)?.message ||
                    "An unexpected error occurred while running the discovery preview."}
                </p>
              </div>
            </div>
          )}

          {/* Initial Empty Prompt (before first search) */}
          {!serpapi.submittedRequest && !serpapi.isLoading && (
            <Card className="border-border text-center py-14 px-4">
              <CardContent className="flex flex-col items-center justify-center space-y-3 max-w-md mx-auto">
                <div className="h-12 w-12 rounded-2xl bg-muted flex items-center justify-center text-muted-foreground">
                  <Search className="h-6 w-6" />
                </div>
                <h3 className="font-semibold text-base text-foreground">
                  Search Google Shopping via SerpAPI
                </h3>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Enter a product query and select a catalog category above, then click{" "}
                  <strong>Preview</strong> to fetch live INR offers and inspect duplicate/catalog
                  matches before importing.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Loading Skeleton */}
          {serpapi.isLoading && (
            <div className="space-y-4">
              {Array.from({ length: 3 }).map((_, idx) => (
                <div key={idx} className="rounded-xl border border-border p-4 space-y-3">
                  <div className="flex gap-4">
                    <Skeleton className="h-28 w-28 rounded-lg shrink-0" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-4 w-1/3" />
                      <Skeleton className="h-5 w-3/4" />
                      <Skeleton className="h-4 w-1/2" />
                    </div>
                  </div>
                  <Skeleton className="h-14 w-full rounded-md" />
                </div>
              ))}
            </div>
          )}

          {/* Preview Results */}
          {serpapi.previewData && !serpapi.isLoading && (
            <div className="space-y-4">
              {/* Summary, Cache Freshness & Budget Telemetry */}
              <div className="rounded-xl border border-border bg-card p-3.5 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="text-[10px]">
                      Dry Run: {serpapi.previewData.summary.groupedProductCount} Group
                      {serpapi.previewData.summary.groupedProductCount === 1 ? "" : "s"}
                    </Badge>
                    <Badge variant="success" className="text-[10px]">
                      {serpapi.previewData.summary.newEligibleOffersCount} New Eligible Offer
                      {serpapi.previewData.summary.newEligibleOffersCount === 1 ? "" : "s"}
                    </Badge>
                    {serpapi.previewData.summary.duplicateExistingOffersCount > 0 && (
                      <Badge variant="destructive" className="text-[10px]">
                        {serpapi.previewData.summary.duplicateExistingOffersCount} Duplicate
                        {serpapi.previewData.summary.duplicateExistingOffersCount === 1 ? "" : "s"}
                      </Badge>
                    )}
                    <Badge variant="secondary" className="text-[10px] gap-1">
                      <Database className="h-3 w-3" />
                      <span>
                        {serpapi.previewData.cache.hit
                          ? `Cache Hit (${serpapi.previewData.cache.ageSeconds}s / ${serpapi.previewData.cache.ttlSeconds}s TTL)`
                          : "Live SerpAPI Fetch (0 Writes)"}
                      </span>
                    </Badge>
                  </div>

                  <span className="text-[11px] text-muted-foreground">
                    API Calls Used: {serpapi.previewData.budget.searchRequestsIssued} search +{" "}
                    {serpapi.previewData.budget.lookupRequestsIssued} seller lookup
                  </span>
                </div>

                {serpapi.previewData.budget.rateLimited && (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Upstream SerpAPI rate limit encountered mid-run;{" "}
                      {serpapi.previewData.budget.lookupRequestsSkippedRateLimit} follow-up
                      seller lookups were skipped (partial results are not cached).
                    </span>
                  </div>
                )}

                {serpapi.previewData.summary.catalogLookup.incompleteCatalogCoverage && (
                  <div className="rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Large catalog category detected (
                      {serpapi.previewData.summary.catalogLookup.distinctCatalogProductsInspected}{" "}
                      of {serpapi.previewData.summary.catalogLookup.categoryProductsTotal} catalog
                      products inspected). Search inside Import → Attach to Existing Product if a
                      match is not listed.
                    </span>
                  </div>
                )}
              </div>

              {/* Product Groups List or Empty State */}
              {serpapi.previewData.products.length === 0 ? (
                <Card className="border-border text-center py-12 px-4">
                  <CardContent className="space-y-2 max-w-md mx-auto">
                    <h3 className="font-semibold text-sm text-foreground">
                      No Eligible Merchant Offers Found
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {serpapi.previewData.summary.rawSearchResultsCount} raw SerpAPI items were
                      checked, and {serpapi.previewData.excludedItems.length} items were filtered
                      or excluded (unverified merchants, non-INR, or Google wrappers).
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-4">
                  {serpapi.previewData.products.map((group) => (
                    <SerpApiPreviewGroupCard
                      key={group.groupKey}
                      group={group}
                      onSelectOfferForImport={handleSelectOfferForImport}
                      isImporting={serpapi.isImporting}
                    />
                  ))}
                </div>
              )}

              {/* Pagination Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-xs">
                <span className="text-muted-foreground">
                  Page <strong>{serpapi.pageNumber}</strong> • Status:{" "}
                  <span className="font-mono">
                    {serpapi.previewData.budget.paginationStoppedReason}
                  </span>
                </span>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={serpapi.goToPreviousPage}
                    disabled={!serpapi.canGoPrevious}
                    className="h-8 gap-1 text-xs"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Previous Page</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={serpapi.goToNextPage}
                    disabled={!serpapi.canGoNext}
                    className="h-8 gap-1 text-xs"
                  >
                    <span>Next Page</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              {/* Excluded Items Drawer */}
              {serpapi.previewData.excludedItems.length > 0 && (
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowExcluded((v) => !v)}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-medium hover:bg-muted/40 transition-colors"
                  >
                    <span>
                      Excluded Preview Results ({serpapi.previewData.excludedItems.length})
                    </span>
                    {showExcluded ? (
                      <ChevronUp className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    )}
                  </button>

                  {showExcluded && (
                    <div className="divide-y divide-border border-t border-border text-xs">
                      {serpapi.previewData.excludedItems.map((ex, idx) => (
                        <div key={idx} className="p-3 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-foreground">
                              {ex.title || "Untitled item"}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {ex.merchantName && (
                                <Badge variant="outline" className="text-[10px]">
                                  {ex.merchantName}
                                </Badge>
                              )}
                              <Badge variant="secondary" className="text-[10px]">
                                {ex.stage}
                              </Badge>
                            </div>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {ex.reasons.join(" • ")}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SerpAPI Import Dialog */}
          <SerpApiImportDialog
            group={selectedGroup}
            selectedOffer={selectedOffer}
            categories={serpapi.categories}
            isOpen={isSerpApiDialogOpen}
            onClose={handleCloseSerpApiDialog}
            onConfirmImport={serpapi.importOffer}
            isImporting={serpapi.isImporting}
          />
        </div>
      ) : (
        /* Preserved Legacy Mock Discovery Feed Tab */
        <div className="space-y-6">
          <DiscoveryFilters
            filters={legacy.filters}
            onFilterChange={legacy.setFilters}
            isLoading={legacy.isLoading}
          />

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs space-y-1.5">
            <div className="flex items-center gap-2 text-amber-600 font-semibold">
              <Compass className="h-4 w-4" />
              <span>Demo / Mock Discovery Engine Active</span>
            </div>
            <p className="text-muted-foreground leading-relaxed">
              The deals shown below are provided by the simulated discovery provider (
              <code>MockProductDiscoveryProvider</code>). Mock results enter the catalog strictly
              in <strong>DRAFT</strong> status.
            </p>
          </div>

          {legacy.isError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive flex items-center gap-3">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <div>
                <p className="font-semibold">Failed to fetch discovery feed</p>
                <p className="text-destructive/80">
                  {(legacy.error as any)?.message || "A network or server error occurred."}
                </p>
              </div>
            </div>
          )}

          {legacy.isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="rounded-xl border border-border p-4 space-y-3">
                  <Skeleton className="aspect-[4/3] w-full rounded-lg" />
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-8 w-full rounded-md" />
                </div>
              ))}
            </div>
          ) : legacy.items.length === 0 ? (
            <DiscoveryEmptyState
              onReset={() =>
                legacy.setFilters({
                  keyword: undefined,
                  category: undefined,
                  merchant: undefined,
                  limit: 20,
                })
              }
              keyword={legacy.filters.keyword}
            />
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
                <span>
                  Showing <strong>{legacy.items.length}</strong> deal
                  {legacy.items.length === 1 ? "" : "s"} discovered
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {legacy.items.map((item) => (
                  <DiscoveredItemCard
                    key={item.externalId}
                    item={item}
                    onImportClick={handleOpenLegacyImport}
                    isImporting={legacy.isImporting}
                  />
                ))}
              </div>
            </div>
          )}

          <ImportProductDialog
            item={legacySelectedItem}
            isOpen={isLegacyDialogOpen}
            onClose={() => {
              setIsLegacyDialogOpen(false);
              setLegacySelectedItem(null);
            }}
            onConfirm={handleConfirmLegacyImport}
            isImporting={legacy.isImporting}
          />
        </div>
      )}
    </div>
  );
}
