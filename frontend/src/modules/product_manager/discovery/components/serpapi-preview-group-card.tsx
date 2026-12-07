import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  ImageOff,
  Link2,
  PlusCircle,
  ShieldAlert,
  Store,
} from "lucide-react";
import type {
  SerpApiPreviewOfferCandidate,
  SerpApiPreviewProductGroup,
} from "../types";

interface SerpApiPreviewGroupCardProps {
  group: SerpApiPreviewProductGroup;
  onSelectOfferForImport: (
    group: SerpApiPreviewProductGroup,
    offer: SerpApiPreviewOfferCandidate
  ) => void;
  isImporting: boolean;
}

function getConfidenceBadge(group: SerpApiPreviewProductGroup) {
  const { confidence, requiresManualReview } = group.grouping;
  if (confidence === "HIGH" && !requiresManualReview) {
    return (
      <Badge variant="success" className="text-[10px]">
        Catalog Match (HIGH)
      </Badge>
    );
  }
  if (requiresManualReview || confidence === "MEDIUM_AMBIGUOUS") {
    return (
      <Badge variant="deal" className="text-[10px]">
        Manual Review Recommended
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[10px]">
      New Catalog Candidate
    </Badge>
  );
}

export function SerpApiPreviewGroupCard({
  group,
  onSelectOfferForImport,
  isImporting,
}: SerpApiPreviewGroupCardProps) {
  const { proposedProduct, grouping, offers, offersSummary } = group;
  const attrs = proposedProduct.extractedAttributes;

  const attributeChips = [
    attrs.model && ["Model", attrs.model],
    attrs.storage && ["Storage", attrs.storage],
    attrs.ram && ["RAM", attrs.ram],
    attrs.color && ["Color", attrs.color],
    attrs.size && ["Size", attrs.size],
    attrs.edition && ["Edition", attrs.edition],
    attrs.gtin && ["GTIN", attrs.gtin],
  ].filter(Boolean) as Array<[string, string]>;

  return (
    <Card className="border-border overflow-hidden shadow-sm">
      <CardContent className="p-4 sm:p-5 space-y-4">
        {/* Top Product Header & Image */}
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="relative h-28 w-28 sm:h-32 sm:w-32 shrink-0 rounded-lg border border-border bg-muted/30 flex items-center justify-center overflow-hidden p-2">
            {proposedProduct.hasValidMainImage && proposedProduct.mainImage ? (
              <img
                src={proposedProduct.mainImage}
                alt={proposedProduct.name}
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center text-center text-[10px] text-amber-600 px-1 gap-1">
                <ImageOff className="h-5 w-5" />
                <span>HTTPS Image Required</span>
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {getConfidenceBadge(group)}
              {proposedProduct.brand && (
                <Badge variant="outline" className="text-[10px]">
                  Brand: {proposedProduct.brand}
                </Badge>
              )}
              <Badge variant="outline" className="text-[10px]">
                {offersSummary.newEligibleOffersCount} Eligible Offer
                {offersSummary.newEligibleOffersCount === 1 ? "" : "s"}
              </Badge>
              {offersSummary.duplicateExistingOffersCount > 0 && (
                <Badge variant="destructive" className="text-[10px]">
                  {offersSummary.duplicateExistingOffersCount} Duplicate
                  {offersSummary.duplicateExistingOffersCount === 1 ? "" : "s"} Found
                </Badge>
              )}
            </div>

            <h3 className="text-sm sm:text-base font-semibold text-foreground leading-snug">
              {proposedProduct.name}
            </h3>

            {!proposedProduct.hasValidMainImage && proposedProduct.imageValidationReason && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Preview image rejected ({proposedProduct.imageValidationReason}). Supply a valid
                  HTTPS image URL in the import dialog if creating a new product.
                </span>
              </div>
            )}

            {attributeChips.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {attributeChips.map(([label, value]) => (
                  <span
                    key={label}
                    className="rounded bg-secondary/70 px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <strong className="text-foreground">{label}:</strong> {value}
                  </span>
                ))}
              </div>
            )}

            {grouping.matchReasons.length > 0 && (
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {grouping.matchReasons.join(" • ")}
              </p>
            )}
          </div>
        </div>

        {/* Existing Catalog Match & Duplicate Candidate Summary */}
        {(grouping.matchedCatalogProduct ||
          grouping.candidateDuplicateCatalogProducts.length > 0) && (
          <div className="rounded-lg border border-primary/25 bg-primary/5 p-3 text-xs space-y-2">
            {grouping.matchedCatalogProduct && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Link2 className="h-4 w-4 text-primary shrink-0" />
                  <span className="font-semibold text-foreground">
                    Matched Existing Product:
                  </span>
                  <span className="truncate font-medium text-primary">
                    {grouping.matchedCatalogProduct.name}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    ({grouping.matchedCatalogProduct.slug})
                  </span>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  Status: {grouping.matchedCatalogProduct.status}
                </Badge>
              </div>
            )}

            {grouping.candidateDuplicateCatalogProducts.length > 0 && (
              <div className="text-[11px] text-muted-foreground space-y-1">
                <p className="font-semibold text-foreground flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                  <span>Potential Catalog Matches (Verify Before Creating New Product):</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {grouping.candidateDuplicateCatalogProducts.map((cand) => (
                    <Badge key={cand.id} variant="outline" className="text-[10px]">
                      {cand.name} [{cand.status}]
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Seller / Merchant Offers Table (Explicit Selection Only) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Store className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Verified Merchant Offers ({offers.length}) — Select One Explicitly</span>
            </span>
            {offersSummary.lowestPrice !== null && (
              <span className="text-[11px] text-muted-foreground">
                Range: ₹{offersSummary.lowestPrice.toLocaleString("en-IN")}
                {offersSummary.highestPrice &&
                offersSummary.highestPrice !== offersSummary.lowestPrice
                  ? ` – ₹${offersSummary.highestPrice.toLocaleString("en-IN")}`
                  : ""}
              </span>
            )}
          </div>

          <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
            {offers.map((offer) => {
              const isDuplicate = offer.previewAction === "SKIP_EXISTING_DUPLICATE_OFFER";
              const hasOriginalPrice =
                offer.originalPrice !== null && offer.originalPrice > offer.sellingPrice;
              const discountPct = hasOriginalPrice
                ? Math.round(
                    ((offer.originalPrice! - offer.sellingPrice) / offer.originalPrice!) * 100
                  )
                : 0;

              return (
                <div
                  key={`${offer.merchantId}:${offer.canonicalKey}`}
                  className={`p-3 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs ${
                    isDuplicate ? "bg-destructive/5" : "bg-background"
                  }`}
                >
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="text-[10px] font-semibold">
                        {offer.merchantName}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {offer.canonicalKey}
                      </span>
                      <Badge variant="outline" className="text-[9px]">
                        {offer.resolutionSource.replaceAll("_", " ")}
                      </Badge>
                      {isDuplicate ? (
                        <Badge variant="destructive" className="text-[10px]">
                          Duplicate Active Offer
                        </Badge>
                      ) : (
                        <Badge variant="success" className="text-[10px] gap-1">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Eligible</span>
                        </Badge>
                      )}
                    </div>

                    <p
                      className="font-medium text-foreground line-clamp-1"
                      title={offer.sourceMetadata.rawSellerName || offer.merchantName}
                    >
                      {offer.sourceMetadata.rawSellerName || offer.merchantName}
                      {offer.sourceMetadata.tag ? ` • ${offer.sourceMetadata.tag}` : ""}
                    </p>

                    {isDuplicate && offer.duplicateOffer && (
                      <p className="text-[11px] text-destructive flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Already exists in catalog (Offer {offer.duplicateOffer.id}, Status:{" "}
                          <strong>{offer.duplicateOffer.status}</strong>, Product:{" "}
                          {offer.duplicateOffer.productId}). Cannot import duplicate active offer.
                        </span>
                      </p>
                    )}

                    {offer.discoveredProductHint && (
                      <p className="text-[11px] text-muted-foreground">
                        Discovery history ref: {offer.discoveredProductHint.externalId} (
                        {offer.discoveredProductHint.imported ? "previously imported" : "unimported"})
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 shrink-0">
                    <div className="text-right">
                      <div className="flex items-baseline gap-1.5 justify-end">
                        <span className="text-sm font-bold text-foreground">
                          ₹{offer.sellingPrice.toLocaleString("en-IN")}
                        </span>
                        {hasOriginalPrice ? (
                          <span className="text-[11px] text-muted-foreground line-through">
                            ₹{offer.originalPrice!.toLocaleString("en-IN")}
                          </span>
                        ) : (
                          <span className="text-[10px] text-amber-600 font-medium">
                            MRP omitted
                          </span>
                        )}
                      </div>
                      {discountPct > 0 && (
                        <span className="text-[10px] text-emerald-600 font-semibold">
                          {discountPct}% off
                        </span>
                      )}
                    </div>

                    <a
                      href={offer.resolvedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 px-2 py-1 rounded border border-border"
                      title="Open merchant URL in new tab"
                    >
                      <span>Inspect</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>

                    <Button
                      type="button"
                      size="sm"
                      variant={isDuplicate ? "outline" : "default"}
                      disabled={isDuplicate || isImporting}
                      onClick={() => onSelectOfferForImport(group, offer)}
                      className="h-8 text-xs gap-1.5"
                    >
                      <PlusCircle className="h-3.5 w-3.5" />
                      <span>{isDuplicate ? "Duplicate Offer" : "Select & Import"}</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
