import { apiClient } from "@/services/api";
import type { ApiResponse, BackendPaginatedData } from "@/types/api";
import type { AdminAuditLog } from "../audit-logs/types";
import { validateRejectionReason } from "../approval-utils";
import type {
  AdminProductListItem,
  AdminProductDetail,
  ListProductsParams,
  ProductCategorySummary,
} from "./types";

export const adminProductService = {
  /**
   * List catalog products with pagination, category filter, status filter, and search.
   * Endpoint: GET /api/v1/admin/products
   */
  async listProducts(
    params: ListProductsParams = {}
  ): Promise<BackendPaginatedData<AdminProductListItem>> {
    const searchParams = new URLSearchParams();
    if (params.page) searchParams.set("page", String(params.page));
    if (params.limit) searchParams.set("limit", String(params.limit));
    if (params.categoryId) searchParams.set("categoryId", params.categoryId);
    if (params.status) searchParams.set("status", params.status);
    if (params.brand) searchParams.set("brand", params.brand);
    if (params.search) searchParams.set("search", params.search);

    const query = searchParams.toString();
    const url = `/admin/products${query ? `?${query}` : ""}`;

    const response = await apiClient.get<
      ApiResponse<BackendPaginatedData<AdminProductListItem>>
    >(url);

    if (!response.data.data) {
      throw new Error(response.data.message || "Failed to fetch products");
    }

    return response.data.data;
  },

  /**
   * Get complete product details by ID, including merchant offers and price histories.
   * Endpoint: GET /api/v1/admin/products/:id
   */
  async getProductById(id: string): Promise<AdminProductDetail> {
    const response = await apiClient.get<ApiResponse<AdminProductDetail>>(
      `/admin/products/${id}`
    );

    if (!response.data.data) {
      throw new Error(response.data.message || "Product not found");
    }

    return response.data.data;
  },

  /**
   * Super Admin approves a product in PENDING_APPROVAL status.
   * Endpoint: PATCH /api/v1/admin/products/:id/approve
   */
  async approveProduct(id: string): Promise<AdminProductListItem> {
    const response = await apiClient.patch<ApiResponse<AdminProductListItem>>(
      `/admin/products/${id}/approve`
    );

    if (!response.data.data) {
      throw new Error(response.data.message || "Failed to approve product");
    }

    return response.data.data;
  },

  /**
   * Super Admin rejects a product in PENDING_APPROVAL status with a mandatory reason.
   * Endpoint: PATCH /api/v1/admin/products/:id/reject
   */
  async rejectProduct(
    id: string,
    reason: string
  ): Promise<AdminProductListItem> {
    const validation = validateRejectionReason(reason);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const response = await apiClient.patch<ApiResponse<AdminProductListItem>>(
      `/admin/products/${id}/reject`,
      { reason: validation.trimmed }
    );

    if (!response.data.data) {
      throw new Error(response.data.message || "Failed to reject product");
    }

    return response.data.data;
  },

  /**
   * Super Admin publishes a product in APPROVED status.
   * Endpoint: PATCH /api/v1/admin/products/:id/publish
   */
  async publishProduct(id: string): Promise<AdminProductListItem> {
    const response = await apiClient.patch<ApiResponse<AdminProductListItem>>(
      `/admin/products/${id}/publish`
    );

    if (!response.data.data) {
      throw new Error(response.data.message || "Failed to publish product");
    }

    return response.data.data;
  },

  /**
   * Retrieves the latest rejection reason for a product from authorized AuditLog entries.
   * Endpoint: GET /api/v1/admin/audit-logs?moduleName=product&action=product.reject
   * Fails gracefully (returns null) if user lacks permission or no matching entry is found.
   */
  async getProductRejectionReason(productId: string): Promise<string | null> {
    try {
      const response = await apiClient.get<
        ApiResponse<BackendPaginatedData<AdminAuditLog>>
      >("/admin/audit-logs?moduleName=product&action=product.reject&limit=100");

      const logs = response.data.data?.items || [];
      const matchingLog = logs.find(
        (log) =>
          log.entityId === productId &&
          typeof log.metadata?.rejectionReason === "string" &&
          log.metadata.rejectionReason.trim().length > 0
      );

      return matchingLog?.metadata?.rejectionReason?.trim() || null;
    } catch {
      return null;
    }
  },

  /**
   * Fetch active categories for product filter dropdowns.
   * Endpoint: GET /api/v1/customer/products/categories
   */
  async getCategories(): Promise<ProductCategorySummary[]> {
    try {
      const response = await apiClient.get<ApiResponse<ProductCategorySummary[]>>(
        "/customer/products/categories"
      );
      return response.data.data || [];
    } catch {
      return [];
    }
  },
};
