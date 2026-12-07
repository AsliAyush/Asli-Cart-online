import { useState, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { getErrorMessage, isApiError } from "@/services/api/errors";
import { pmProductService } from "../../products/product.service";
import { PM_DASHBOARD_QUERY_KEYS } from "../../dashboard/hooks/use-pm-dashboard";
import { productDiscoveryService } from "../discovery.service";
import { normalizeSerpApiPreviewPayload } from "../validators";
import type {
  SearchDiscoveryParams,
  SerpApiPreviewRequest,
  SerpApiImportRequest,
} from "../types";

export const PM_DISCOVERY_QUERY_KEYS = {
  search: (params: SearchDiscoveryParams) =>
    ["pm", "discovery", "search", params] as const,
  detail: (externalId: string) =>
    ["pm", "discovery", "detail", externalId] as const,
  categories: ["pm", "discovery", "categories"] as const,
  serpapiPreview: (params: SerpApiPreviewRequest | null) =>
    ["pm", "discovery", "serpapi", "preview", params] as const,
};

export function useProductDiscovery() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<SearchDiscoveryParams>({
    keyword: "",
    category: "",
    merchant: "",
    limit: 20,
  });

  const searchQuery = useQuery({
    queryKey: PM_DISCOVERY_QUERY_KEYS.search(filters),
    queryFn: () => productDiscoveryService.searchDiscovered(filters),
    staleTime: 30000,
  });

  const importMutation = useMutation({
    mutationFn: (externalId: string) =>
      productDiscoveryService.importProduct(externalId),
    onSuccess: (data) => {
      toast.success(
        data.message || "Product imported successfully into catalog!"
      );
      queryClient.invalidateQueries({ queryKey: ["pm", "products"] });
      queryClient.invalidateQueries({ queryKey: ["pm", "offers"] });
      queryClient.invalidateQueries({ queryKey: PM_DASHBOARD_QUERY_KEYS.summary });
      queryClient.invalidateQueries({
        queryKey: PM_DISCOVERY_QUERY_KEYS.search(filters),
      });
    },
    onError: (err: unknown) => {
      toast.error(getErrorMessage(err));
    },
  });

  return {
    items: searchQuery.data || [],
    isLoading: searchQuery.isLoading,
    isError: searchQuery.isError,
    error: searchQuery.error,
    filters,
    setFilters,
    importProduct: importMutation.mutateAsync,
    isImporting: importMutation.isPending,
    refetch: searchQuery.refetch,
  };
}

interface PaginationCursorEntry {
  pageNumber: number;
  start?: number;
  pageToken?: string;
}

