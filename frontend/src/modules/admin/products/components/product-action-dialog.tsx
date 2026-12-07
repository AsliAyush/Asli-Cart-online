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
import { Badge } from "@/components/ui/badge";
import {
  useApproveProduct,
  usePublishProduct,
  useRejectProduct,
} from "../hooks/use-admin-products";
import type { AdminProductListItem } from "../types";
import { validateRejectionReason } from "../../approval-utils";
import { getProductStatusBadgeConfig } from "../product-workflow";
import { getErrorMessage } from "@/services/api/errors";
import {
  AlertCircle,
  CheckCircle2,
  Globe,
  Loader2,
  XCircle,
} from "lucide-react";

export type ProductApprovalActionType = "approve" | "reject" | "publish";

interface ProductActionDialogProps {
  product: Pick<AdminProductListItem, "id" | "name" | "status" | "brand"> | null;
  action: ProductApprovalActionType | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}

export function ProductActionDialog({
  product,
  action,
  open,
  onOpenChange,
  onSuccess,
}: ProductActionDialogProps) {
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirmRejectStep, setConfirmRejectStep] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const approveMutation = useApproveProduct();
  const rejectMutation = useRejectProduct();
  const publishMutation = usePublishProduct();

  useEffect(() => {
    if (open) {
      setReason("");
      setTouched(false);
      setConfirmRejectStep(false);
      setApiError(null);
    }
  }, [open, product?.id, action]);

  if (!product || !action) return null;

  const isPending =
    approveMutation.isPending ||
    rejectMutation.isPending ||
    publishMutation.isPending;

  const reasonValidation = validateRejectionReason(reason);
  const statusBadge = getProductStatusBadgeConfig(product.status);

  const handleClose = (nextOpen: boolean) => {
    if (!isPending) {
      onOpenChange(nextOpen);
    }
  };

  const handleConfirmApproveOrPublish = async () => {
    setApiError(null);
    try {
      if (action === "approve") {
        await approveMutation.mutateAsync(product.id);
      } else if (action === "publish") {
        await publishMutation.mutateAsync(product.id);
      }
      onOpenChange(false);
      onSuccess?.();
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  const handleProceedToRejectConfirmation = () => {
    setTouched(true);
    setApiError(null);
    if (!reasonValidation.valid) {
      return;
    }
    setConfirmRejectStep(true);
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
        id: product.id,
        reason: reasonValidation.trimmed,
      });
      onOpenChange(false);
      onSuccess?.();
    } catch (err) {
      setApiError(getErrorMessage(err));
    }
  };

  const headerConfig =
    action === "approve"
      ? {
          title: "Approve Product",
          description: "Move this product from Pending Review to Approved status.",
          icon: CheckCircle2,
          iconClass: "bg-blue-500/10 text-blue-600",
        }
      : action === "publish"
      ? {
          title: "Publish Product to Storefront",
          description: "Make this approved product visible to public customers.",
          icon: Globe,
          iconClass: "bg-emerald-500/10 text-emerald-600",
        }
      : {
          title: "Reject Product",
          description: "Return this product with a mandatory rejection reason.",
          icon: XCircle,
          iconClass: "bg-destructive/10 text-destructive",
        };

  const HeaderIcon = headerConfig.icon;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-md ${headerConfig.iconClass}`}>
              <HeaderIcon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base">{headerConfig.title}</DialogTitle>
              <DialogDescription className="text-xs">
                {headerConfig.description}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 py-1 text-xs">
          {/* Product Summary */}
          <div className="p-3 rounded-lg bg-muted/40 border space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-foreground line-clamp-1">
                {product.name}
              </span>
              <Badge variant={statusBadge.variant} className={`text-[10px] shrink-0 ${statusBadge.className}`}>
                {statusBadge.label}
              </Badge>
            </div>
            {product.brand && (
              <p className="text-[11px] text-muted-foreground">
                Brand: {product.brand}
              </p>
            )}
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

          {action === "approve" && (
            <div className="p-3 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-blue-300 leading-relaxed">
              Approving moves this product to <strong className="font-semibold">APPROVED</strong> status. It will remain hidden from customers until a Super Admin explicitly publishes it.
            </div>
          )}

          {action === "publish" && (
            <div className="p-3 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 leading-relaxed">
              Publishing transitions this product to <strong className="font-semibold">PUBLISHED</strong> status. Products must have a valid name and HTTPS main image to pass backend publication checks.
            </div>
          )}

          {action === "reject" && !confirmRejectStep && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="product-rejection-reason"
                  className="font-semibold text-foreground"
                >
                  Rejection Reason <span className="text-destructive">*</span>
                </label>
                <span className="text-[11px] text-muted-foreground">
                  {reason.trim().length}/500
                </span>
              </div>
              <textarea
                id="product-rejection-reason"
                rows={4}
                maxLength={500}
                value={reason}
                disabled={isPending}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (!touched) setTouched(true);
                  if (apiError) setApiError(null);
                }}
                placeholder="Explain clearly what the Product Manager needs to fix (e.g., incorrect model title, low-resolution image, mismatched specifications)..."
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              {touched && !reasonValidation.valid && (
                <p className="text-[11px] text-destructive font-medium">
                  {reasonValidation.error}
                </p>
              )}
            </div>
          )}

          {action === "reject" && confirmRejectStep && reasonValidation.valid && (
            <div className="space-y-3">
              <div className="p-3 rounded-md bg-destructive/10 border border-destructive/30 space-y-1.5">
                <p className="font-semibold text-destructive">
                  Confirm Product Rejection
                </p>
                <p className="text-[11px] text-muted-foreground">
                  This product will be marked <strong>REJECTED</strong> and logged to the Audit Log with the following reason:
                </p>
                <p className="p-2 rounded bg-background border border-destructive/20 font-mono text-[11px] text-foreground break-words">
                  &quot;{reasonValidation.trimmed}&quot;
                </p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          {action === "reject" && confirmRejectStep ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmRejectStep(false)}
                disabled={isPending}
              >
                Edit Reason
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleConfirmReject}
                disabled={isPending}
              >
                {isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                Confirm Reject Product
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleClose(false)}
                disabled={isPending}
              >
                Cancel
              </Button>

              {action === "approve" && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleConfirmApproveOrPublish}
                  disabled={isPending}
                >
                  {isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  Confirm Approve
                </Button>
              )}

              {action === "publish" && (
                <Button
                  type="button"
                  size="sm"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  onClick={handleConfirmApproveOrPublish}
                  disabled={isPending}
                >
                  {isPending && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
                  Confirm Publish
                </Button>
              )}

              {action === "reject" && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={handleProceedToRejectConfirmation}
                  disabled={isPending || !reasonValidation.valid}
                >
                  Review &amp; Confirm Rejection
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
