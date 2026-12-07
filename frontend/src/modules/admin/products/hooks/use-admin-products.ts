import {
  useQuery,
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { adminProductService } from "../product.service";
import type { ListProductsParams } from "../types";
import { getErrorMessage } from "@/services/api/errors";
import { toast } from "sonner";

export const ADMIN_PRODUCTS_QUERY_KEYS = {
  all: ["admin", "products"] as const,
  list: (params: ListProductsParams) =>
    [...ADMIN_PRODUCTS_QUERY_KEYS.all, "list", params] as const,
  detail: (id: string) =>
    [...ADMIN_PRODUCTS_QUERY_KEYS.all, "detail", id] as const,
  rejectionReason: (id: string) =>
    [...ADMIN_PRODUCTS_QUERY_KEYS.all, "rejection-reason", id] as const,
  categories: () => ["admin", "products", "categories"] as const,
};

export async function invalidateAdminProductQueries(
  queryClient: QueryClient,
  productId?: string
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ADMIN_PRODUCTS_QUERY_KEYS.all }),
    ...(productId
      ? [
          queryClient.invalidateQueries({
            queryKey: ADMIN_PRODUCTS_QUERY_KEYS.detail(productId),
          }),
          queryClient.invalidateQueries({
            queryKey: ADMIN_PRODUCTS_QUERY_KEYS.rejectionReason(productId),
          }),
        ]
      : []),
    queryClient.invalidateQueries({ queryKey: ["admin", "audit-logs"] }),
    queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] }),
  ]);
}

export function useProductsList(params: ListProductsParams = {}) {
  return useQuery({
    queryKey: ADMIN_PRODUCTS_QUERY_KEYS.list(params),
    queryFn: () => adminProductService.listProducts(params),
    staleTime: 15 * 1000,
  });
}

export function useProductDetails(id?: string | null) {
  return useQuery({
    queryKey: ADMIN_PRODUCTS_QUERY_KEYS.detail(id || ""),
    queryFn: () => adminProductService.getProductById(id!),
    enabled: Boolean(id),
  });
}

export function useProductRejectionReason(
  id?: string | null,
  enabled = false
) {
  return useQuery({
    queryKey: ADMIN_PRODUCTS_QUERY_KEYS.rejectionReason(id || ""),
    queryFn: () => adminProductService.getProductRejectionReason(id!),
    enabled: Boolean(id) && enabled,
    staleTime: 60 * 1000,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ADMIN_PRODUCTS_QUERY_KEYS.categories(),
    queryFn: () => adminProductService.getCategories(),
    staleTime: 5 * 60 * 1000,
  });
}

export function useApproveProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminProductService.approveProduct(id),
    onSuccess: async (approved) => {
      await invalidateAdminProductQueries(queryClient, approved.id);
      toast.success(`Product "${approved.name}" approved`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRejectProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      adminProductService.rejectProduct(id, reason),
    onSuccess: async (rejected) => {
      await invalidateAdminProductQueries(queryClient, rejected.id);
      toast.success(`Product "${rejected.name}" rejected`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function usePublishProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => adminProductService.publishProduct(id),
    onSuccess: async (published) => {
      await invalidateAdminProductQueries(queryClient, published.id);
      toast.success(`Product "${published.name}" is now PUBLISHED`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}
