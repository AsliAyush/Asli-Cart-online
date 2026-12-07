import { QueryClient } from "@tanstack/react-query";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { apiClient } from "@/services/api";
import { useAuthStore } from "@/stores/auth-store";
import { adminProductService } from "@/modules/admin/products/product.service";
import {
  ADMIN_PRODUCTS_QUERY_KEYS,
  invalidateAdminProductQueries,
} from "@/modules/admin/products/hooks/use-admin-products";
import {
  getProductStatusBadgeConfig,
  getProductAllowedActions,
  PRODUCT_STATUS_FILTER_OPTIONS,
} from "@/modules/admin/products/product-workflow";
import type { AdminProductListItem } from "@/modules/admin/products/types";
import { adminOfferService } from "@/modules/admin/offers/offer.service";
import {
  ADMIN_OFFERS_QUERY_KEYS,
  invalidateAdminOfferQueries,
} from "@/modules/admin/offers/hooks/use-admin-offers";
import { getOfferAllowedActions } from "@/modules/admin/offers/offer-workflow";
import type { AdminOfferListItem } from "@/modules/admin/offers/types";
import { validateRejectionReason } from "@/modules/admin/approval-utils";
import { getErrorMessage, ApiError } from "@/services/api/errors";

const sampleProduct = (
  overrides: Partial<AdminProductListItem> = {}
): AdminProductListItem => ({
  id: "prod_1",
  name: "Sony WH-1000XM5 Headphones",
  slug: "sony-wh-1000xm5-headphones",
  description: "Noise cancelling wireless headphones",
  brand: "Sony",
  categoryId: "cat_1",
  mainImage: "https://cdn.example.com/sony.jpg",
  additionalImages: [],
  specifications: { Color: "Black" },
  status: "PENDING_APPROVAL",
  isAssignedToSmm: false,
  createdById: "pm_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  category: { id: "cat_1", name: "Electronics", slug: "electronics" },
  createdBy: { id: "pm_1", fullName: "Priya PM", email: "pm@aslicart.com" },
  _count: { offers: 2 },
  ...overrides,
});

const sampleOffer = (
  overrides: Partial<AdminOfferListItem> = {}
): AdminOfferListItem => ({
  id: "off_1",
  productId: "prod_1",
  merchantId: "merch_1",
  title: "Sony WH-1000XM5 — Amazon Deal",
  originalPrice: 34990,
  sellingPrice: 24990,
  discountPercentage: 28.58,
  currency: "INR",
  couponCode: null,
  originalUrl: "https://www.amazon.in/dp/B09XS7JWHH",
  affiliateUrl: null,
  availability: "IN_STOCK",
  status: "PENDING_APPROVAL",
  priceVerifiedAt: "2026-01-01T00:00:00.000Z",
  priceSource: "discovery_provider",
  rejectionReason: null,
  startDate: null,
  endDate: null,
  createdById: "pm_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  product: {
    id: "prod_1",
    name: "Sony WH-1000XM5 Headphones",
    slug: "sony-wh-1000xm5-headphones",
    mainImage: "https://cdn.example.com/sony.jpg",
  },
  merchant: {
    id: "merch_1",
    name: "Amazon India",
    slug: "amazon",
    logoUrl: null,
  },
  createdBy: { id: "pm_1", fullName: "Priya PM", email: "pm@aslicart.com" },
  ...overrides,
});

