"use client";

import React, { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useProductDetails,
  useProductRejectionReason,
} from "../hooks/use-admin-products";
import {
  getProductAllowedActions,
  getProductStatusBadgeConfig,
} from "../product-workflow";
import {
  ProductActionDialog,
  type ProductApprovalActionType,
} from "./product-action-dialog";
import { useAuthStore } from "@/stores/auth-store";
import { getErrorMessage } from "@/services/api/errors";
import {
  Package,
  Tag,
  TrendingDown,
  User,
  Calendar,
  Store,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Globe,
  ListChecks,
  ExternalLink,
} from "lucide-react";

interface ProductDetailsDialogProps {
  productId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ProductDetailsDialog({
  productId,
  open,
  onOpenChange,
}: ProductDetailsDialogProps) {
  const user = useAuthStore((state) => state.user);
  const { data: product, isLoading, isError, error } = useProductDetails(productId);
  const [actionType, setActionType] = useState<ProductApprovalActionType | null>(null);
  const [isActionOpen, setIsActionOpen] = useState(false);

  const isSuperAdmin = user?.role === "SUPER_ADMIN";
  const shouldFetchRejectionReason =
    Boolean(open && product && product.status === "REJECTED" && isSuperAdmin);

  const { data: auditRejectionReason, isLoading: isLoadingRejectionReason } =
    useProductRejectionReason(product?.id, shouldFetchRejectionReason);

  if (!productId) return null;

  const badgeCfg = getProductStatusBadgeConfig(product?.status);
  const allowed = getProductAllowedActions(product?.status, user?.role);
  const resolvedRejectionReason =
    product?.rejectionReason || auditRejectionReason || null;

  const specificationEntries =
    product?.specifications && typeof product.specifications === "object"
      ? Object.entries(product.specifications)
      : [];

  const triggerAction = (nextAction: ProductApprovalActionType) => {
    setActionType(nextAction);
    setIsActionOpen(true);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between gap-4 pr-6">
              <div>
                <DialogTitle className="text-lg">Product Details &amp; Oversight</DialogTitle>
                <DialogDescription className="text-xs font-mono">
                  ID: {productId}
                </DialogDescription>
              </div>
              {product && (
                <Badge variant={badgeCfg.variant} className={badgeCfg.className}>
                  {badgeCfg.label}
                </Badge>
              )}
            </div>
          </DialogHeader>

          {isLoading ? (
            <div className="space-y-4 py-4">
              <div className="flex gap-4">
                <Skeleton className="h-28 w-28 rounded-lg" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-5 w-48" />
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-4 w-64" />
                </div>
              </div>
            </div>
          ) : isError || !product ? (
            <div className="p-4 rounded-lg border border-destructive/30 bg-destructive/10 text-destructive text-xs flex items-start gap-2 my-2">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{getErrorMessage(error || new Error("Product details unavailable"))}</span>
            </div>
          ) : (
            <div className="space-y-5 py-2">
              {/* Rejection Reason Banner (for REJECTED products) */}
              {product.status === "REJECTED" && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3.5 text-xs space-y-1.5">
                  <div className="flex items-center gap-2 font-semibold text-destructive">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>Rejection Details</span>
                  </div>
                  {!isSuperAdmin ? (
                    <p className="text-[11px] text-muted-foreground">
                      Audit log metadata is restricted to authorized Super Admin users.
                    </p>
                  ) : isLoadingRejectionReason ? (
                    <Skeleton className="h-8 w-full" />
                  ) : resolvedRejectionReason ? (
                    <p className="p-2.5 rounded bg-background/80 border border-destructive/20 font-mono text-[11px] text-foreground break-words">
                      &quot;{resolvedRejectionReason}&quot;
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      No rejection reason was found in recent audit log entries.
                    </p>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    Rejected products can only be edited and resubmitted by the Product Manager through the Product Manager workflow.
                  </p>
                </div>
              )}

              {/* Lifecycle Guidance Banner when no Admin approval/publish action applies */}
              {allowed.lifecycleNote && product.status !== "REJECTED" && (
                <div className="p-3 rounded-lg bg-muted/40 border text-[11px] text-muted-foreground">
                  {allowed.lifecycleNote}
                </div>
              )}

              {/* Header info */}
              <div className="flex flex-col sm:flex-row gap-4 p-4 rounded-lg bg-muted/30 border">
                <div className="h-28 w-28 rounded-lg overflow-hidden border bg-background shrink-0 flex items-center justify-center">
                  {product.mainImage ? (
                    <img
                      src={product.mainImage}
                      alt={product.name}
                      className="h-full w-full object-contain p-1"
                    />
                  ) : (
                    <Package className="h-10 w-10 text-muted-foreground/40" />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className="text-[10px]">
                      {product.category?.name || "Uncategorized"}
                    </Badge>
                    {product.brand && (
                      <span className="text-xs font-semibold text-muted-foreground">
                        Brand: {product.brand}
                      </span>
                    )}
                  </div>
                  <h3 className="text-base font-bold text-foreground leading-snug">
                    {product.name}
                  </h3>
                  <p className="text-xs text-muted-foreground font-mono truncate">
                    Slug: {product.slug}
                  </p>
                  {product.description ? (
                    <p className="text-xs text-muted-foreground pt-1 whitespace-pre-line">
                      {product.description}
                    </p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground italic pt-1">
                      No product description provided.
                    </p>
                  )}
                </div>
              </div>

              {/* Meta attributes */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 rounded-md border bg-card">
                  <div className="flex items-center gap-1.5 text-muted-foreground mb-1">
                    <User className="h-3.5 w-3.5" />
                    <span>Created By</span>
                  </div>
                  <p className="font-medium text-foreground truncate">
                    {product.createdBy?.fullName || "System Admin"}
                  </p>
                </div>

                <div className="p-2.5 rounded-md border bg-card">
                  <div className="flex items-center gap-1.5 text-muted-foreground mb-1">
                    <Calendar className="h-3.5 w-3.5" />
                    <span>Created</span>
                  </div>
                  <p className="font-medium text-foreground">
                    {new Date(product.createdAt).toLocaleDateString()}
                  </p>
                </div>

                <div className="p-2.5 rounded-md border bg-card">
                  <div className="flex items-center gap-1.5 text-muted-foreground mb-1">
                    <Calendar className="h-3.5 w-3.5" />
                    <span>Last Updated</span>
                  </div>
                  <p className="font-medium text-foreground">
                    {new Date(product.updatedAt).toLocaleDateString()}
                  </p>
                  {product.updatedBy?.fullName && (
                    <p className="text-[10px] text-muted-foreground truncate">
                      by {product.updatedBy.fullName}
                    </p>
                  )}
                </div>

                <div className="p-2.5 rounded-md border bg-card">
                  <div className="flex items-center gap-1.5 text-muted-foreground mb-1">
                    <Tag className="h-3.5 w-3.5" />
                    <span>Merchant Deals</span>
                  </div>
                  <p className="font-medium text-foreground">
                    {product.offers?.length || 0} offers
                  </p>
                </div>
              </div>

              {/* Specifications */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <ListChecks className="h-4 w-4 text-primary" />
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Specifications
                  </h4>
                </div>
                {specificationEntries.length === 0 ? (
                  <div className="p-3 rounded-lg border border-dashed text-center text-xs text-muted-foreground">
                    No structured specifications recorded.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {specificationEntries.map(([key, val]) => (
                      <div
                        key={key}
                        className="p-2.5 rounded-md border bg-card flex items-center justify-between gap-2"
                      >
                        <span className="text-muted-foreground capitalize truncate">
                          {key}
                        </span>
                        <span className="font-medium text-foreground truncate">
                          {String(val)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Associated Merchant Offers */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Store className="h-4 w-4 text-primary" />
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Associated Merchant Deals ({product.offers?.length || 0})
                  </h4>
                </div>

                {!product.offers || product.offers.length === 0 ? (
                  <div className="p-4 rounded-lg border border-dashed text-center text-xs text-muted-foreground">
                    No merchant offers linked to this product yet.
                  </div>
                ) : (
                  <div className="border rounded-lg divide-y bg-card text-xs">
                    {product.offers.map((offer) => (
                      <div key={offer.id} className="p-3 flex items-center justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-foreground truncate">
                              {offer.merchant?.name || "Merchant"}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {offer.status}
                            </Badge>
                          </div>
                          <p className="text-muted-foreground truncate text-[11px] mt-0.5">
                            {offer.title}
                          </p>
                          {offer.originalUrl && (
                            <a
                              href={offer.originalUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline mt-0.5"
                            >
                              Merchant Link <ExternalLink className="h-2.5 w-2.5" />
                            </a>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-sm font-bold text-foreground">
                            {offer.currency || "INR"} {Number(offer.sellingPrice).toLocaleString()}
                          </div>
                          <span className="text-[11px] text-muted-foreground line-through">
                            {offer.currency || "INR"} {Number(offer.originalPrice).toLocaleString()}
                          </span>
                          {Number(offer.discountPercentage) > 0 && (
                            <span className="text-[11px] text-emerald-600 font-semibold ml-1.5">
                              {Number(offer.discountPercentage)}% OFF
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Price History Preview */}
              {product.priceHistories && product.priceHistories.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <TrendingDown className="h-4 w-4 text-primary" />
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Recent Benchmark Pricing Records
                    </h4>
                  </div>
                  <div className="border rounded-lg divide-y bg-card text-xs">
                    {product.priceHistories.slice(0, 5).map((history) => (
                      <div key={history.id} className="p-2.5 flex items-center justify-between">
                        <span className="text-muted-foreground">
                          {new Date(history.recordedAt).toLocaleDateString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        <div className="flex items-center gap-3">
                          <Badge variant="secondary" className="font-mono text-[10px]">
                            {history.source}
                          </Badge>
                          <span className="font-bold text-foreground">
                            ₹{Number(history.price).toLocaleString()}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {product && (allowed.canApprove || allowed.canReject || allowed.canPublish) && (
            <DialogFooter className="border-t pt-3 gap-2">
              {allowed.canReject && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => triggerAction("reject")}
                >
                  <XCircle className="h-3.5 w-3.5 mr-1.5" />
                  Reject
                </Button>
              )}
              {allowed.canApprove && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => triggerAction("approve")}
                >
                  <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                  Approve
                </Button>
              )}
              {allowed.canPublish && (
                <Button
                  type="button"
                  size="sm"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white"
                  onClick={() => triggerAction("publish")}
                >
                  <Globe className="h-3.5 w-3.5 mr-1.5" />
                  Publish
                </Button>
              )}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {product && (
        <ProductActionDialog
          product={product}
          action={actionType}
          open={isActionOpen}
          onOpenChange={setIsActionOpen}
        />
      )}
    </>
  );
}
