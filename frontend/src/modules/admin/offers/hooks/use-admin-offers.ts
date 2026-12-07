import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { adminOfferService } from "../offer.service";
import type { ListOffersParams } from "../types";
import { ADMIN_PRODUCTS_QUERY_KEYS } from "../../products/hooks/use-admin-products";
import { getErrorMessage } from "@/services/api/errors";
import { toast } from "sonner";

export const ADMIN_OFFERS_QUERY_KEYS = {
  all: ["admin", "offers"] as const,
  list: (params: ListOffersParams) =>
    [...ADMIN_OFFERS_QUERY_KEYS.all, "list", params] as const,
  detail: (id: string) =>
    [...ADMIN_OFFERS_QUERY_KEYS.all, "detail", id] as const,
};

export async function invalidateAdminOfferQueries(
  queryClient: QueryClient,
  offerId?: string,
  productId?: string
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_OFFERS_QUERY_KEYS.all }),
    ...(offerId
      ? [
          queryClient.invalidateQueries({
            queryKey: ADMIN_OFFERS_QUERY_KEYS.detail(offerId),
          }),
        ]
      : []),
    queryClient.invalidateQueries({ queryKey: ADMIN_PRODUCTS_QUERY_KEYS.all }),
    ...(productId
      ? [
          queryClient.invalidateQueries({
            queryKey: ADMIN_PRODUCTS_QUERY_KEYS.detail(productId),
          }),
        ]
      : []),
    queryClient.invalidateQueries({ queryKey: ["admin", "audit-logs"] }),
    queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] }),
  ]);
}

export function useOffersList(params: ListOffersParams = {}) {
  return useQuery({
    queryKey: ADMIN_OFFERS_QUERY_KEYS.list(params),
    queryFn: () => adminOfferService.listOffers(params),
    staleTime: 15 * 1000,
  });
}

export function useOfferDetails(id?: string | null) {
  return useQuery({
    queryKey: ADMIN_OFFERS_QUERY_KEYS.detail(id || ""),
    queryFn: () => adminOfferService.getOfferById(id!),
    enabled: Boolean(id),
  });
}

export function useApproveOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminOfferService.approveOffer(id),
    onSuccess: async (approved) => {
      await invalidateAdminOfferQueries(
        queryClient,
        approved.id,
        approved.productId
      );
      toast.success(`Offer "${approved.title}" approved`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRejectOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      adminOfferService.rejectOffer(id, reason),
    onSuccess: async (rejected) => {
      await invalidateAdminOfferQueries(
        queryClient,
        rejected.id,
        rejected.productId
      );
      toast.success(`Offer "${rejected.title}" rejected`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function usePublishOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminOfferService.publishOffer(id),
    onSuccess: async (published) => {
      await invalidateAdminOfferQueries(
        queryClient,
        published.id,
        published.productId
      );
      toast.success(`Offer "${published.title}" is now PUBLISHED`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function usePauseOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminOfferService.pauseOffer(id),
    onSuccess: async (paused) => {
      await invalidateAdminOfferQueries(queryClient, paused.id, paused.productId);
      toast.success(`Offer "${paused.title}" paused`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useExpireOffer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminOfferService.expireOffer(id),
    onSuccess: async (expired) => {
      await invalidateAdminOfferQueries(
        queryClient,
        expired.id,
        expired.productId
      );
      toast.success(`Offer "${expired.title}" marked as expired`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateOfferStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      adminOfferService.updateStatus(id, status),
    onSuccess: async (updated) => {
      await invalidateAdminOfferQueries(
        queryClient,
        updated.id,
        updated.productId
      );
      toast.success(`Offer status changed to ${updated.status}`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useSubmitOfferApproval() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminOfferService.submitForApproval(id),
    onSuccess: async (updated) => {
      await invalidateAdminOfferQueries(
        queryClient,
        updated.id,
        updated.productId
      );
      toast.success("Offer submitted for approval queue");
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}
