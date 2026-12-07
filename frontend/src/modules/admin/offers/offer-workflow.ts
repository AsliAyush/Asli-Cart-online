import type { OfferStatus } from "./types";

export interface OfferAllowedActions {
  canApprove: boolean;
  canReject: boolean;
  canPublish: boolean;
  canPause: boolean;
  canExpire: boolean;
  canViewRejectionReason: boolean;
  lifecycleNote: string | null;
}

export function getOfferAllowedActions(
  status?: OfferStatus | string | null,
  userRole?: string | null
): OfferAllowedActions {
  const isSuperAdmin = userRole === "SUPER_ADMIN";

  if (!isSuperAdmin) {
    return {
      canApprove: false,
      canReject: false,
      canPublish: false,
      canPause: false,
      canExpire: false,
      canViewRejectionReason: false,
      lifecycleNote: "Super Admin permissions are required to approve, reject, publish, pause, or expire offers.",
    };
  }

  switch (status) {
    case "PENDING_APPROVAL":
      return {
        canApprove: true,
        canReject: true,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
    case "APPROVED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: true,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
    case "PUBLISHED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: true,
        canExpire: true,
        canViewRejectionReason: false,
        lifecycleNote: "Offer is live on the customer storefront.",
      };
    case "PAUSED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: true,
        canViewRejectionReason: false,
        lifecycleNote: "Paused offers can be retired (expired) by Admin or updated and resubmitted by a Product Manager.",
      };
    case "DRAFT":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: false,
        lifecycleNote: "Offer is in DRAFT status. The Product Manager must submit it for approval first.",
      };
    case "REJECTED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: true,
        lifecycleNote: "Offer was rejected. A Product Manager must update and resubmit it for review.",
      };
    case "EXPIRED":
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: false,
        lifecycleNote: "Expired offers are retired and cannot be modified by Admin.",
      };
    default:
      return {
        canApprove: false,
        canReject: false,
        canPublish: false,
        canPause: false,
        canExpire: false,
        canViewRejectionReason: false,
        lifecycleNote: null,
      };
  }
}
