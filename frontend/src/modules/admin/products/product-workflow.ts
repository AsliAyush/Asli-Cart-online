import type { ProductStatus } from "./types";
import { validateRejectionReason } from "../approval-utils";

export { validateRejectionReason };

export const PRODUCT_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: ProductStatus;
  label: string;
}> = [
  { value: "PENDING_APPROVAL", label: "Pending Review" },
  { value: "APPROVED", label: "Approved" },
  { value: "PUBLISHED", label: "Published" },
  { value: "DRAFT", label: "Draft" },
  { value: "REJECTED", label: "Rejected" },
  { value: "ARCHIVED", label: "Archived" },
];

export interface ProductBadgeConfig {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
  className: string;
}

export function getProductStatusBadgeConfig(status?: string): ProductBadgeConfig {
  switch (status) {
    case "PUBLISHED":
      return {
        label: "Published",
        variant: "default",
        className: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20",
      };
    case "APPROVED":
      return {
        label: "Approved",
        variant: "default",
        className: "bg-blue-500/10 text-blue-600 border-blue-500/20",
      };
    case "PENDING_APPROVAL":
      return {
        label: "Pending Review",
        variant: "default",
        className: "bg-amber-500/10 text-amber-600 border-amber-500/20",
      };
    case "DRAFT":
      return {
        label: "Draft",
        variant: "secondary",
        className: "",
      };
    case "REJECTED":
      return {
        label: "Rejected",
        variant: "destructive",
        className: "",
      };
    case "ARCHIVED":
      return {
        label: "Archived",
        variant: "outline",
        className: "text-muted-foreground",
      };
    default:
      return {
        label: status || "Unknown",
        variant: "outline",
        className: "text-muted-foreground",
      };
  }
}

export interface ProductAllowedActions {
  canApprove: boolean;
  canReject: boolean;
  canPublish: boolean;
  canViewRejectionReason: boolean;
  lifecycleNote: string | null;
}

export function getProductAllowedActions(
  status?: string | null,
  userRole?: string | null
): ProductAllowedActions {
  const isSuperAdmin = userRole === "SUPER_ADMIN";

  if (!isSuperAdmin) {
    return {
      canApprove: false,
      canReject: false,
      canPublish: false,
      canViewRejectionReason: false,
      lifecycleNote: "Super Admin permissions are required to approve, reject, or publish products.",
    };
  }

  switch (status) {
    case "PENDING_APPROVAL":
      return {
        canApprove: true,
        canReject: true,
        canPublish: false,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
    case "APPROVED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: true,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
    case "DRAFT":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: false,
        lifecycleNote: "Product must be submitted for approval by the Product Manager before Admin review.",
      };
    case "PUBLISHED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: false,
        lifecycleNote: "Product is live in the customer storefront.",
      };
    case "REJECTED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: true,
        lifecycleNote: "Product was rejected. The Product Manager must update and resubmit it through the Product Manager workflow.",
      };
    case "ARCHIVED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: false,
        lifecycleNote: "Archived products are view-only.",
      };
    default:
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
  }
}