export function useSerpApiDiscovery() {
  const queryClient = useQueryClient();
  const [submittedRequest, setSubmittedRequest] =
    useState<SerpApiPreviewRequest | null>(null);
  const [pageHistory, setPageHistory] = useState<PaginationCursorEntry[]>([
    { pageNumber: 1, start: 0 },
  ]);

  const categoriesQuery = useQuery({
    queryKey: PM_DISCOVERY_QUERY_KEYS.categories,
    queryFn: () => pmProductService.getCategories(),
    staleTime: 5 * 60 * 1000,
  });

  const previewQuery = useQuery({
    queryKey: PM_DISCOVERY_QUERY_KEYS.serpapiPreview(submittedRequest),
    queryFn: () => productDiscoveryService.previewSerpApiDiscovery(submittedRequest!),
    enabled: submittedRequest !== null,
    retry: false,
    staleTime: 60 * 1000,
  });

  const importMutation = useMutation({
    mutationFn: (payload: SerpApiImportRequest) =>
      productDiscoveryService.importSerpApiDiscovery(payload),
    onSuccess: (data) => {
      toast.success(
        data.message || "Selected merchant offer imported in DRAFT status."
      );
      queryClient.invalidateQueries({ queryKey: ["pm", "products"] });
      queryClient.invalidateQueries({ queryKey: ["pm", "offers"] });
      queryClient.invalidateQueries({ queryKey: PM_DASHBOARD_QUERY_KEYS.summary });
    },
    onError: (err: unknown) => {
      const msg = getErrorMessage(err);
      if (isApiError(err) && err.statusCode === 409) {
        toast.warning(msg);
      } else {
        toast.error(msg);
      }
    },
  });

  const runPreviewSearch = useCallback((request: SerpApiPreviewRequest) => {
    const normalized = normalizeSerpApiPreviewPayload({
      ...request,
      pageToken: undefined,
      start: request.start ?? 0,
    });
    setPageHistory([
      {
        pageNumber: 1,
        start: normalized.start ?? 0,
      },
    ]);
    setSubmittedRequest(normalized);
  }, []);

  const currentCursor = pageHistory[pageHistory.length - 1] ?? {
    pageNumber: 1,
    start: 0,
  };

  const goToNextPage = useCallback(() => {
    if (!submittedRequest || !previewQuery.data) return;

    const nextPageNumber = currentCursor.pageNumber + 1;
    const nextToken = previewQuery.data.budget.nextPageToken;
    const stepSize = submittedRequest.num ?? submittedRequest.maxProducts ?? 10;
    const nextStart = nextToken ? undefined : (currentCursor.start ?? 0) + stepSize;

    const nextEntry: PaginationCursorEntry = nextToken
      ? { pageNumber: nextPageNumber, pageToken: nextToken }
      : { pageNumber: nextPageNumber, start: nextStart };

    const nextPayload = normalizeSerpApiPreviewPayload({
      ...submittedRequest,
      pageToken: nextEntry.pageToken,
      start: nextEntry.start,
    });

    setPageHistory((prev) => [...prev, nextEntry]);
    setSubmittedRequest(nextPayload);
  }, [submittedRequest, previewQuery.data, currentCursor]);

  const goToPreviousPage = useCallback(() => {
    if (!submittedRequest || pageHistory.length <= 1) return;

    const trimmedHistory = pageHistory.slice(0, -1);
    const prevCursor = trimmedHistory[trimmedHistory.length - 1];
    const prevPayload = normalizeSerpApiPreviewPayload({
      ...submittedRequest,
      pageToken: prevCursor.pageToken,
      start: prevCursor.start,
    });

    setPageHistory(trimmedHistory);
    setSubmittedRequest(prevPayload);
  }, [submittedRequest, pageHistory]);

  const resetSearch = useCallback(() => {
    setSubmittedRequest(null);
    setPageHistory([{ pageNumber: 1, start: 0 }]);
    importMutation.reset();
  }, [importMutation]);

  const nextToken = previewQuery.data?.budget.nextPageToken ?? null;
  const stoppedReason = previewQuery.data?.budget.paginationStoppedReason;
  const currentStart = currentCursor.start ?? 0;
  const canGoPrevious = pageHistory.length > 1 && !previewQuery.isFetching;
  const canGoNext =
    Boolean(previewQuery.data) &&
    !previewQuery.isFetching &&
    (Boolean(nextToken) ||
      (stoppedReason !== "no_next_page" &&
        stoppedReason !== "empty_results" &&
        stoppedReason !== "rate_limited" &&
        currentStart + (submittedRequest?.num ?? submittedRequest?.maxProducts ?? 10) <= 500));

  return {
    categories: categoriesQuery.data ?? [],
    isCategoriesLoading: categoriesQuery.isLoading,
    submittedRequest,
    previewData: previewQuery.data ?? null,
    isLoading: previewQuery.isLoading || previewQuery.isFetching,
    isError: previewQuery.isError,
    error: previewQuery.error,
    runPreviewSearch,
    refetch: previewQuery.refetch,
    resetSearch,
    pageNumber: currentCursor.pageNumber,
    canGoPrevious,
    canGoNext,
    goToPreviousPage,
    goToNextPage,
    importOffer: importMutation.mutateAsync,
    isImporting: importMutation.isPending,
    importError: importMutation.error,
    resetImportState: importMutation.reset,
  };
}
