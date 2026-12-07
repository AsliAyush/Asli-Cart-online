"use client";

import React, { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  useApproveOffer,
  useExpireOffer,
  usePauseOffer,
  usePublishOffer,
  useRejectOffer,
} from "../hooks/use-admin-offers";
import { getOfferAllowedActions } from "../offer-workflow";
import type { AdminOfferListItem } from "../types";
import { validateRejectionReason } from "../../approval-utils";
import { useAuthStore } from "@/stores/auth-store";
import { getErrorMessage } from "@/services/api/errors";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Globe,
  Info,
  Loader2,
  PauseCircle,
  XCircle,
} from "lucide-react";

export type OfferLifecycleActionType =
  | "approve"
  | "reject"
  | "publish"
  | "pause"
  | "expire";

interface OfferStatusModalProps {
  offer: AdminOfferListItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialAction?: OfferLifecycleActionType | null;
}

export function OfferStatusModal({
  offer,
  open,
  onOpenChange,
  initialAction = null,
}: OfferStatusModalProps) {
  const user = useAuthStore((state) => state.user);
  const approveMutation = useApproveOffer();
  const rejectMutation = useRejectOffer();
  const publishMutation = usePublishOffer();
  const pauseMutation = usePauseOffer();
  const expireMutation = useExpireOffer();

  const [selectedAction, setSelectedAction] =
    useState<OfferLifecycleActionType | null>(null);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirmRejectStep, setConfirmRejectStep] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedAction(initialAction || null);
      setReason("");
      setTouched(false);
      setConfirmRejectStep(false);
      setApiError(null);
    }
  }, [open, offer?.id, initialAction]);

  if (!offer) return null;

  const allowed = getOfferAllowedActions(offer.status, user?.role);
  const isPendingMutation =
    approveMutation.isPending ||
    rejectMutation.isPending ||
    publishMutation.isPending ||
    pauseMutation.isPending ||
    expireMutation.isPending;

  const reasonValidation = validateRejectionReason(reason);

  const handleClose = (nextOpen: boolean) => {
    if (!isPendingMutation) {
      onOpenChange(nextOpen);
    }
  };

  const isActionPermitted = (act: OfferLifecycleActionType): boolean => {
    switch (act) {
      case "approve":
        return allowed.canApprove;
      case "reject":
        return allowed.canReject;
      case "publish":
        return allowed.canPublish;
      case "pause":
        return allowed.canPause;
      case "expire":
        return allowed.canExpire;
    }
  };

  const activeAction =
    selectedAction && isActionPermitted(selectedAction) ? selectedAction : null;

  const executeNonRejectAction = async (
    act: Exclude<OfferLifecycleActionType, "reject">
  ) => {
    setApiError(null);
    try {
      if (act === "approve") {
        await approveMutation.mutateAsync(offer.id);
      } else if (act === "publish") {
        await publishMutation.mutateAsync(offer.id);
      } else if (act === "pause") {
        await pauseMutation.mutateAsync(offer.id);
      } else if (act === "expire") {
        await expireMutation.mutateAsync(offer.id);
      }
      onOpenChange(false);
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  const handleConfirmReject = async () => {
    setTouched(true);
    setApiError(null);
    if (!reasonValidation.valid) {
      setConfirmRejectStep(false);
      return;
    }

    try {
      await rejectMutation.mutateAsync({
        id: offer.id,
        reason: reasonValidation.trimmed,
      });
      onOpenChange(false);
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-md bg-amber-500/10 text-amber-600">
              <Clock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-lg">Offer Approval &amp; Lifecycle</DialogTitle>
              <DialogDescription className="text-xs truncate">
                {offer.title}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 py-2 text-xs">
          {/* Current State Info */}
          <div className="p-3 rounded-lg bg-muted/40 border flex items-center justify-between">
            <div>
              <span className="text-muted-foreground block text-[11px]">
                Current Lifecycle State
              </span>
              <span className="font-bold text-foreground text-sm">
                {offer.status}
              </span>
            </div>
            <div className="text-right">
              <span className="text-muted-foreground block text-[11px]">
                Merchant
              </span>
              <span className="font-semibold text-foreground">
                {offer.merchant?.name}
              </span>
            </div>
          </div>

          {apiError && (
            <div
              role="alert"
              className="p-3 rounded-md bg-destructive/10 border border-destructive/30 text-destructive flex items-start gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{apiError}</span>
            </div>
          )}

          {/* Show rejection reason if offer is REJECTED */}
          {offer.status === "REJECTED" && offer.rejectionReason && (
            <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 space-y-1">
              <span className="font-semibold text-destructive block">
                Recorded Rejection Reason
              </span>
              <p className="font-mono text-[11px] text-foreground break-words">
                &quot;{offer.rejectionReason}&quot;
              </p>
            </div>
          )}

          {/* Lifecycle Note */}
          {allowed.lifecycleNote && !activeAction && (
            <div className="p-3 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-blue-300 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 mt-0.5" />
              <span className="text-[11px] leading-relaxed">
                {allowed.lifecycleNote}
              </span>
            </div>
          )}

          {/* Action Selection */}
          {!activeAction && (
            <div className="space-y-2 pt-1">
              {allowed.canApprove && (
                <Button
                  type="button"
                  className="w-full justify-start text-xs h-9"
                  onClick={() => {
                    setApiError(null);
                    setSelectedAction("approve");
                  }}
                  disabled={isPendingMutation}
                >
                  <CheckCircle2 className="h-4 w-4 mr-2" />
                  Approve Offer (Move to APPROVED)
                </Button>
              )}

              {allowed.canReject && (
                <Button
                  type="button"
                  variant="destructive"
                  className="w-full justify-start text-xs h-9"
                  onClick={() => {
                    setApiError(null);
                    setSelectedAction("reject");
                  }}
                  disabled={isPendingMutation}
                >
                  <XCircle className="h-4 w-4 mr-2" />
                  Reject Offer with Reason
                </Button>
              )}

              {allowed.canPublish && (
                <Button
                  type="button"
                  className="w-full justify-start text-xs h-9 bg-emerald-600 hover:bg-emerald-700 text-white"
                  onClick={() => {
                    setApiError(null);
                    setSelectedAction("publish");
                  }}
                  disabled={isPendingMutation}
                >
                  <Globe className="h-4 w-4 mr-2" />
                  Publish Approved Offer to Storefront
                </Button>
              )}

              {allowed.canPause && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-start text-xs h-9 text-amber-600 hover:text-amber-700"
                  onClick={() => {
                    setApiError(null);
                    setSelectedAction("pause");
                  }}
                  disabled={isPendingMutation}
                >
                  <PauseCircle className="h-4 w-4 mr-2" />
                  Pause Published Offer
                </Button>
              )}

              {allowed.canExpire && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-start text-xs h-9 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setApiError(null);
                    setSelectedAction("expire");
                  }}
                  disabled={isPendingMutation}
                >
                  <XCircle className="h-4 w-4 mr-2" />
                  Mark Offer as Expired
                </Button>
              )}
            </div>
          )}

          {/* Confirmation / Form for Selected Action */}
          {activeAction === "approve" && (
            <div className="p-3 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-blue-300 space-y-1.5">
              <p className="font-semibold">Confirm Offer Approval</p>
              <p className="text-[11px] leading-relaxed">
                Approving transitions this offer from <strong>PENDING_APPROVAL</strong> to <strong>APPROVED</strong>. It will remain hidden until explicitly published.
              </p>
            </div>
          )}

          {activeAction === "publish" && (
            <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 space-y-1.5">
              <p className="font-semibold">Confirm Offer Publication</p>
              <p className="text-[11px] leading-relaxed">
                Publishing makes this deal eligible for customer visibility and affiliate click redirection (selling price ₹{Number(offer.sellingPrice).toLocaleString()}).
              </p>
            </div>
          )}

          {activeAction === "pause" && (
            <div className="p-3 rounded-md bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 space-y-1.5">
              <p className="font-semibold">Confirm Pausing Offer</p>
              <p className="text-[11px] leading-relaxed">
                Pausing removes this offer from active customer visibility temporarily.
              </p>
            </div>
          )}

          {activeAction === "expire" && (
            <div className="p-3 rounded-md bg-muted border space-y-1.5">
              <p className="font-semibold text-foreground">Confirm Expiring Offer</p>
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Expiring retires this offer permanently from customer listings.
              </p>
            </div>
          )}

          {activeAction === "reject" && !confirmRejectStep && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="offer-rejection-reason"
                  className="font-semibold text-foreground"
                >
                  Rejection Reason <span className="text-destructive">*</span>
                </label>
                <span className="text-[11px] text-muted-foreground">
                  {reason.trim().length}/500
                </span>
              </div>
              <textarea
                id="offer-rejection-reason"
                rows={4}
                maxLength={500}
                value={reason}
                disabled={isPendingMutation}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (!touched) setTouched(true);
                  if (apiError) setApiError(null);
                }}
                placeholder="State clearly why this offer is rejected (e.g., merchant price mismatch, broken product URL, expired coupon)..."
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              {touched && !reasonValidation.valid && (
                <p className="text-[11px] text-destructive font-medium">
                  {reasonValidation.error}
                </p>
              )}
            </div>
          )}

          {activeAction === "reject" && confirmRejectStep && reasonValidation.valid && (
            <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 space-y-1.5">
              <p className="font-semibold text-destructive">
                Confirm Offer Rejection
              </p>
              <p className="text-[11px] text-muted-foreground">
                Offer will move to <strong>REJECTED</strong> with reason:
              </p>
              <p className="p-2 rounded bg-background border border-destructive/20 font-mono text-[11px] text-foreground break-words">
                &quot;{reasonValidation.trimmed}&quot;
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="pt-2 gap-2 sm:gap-0">
          {!activeAction ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => handleClose(false)}
              disabled={isPendingMutation}
            >
              Close
            </Button>
          ) : activeAction === "reject" ? (
            confirmRejectStep ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmRejectStep(false)}
                  disabled={isPendingMutation}
                >
                  Edit Reason
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={handleConfirmReject}
                  disabled={isPendingMutation}
                >
                  {isPendingMutation && (
                    <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  )}
                  Confirm Reject Offer
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectedAction(null);
                    setApiError(null);
                  }}
                  disabled={isPendingMutation}
                >
                  Back
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={isPendingMutation || !reasonValidation.valid}
                  onClick={() => {
                    setTouched(true);
                    if (reasonValidation.valid) {
                      setConfirmRejectStep(true);
                    }
                  }}
                >
                  Review &amp; Confirm Rejection
                </Button>
              </>
            )
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSelectedAction(null);
                  setApiError(null);
                }}
                disabled={isPendingMutation}
              >
                Back
              </Button>
              <Button
                type="button"
                size="sm"
                className={
                  activeAction === "publish"
                    ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                    : ""
                }
                onClick={() => executeNonRejectAction(activeAction)}
                disabled={isPendingMutation}
              >
                {isPendingMutation && (
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                )}
                {activeAction === "approve" && "Confirm Approve"}
                {activeAction === "publish" && "Confirm Publish"}
                {activeAction === "pause" && "Confirm Pause"}
                {activeAction === "expire" && "Confirm Expire"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