describe("Phase 2.3 Admin Product & Offer Approval Workflow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.getState().setAuth(
      {
        id: "admin_1",
        fullName: "Super Admin",
        email: "admin@aslicart.com",
        role: "SUPER_ADMIN",
      },
      "mock-access-token",
      "mock-refresh-token"
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.getState().clearAuth();
  });

  describe("1. Admin Product Service Endpoints", () => {
    it("uses GET /admin/products and GET /admin/products/:id instead of product-manager endpoints", async () => {
      const getSpy = vi
        .spyOn(apiClient, "get")
        .mockResolvedValueOnce({
          data: {
            success: true,
            data: {
              items: [sampleProduct()],
              pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
            },
          },
        } as any)
        .mockResolvedValueOnce({
          data: {
            success: true,
            data: { ...sampleProduct(), offers: [], priceHistories: [] },
          },
        } as any);

      await adminProductService.listProducts({
        page: 1,
        limit: 10,
        status: "PUBLISHED",
        search: "Sony",
      });
      expect(getSpy).toHaveBeenNthCalledWith(
        1,
        "/admin/products?page=1&limit=10&status=PUBLISHED&search=Sony"
      );

      await adminProductService.getProductById("prod_1");
      expect(getSpy).toHaveBeenNthCalledWith(2, "/admin/products/prod_1");
    });

    it("calls PATCH /admin/products/:id/approve, reject, and publish cleanly", async () => {
      const patchSpy = vi
        .spyOn(apiClient, "patch")
        .mockResolvedValueOnce({
          data: { success: true, data: sampleProduct({ status: "APPROVED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleProduct({ status: "REJECTED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleProduct({ status: "PUBLISHED" }) },
        } as any);

      const approved = await adminProductService.approveProduct("prod_1");
      expect(patchSpy).toHaveBeenNthCalledWith(1, "/admin/products/prod_1/approve");
      expect(approved.status).toBe("APPROVED");

      const rejected = await adminProductService.rejectProduct(
        "prod_1",
        "   Missing official warranty terms   "
      );
      expect(patchSpy).toHaveBeenNthCalledWith(2, "/admin/products/prod_1/reject", {
        reason: "Missing official warranty terms",
      });
      expect(rejected.status).toBe("REJECTED");

      const published = await adminProductService.publishProduct("prod_1");
      expect(patchSpy).toHaveBeenNthCalledWith(3, "/admin/products/prod_1/publish");
      expect(published.status).toBe("PUBLISHED");
    });

    it("prevents rejectProduct submission when rejection reason is empty or whitespace-only and propagates backend validation errors", async () => {
      const patchSpy = vi.spyOn(apiClient, "patch");

      await expect(adminProductService.rejectProduct("prod_1", "   ")).rejects.toThrow(
        "Rejection reason is required"
      );
      expect(patchSpy).not.toHaveBeenCalled();

      patchSpy.mockRejectedValueOnce(
        new ApiError("Cannot reject product in PUBLISHED status.", 400)
      );

      await expect(
        adminProductService.rejectProduct("prod_1", "Valid reason").catch((err) => {
          throw new Error(getErrorMessage(err));
        })
      ).rejects.toThrow("Cannot reject product in PUBLISHED status.");
    });

    it("retrieves product rejection reason from authorized /admin/audit-logs without breaking on failure", async () => {
      const getSpy = vi.spyOn(apiClient, "get").mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            items: [
              {
                id: "log_other",
                entityId: "prod_other",
                action: "product.reject",
                moduleName: "product",
                metadata: { rejectionReason: "Other reason" },
              },
              {
                id: "log_match",
                entityId: "prod_1",
                action: "product.reject",
                moduleName: "product",
                metadata: { rejectionReason: "Low-res placeholder image" },
              },
            ],
            pagination: { page: 1, limit: 100, total: 2, totalPages: 1 },
          },
        },
      } as any);

      const reason = await adminProductService.getProductRejectionReason("prod_1");
      expect(getSpy).toHaveBeenCalledWith(
        "/admin/audit-logs?moduleName=product&action=product.reject&limit=100"
      );
      expect(reason).toBe("Low-res placeholder image");

      // Fails gracefully if unauthorized or network failure occurs
      vi.spyOn(apiClient, "get").mockRejectedValueOnce(new Error("Forbidden"));
      const fallback = await adminProductService.getProductRejectionReason("prod_1");
      expect(fallback).toBeNull();
    });
  });

  describe("2. Product Status Filters, Badges, and Lifecycle Rules", () => {
    it("exposes all 6 required product statuses in filter options", () => {
      const values = PRODUCT_STATUS_FILTER_OPTIONS.map((opt) => opt.value);
      expect(values).toEqual(
        expect.arrayContaining([
          "DRAFT",
          "PENDING_APPROVAL",
          "APPROVED",
          "PUBLISHED",
          "REJECTED",
          "ARCHIVED",
        ])
      );
    });

    it("maps PUBLISHED product status badge to 'Published' and NEVER 'Archived'", () => {
      const publishedBadge = getProductStatusBadgeConfig("PUBLISHED");
      expect(publishedBadge.label).toBe("Published");
      expect(publishedBadge.label).not.toBe("Archived");

      const archivedBadge = getProductStatusBadgeConfig("ARCHIVED");
      expect(archivedBadge.label).toBe("Archived");

      const approvedBadge = getProductStatusBadgeConfig("APPROVED");
      expect(approvedBadge.label).toBe("Approved");

      const pendingBadge = getProductStatusBadgeConfig("PENDING_APPROVAL");
      expect(pendingBadge.label).toBe("Pending Review");
    });

    it("enforces exact product action visibility per status for SUPER_ADMIN", () => {
      expect(getProductAllowedActions("PENDING_APPROVAL", "SUPER_ADMIN")).toMatchObject({
        canApprove: true,
        canReject: true,
        canPublish: false,
      });

      expect(getProductAllowedActions("APPROVED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: true,
      });

      expect(getProductAllowedActions("DRAFT", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
      });

      expect(getProductAllowedActions("PUBLISHED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
      });

      expect(getProductAllowedActions("REJECTED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: true,
      });

      expect(getProductAllowedActions("ARCHIVED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
      });
    });

    it("denies all Super Admin product actions and rejection audit metadata access to non-SUPER_ADMIN roles", () => {
      for (const role of ["PRODUCT_MANAGER", "SOCIAL_MEDIA_MANAGER", "CUSTOMER", undefined, null]) {
        for (const status of ["PENDING_APPROVAL", "APPROVED", "PUBLISHED", "DRAFT", "REJECTED"]) {
          const allowed = getProductAllowedActions(status, role);
          expect(allowed.canApprove).toBe(false);
          expect(allowed.canReject).toBe(false);
          expect(allowed.canPublish).toBe(false);
          expect(allowed.canViewRejectionReason).toBe(false);
        }
      }
    });
  });

  describe("3. Admin Offer Approval, Rejection, Publish & Lifecycle Rules", () => {
    it("enforces rejectOffer trimmed non-empty validation and calls /admin/offers endpoints", async () => {
      const patchSpy = vi
        .spyOn(apiClient, "patch")
        .mockResolvedValueOnce({
          data: { success: true, data: sampleOffer({ status: "APPROVED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleOffer({ status: "REJECTED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleOffer({ status: "PUBLISHED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleOffer({ status: "PAUSED" }) },
        } as any)
        .mockResolvedValueOnce({
          data: { success: true, data: sampleOffer({ status: "EXPIRED" }) },
        } as any);

      await expect(adminOfferService.rejectOffer("off_1", "   ")).rejects.toThrow(
        "Rejection reason is required"
      );

      await adminOfferService.approveOffer("off_1");
      expect(patchSpy).toHaveBeenNthCalledWith(1, "/admin/offers/off_1/approve");

      await adminOfferService.rejectOffer("off_1", "  Expired merchant link  ");
      expect(patchSpy).toHaveBeenNthCalledWith(2, "/admin/offers/off_1/reject", {
        reason: "Expired merchant link",
      });

      await adminOfferService.publishOffer("off_1");
      expect(patchSpy).toHaveBeenNthCalledWith(3, "/admin/offers/off_1/publish");

      await adminOfferService.pauseOffer("off_1");
      expect(patchSpy).toHaveBeenNthCalledWith(4, "/admin/offers/off_1/pause");

      await adminOfferService.expireOffer("off_1");
      expect(patchSpy).toHaveBeenNthCalledWith(5, "/admin/offers/off_1/expire");
    });

    it("enforces exact offer action visibility per status and blocks unauthorized roles", () => {
      expect(getOfferAllowedActions("PENDING_APPROVAL", "SUPER_ADMIN")).toMatchObject({
        canApprove: true,
        canReject: true,
        canPublish: false,
        canPause: false,
        canExpire: false,
      });

      expect(getOfferAllowedActions("APPROVED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: true,
        canPause: false,
        canExpire: false,
      });

      expect(getOfferAllowedActions("PUBLISHED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: true,
        canExpire: true,
      });

      expect(getOfferAllowedActions("PAUSED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: true,
      });

      expect(getOfferAllowedActions("DRAFT", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
      });

      expect(getOfferAllowedActions("REJECTED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: true,
      });

      expect(getOfferAllowedActions("EXPIRED", "SUPER_ADMIN")).toMatchObject({
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
      });

      // Product Manager / non-admin cannot perform Super Admin offer actions
      for (const role of ["PRODUCT_MANAGER", "SOCIAL_MEDIA_MANAGER", "CUSTOMER", null]) {
        const denied = getOfferAllowedActions("PENDING_APPROVAL", role);
        expect(denied.canApprove).toBe(false);
        expect(denied.canReject).toBe(false);
        expect(denied.canPublish).toBe(false);
        expect(denied.canPause).toBe(false);
        expect(denied.canExpire).toBe(false);
      }
    });
  });

  describe("4. Query Invalidation, Loading & Validation States", () => {
    it("invalidates product, details, rejection-reason, audit-logs, and dashboard queries on product mutations", async () => {
      const queryClient = new QueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      await invalidateAdminProductQueries(queryClient, "prod_1");

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_PRODUCTS_QUERY_KEYS.all,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_PRODUCTS_QUERY_KEYS.detail("prod_1"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_PRODUCTS_QUERY_KEYS.rejectionReason("prod_1"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["admin", "audit-logs"],
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["admin", "dashboard"],
      });
    });

    it("invalidates both offer and product queries on offer approval/rejection/publish mutations", async () => {
      const queryClient = new QueryClient();
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

      await invalidateAdminOfferQueries(queryClient, "off_1", "prod_1");

      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_OFFERS_QUERY_KEYS.all,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_OFFERS_QUERY_KEYS.detail("off_1"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_PRODUCTS_QUERY_KEYS.all,
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ADMIN_PRODUCTS_QUERY_KEYS.detail("prod_1"),
      });
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["admin", "dashboard"],
      });
    });

    it("executes React Query MutationObserver transitions (pending -> success & error) accurately", async () => {
      const queryClient = new QueryClient({
        defaultOptions: { mutations: { retry: false } },
      });
      const cache = queryClient.getMutationCache();

      vi.spyOn(apiClient, "patch")
        .mockResolvedValueOnce({
          data: { success: true, data: sampleProduct({ status: "APPROVED" }) },
        } as any)
        .mockRejectedValueOnce({
          response: { data: { success: false, message: "Only Super Admin can publish products" } },
        });

      const okMutation = cache.build(queryClient, {
        mutationFn: (id: string) => adminProductService.approveProduct(id),
        onSuccess: async (approved) => {
          await invalidateAdminProductQueries(queryClient, approved.id);
        },
      });
      const result = await okMutation.execute("prod_1");
      expect(result.status).toBe("APPROVED");
      expect(okMutation.state.status).toBe("success");

      const failMutation = cache.build(queryClient, {
        mutationFn: (id: string) => adminProductService.publishProduct(id),
      });
      await expect(failMutation.execute("prod_1")).rejects.toBeDefined();
      expect(failMutation.state.status).toBe("error");
    });

    it("validates and trims rejection reason boundaries accurately", () => {
      expect(validateRejectionReason("   ")).toEqual({
        valid: false,
        error: "Rejection reason is required",
      });
      expect(validateRejectionReason("a".repeat(501))).toEqual({
        valid: false,
        error: "Rejection reason cannot exceed 500 characters",
      });
      expect(validateRejectionReason("  Price exceeds MRP  ")).toEqual({
        valid: true,
        trimmed: "Price exceeds MRP",
      });
    });
  });
});
