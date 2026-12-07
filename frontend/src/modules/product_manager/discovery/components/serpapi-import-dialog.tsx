import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PackagePlus,
  Search,
  ShieldCheck,
} from "lucide-react";
import { getErrorMessage, isApiError } from "@/services/api/errors";
import { pmProductService } from "../../products/product.service";
import type { ProductCategorySummary } from "../../products/types";
import { serpapiHttpsImageSchema } from "../validators";
import type {
  SerpApiImportMode,
  SerpApiImportRequest,
  SerpApiImportResponse,
  SerpApiPreviewOfferCandidate,
  SerpApiPreviewProductGroup,
} from "../types";

interface SerpApiImportDialogProps {
  group: SerpApiPreviewProductGroup | null;
  selectedOffer: SerpApiPreviewOfferCandidate | null;
  categories: ProductCategorySummary[];
  isOpen: boolean;
  onClose: () => void;
  onConfirmImport: (payload: SerpApiImportRequest) => Promise<SerpApiImportResponse>;
  isImporting: boolean;
}

export function SerpApiImportDialog({
  group,
  selectedOffer,
  categories,
  isOpen,
  onClose,
  onConfirmImport,
  isImporting,
}: SerpApiImportDialogProps) {
  const [mode, setMode] = useState<SerpApiImportMode>("CREATE_NEW_PRODUCT");

  // New Product fields
  const [productName, setProductName] = useState("");
  const [productBrand, setProductBrand] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [mainImage, setMainImage] = useState("");
  const [description, setDescription] = useState("");

  // Attach to Existing Product fields
  const [existingProductId, setExistingProductId] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");

  // Offer pricing & options
  const [offerTitle, setOfferTitle] = useState("");
  const [originalPriceInput, setOriginalPriceInput] = useState("");
  const [useSellingPriceAsOriginalPrice, setUseSellingPriceAsOriginalPrice] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [availability, setAvailability] = useState<
    "IN_STOCK" | "OUT_OF_STOCK" | "PRE_ORDER"
  >("IN_STOCK");

  // Feedback states
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{
    message: string;
    isConflict: boolean;
  } | null>(null);
  const [importSuccess, setImportSuccess] = useState<SerpApiImportResponse | null>(null);

  useEffect(() => {
    if (!isOpen || !group || !selectedOffer) return;

    const suggestedMatch = group.grouping.matchedCatalogProduct;
    setMode(suggestedMatch ? "ATTACH_TO_EXISTING_PRODUCT" : "CREATE_NEW_PRODUCT");
    setExistingProductId(suggestedMatch?.id ?? "");
    setCatalogSearch("");

    setProductName(group.proposedProduct.name);
    setProductBrand(group.proposedProduct.brand ?? "");
    setCategoryId(group.proposedProduct.categoryId);
    setMainImage(
      group.proposedProduct.hasValidMainImage && group.proposedProduct.mainImage
        ? group.proposedProduct.mainImage
        : ""
    );
    setDescription("");

    setOfferTitle(group.proposedProduct.name.slice(0, 255));
    if (
      selectedOffer.originalPrice !== null &&
      selectedOffer.originalPrice >= selectedOffer.sellingPrice
    ) {
      setOriginalPriceInput(String(selectedOffer.originalPrice));
      setUseSellingPriceAsOriginalPrice(false);
    } else {
      setOriginalPriceInput("");
      setUseSellingPriceAsOriginalPrice(false);
    }
    setCouponCode("");
    setAvailability("IN_STOCK");

    setValidationError(null);
    setSubmitError(null);
    setImportSuccess(null);
  }, [isOpen, group, selectedOffer]);

  const catalogProductsQuery = useQuery({
    queryKey: ["pm", "products", "serpapi-import-picker", catalogSearch],
    queryFn: () =>
      pmProductService.listProducts({
        page: 1,
        limit: 15,
        search: catalogSearch.trim() || undefined,
      }),
    enabled: isOpen && mode === "ATTACH_TO_EXISTING_PRODUCT",
    staleTime: 30000,
  });

  if (!group || !selectedOffer) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setSubmitError(null);

    if (selectedOffer.previewAction === "SKIP_EXISTING_DUPLICATE_OFFER") {
      setValidationError(
        "This offer already has an active duplicate in the catalog and cannot be imported again."
      );
      return;
    }

    const trimmedOfferTitle = offerTitle.trim();
    if (trimmedOfferTitle.length < 3 || trimmedOfferTitle.length > 255) {
      setValidationError("Offer title must be between 3 and 255 characters.");
      return;
    }

    let resolvedOriginalPrice: number | null = null;
    if (!useSellingPriceAsOriginalPrice) {
      if (!originalPriceInput.trim()) {
        setValidationError(
          "Please enter Original Price (MRP >= selling price) or opt in to use selling price as MRP."
        );
        return;
      }
      const parsedOrig = Number(originalPriceInput);
      if (!Number.isFinite(parsedOrig) || parsedOrig <= 0) {
        setValidationError("Original price must be a positive number.");
        return;
      }
      if (parsedOrig < selectedOffer.sellingPrice) {
        setValidationError(
          `Original price (₹${parsedOrig.toLocaleString("en-IN")}) cannot be lower than selling price (₹${selectedOffer.sellingPrice.toLocaleString("en-IN")}).`
        );
        return;
      }
      resolvedOriginalPrice = parsedOrig;
    }

    let payload: SerpApiImportRequest;

    if (mode === "ATTACH_TO_EXISTING_PRODUCT") {
      if (!existingProductId.trim()) {
        setValidationError("Please select an existing catalog Product to attach this offer to.");
        return;
      }

      payload = {
        mode: "ATTACH_TO_EXISTING_PRODUCT",
        existingProductId: existingProductId.trim(),
        selectedOffer: {
          merchantId: selectedOffer.merchantId,
          merchantSlug: selectedOffer.merchantSlug,
          title: trimmedOfferTitle,
          resolvedUrl: selectedOffer.resolvedUrl,
          sellingPrice: selectedOffer.sellingPrice,
          ...(resolvedOriginalPrice !== null
            ? { originalPrice: resolvedOriginalPrice }
            : { originalPrice: null, useSellingPriceAsOriginalPrice: true }),
          currency: "INR",
          ...(couponCode.trim() ? { couponCode: couponCode.trim() } : {}),
          availability,
          googleProductId: selectedOffer.googleProductId,
          immersiveProductToken: selectedOffer.immersiveProductToken,
          resolutionSource: selectedOffer.resolutionSource,
        },
      };
    } else {
      const trimmedName = productName.trim();
      if (trimmedName.length < 2 || trimmedName.length > 255) {
        setValidationError("Product name must be between 2 and 255 characters.");
        return;
      }
      if (!categoryId.trim()) {
        setValidationError("Please select a category for the new product.");
        return;
      }
      const imageCheck = serpapiHttpsImageSchema.safeParse(mainImage);
      if (!imageCheck.success) {
        setValidationError(
          imageCheck.error.issues[0]?.message || "Valid HTTPS main image URL is required."
        );
        return;
      }

      payload = {
        mode: "CREATE_NEW_PRODUCT",
        product: {
          name: trimmedName,
          brand: productBrand.trim() || null,
          categoryId: categoryId.trim(),
          mainImage: imageCheck.data,
          ...(description.trim() ? { description: description.trim() } : {}),
        },
        selectedOffer: {
          merchantId: selectedOffer.merchantId,
          merchantSlug: selectedOffer.merchantSlug,
          title: trimmedOfferTitle,
          resolvedUrl: selectedOffer.resolvedUrl,
          sellingPrice: selectedOffer.sellingPrice,
          ...(resolvedOriginalPrice !== null
            ? { originalPrice: resolvedOriginalPrice }
            : { originalPrice: null, useSellingPriceAsOriginalPrice: true }),
          currency: "INR",
          ...(couponCode.trim() ? { couponCode: couponCode.trim() } : {}),
          availability,
          googleProductId: selectedOffer.googleProductId,
          immersiveProductToken: selectedOffer.immersiveProductToken,
          resolutionSource: selectedOffer.resolutionSource,
        },
      };
    }

    try {
      const result = await onConfirmImport(payload);
      setImportSuccess(result);
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      const isConflict = isApiError(err) && err.statusCode === 409;
      setSubmitError({ message: msg, isConflict });
    }
  };

  const quickCandidateProducts = [
    ...(group.grouping.matchedCatalogProduct ? [group.grouping.matchedCatalogProduct] : []),
    ...group.grouping.candidateDuplicateCatalogProducts.filter(
      (c) => c.id !== group.grouping.matchedCatalogProduct?.id
    ),
  ];

  const searchedCatalogProducts = (catalogProductsQuery.data?.items ?? []).filter(
    (p) => p.status !== "ARCHIVED"
  );

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !isImporting && onClose()}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <PackagePlus className="h-4 w-4 text-primary" />
            <span>Import Explicitly Selected Merchant Offer</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Imported products and offers are saved strictly in <strong>DRAFT</strong> status and
            require Super Admin approval before publishing.
          </DialogDescription>
        </DialogHeader>

        {importSuccess ? (
          <div className="space-y-4 py-2 text-xs">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 space-y-2">
              <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-semibold text-sm">
                <CheckCircle2 className="h-4 w-4" />
                <span>{importSuccess.message}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                <div className="rounded border bg-background p-2.5 space-y-1">
                  <span className="text-muted-foreground block">Product Record</span>
                  <p className="font-semibold text-foreground">{importSuccess.product.name}</p>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">
                      Status: {importSuccess.product.status}
                    </Badge>
                    <span className="text-muted-foreground font-mono text-[10px]">
                      {importSuccess.product.id}
                    </span>
                  </div>
                </div>
                <div className="rounded border bg-background p-2.5 space-y-1">
                  <span className="text-muted-foreground block">Offer Record</span>
                  <p className="font-semibold text-foreground">
                    ₹{Number(importSuccess.offer.sellingPrice).toLocaleString("en-IN")} (MRP ₹
                    {Number(importSuccess.offer.originalPrice).toLocaleString("en-IN")})
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px]">
                      Status: {importSuccess.offer.status}
                    </Badge>
                    <Badge variant="secondary" className="text-[10px]">
                      Affiliate: {importSuccess.affiliateConversion.conversionStatus}
                    </Badge>
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground break-all">
                Preserved Merchant URL: {importSuccess.affiliateConversion.originalUrlPreserved}
              </p>
            </div>

            <DialogFooter className="flex flex-wrap gap-2 justify-between sm:justify-end">
              <Button asChild variant="outline" size="sm">
                <Link href="/product-manager/products">Go to Products Queue</Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href="/product-manager/offers">Submit Offer for Approval</Link>
              </Button>
              <Button type="button" size="sm" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleConfirm} className="space-y-4 text-xs">
            {/* Explicitly Selected Seller Summary */}
            <div className="rounded-lg border border-border bg-secondary/30 p-3 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className="text-[10px] font-semibold">
                    Seller: {selectedOffer.merchantName}
                  </Badge>
                  <Badge variant="outline" className="text-[10px] font-mono">
                    {selectedOffer.canonicalKey}
                  </Badge>
                </div>
                <span className="font-bold text-sm text-foreground">
                  ₹{selectedOffer.sellingPrice.toLocaleString("en-IN")} {selectedOffer.currency || "INR"}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground break-all">
                {selectedOffer.resolvedUrl}
              </p>
            </div>

            {/* Import Mode Switch */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">Import Target Mode *</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setMode("CREATE_NEW_PRODUCT")}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    mode === "CREATE_NEW_PRODUCT"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:bg-muted/40"
                  }`}
                >
                  <p className="font-semibold text-foreground">CREATE_NEW_PRODUCT</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Creates a new Product + Offer both in DRAFT status.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("ATTACH_TO_EXISTING_PRODUCT")}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    mode === "ATTACH_TO_EXISTING_PRODUCT"
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:bg-muted/40"
                  }`}
                >
                  <p className="font-semibold text-foreground">ATTACH_TO_EXISTING_PRODUCT</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Adds a new DRAFT Offer without modifying existing Product status.
                  </p>
                </button>
              </div>
            </div>

            {/* Mode-Specific Product Configuration */}
            {mode === "ATTACH_TO_EXISTING_PRODUCT" ? (
              <div className="space-y-3 rounded-lg border border-border p-3 bg-background">
                <Label className="text-xs font-semibold block">
                  Select Target Catalog Product *
                </Label>

                {quickCandidateProducts.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-muted-foreground block">
                      Preview Suggested Catalog Matches:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {quickCandidateProducts.map((cand) => {
                        const isSelected = existingProductId === cand.id;
                        const isArchived = cand.status === "ARCHIVED";
                        return (
                          <button
                            key={cand.id}
                            type="button"
                            disabled={isArchived}
                            onClick={() => setExistingProductId(cand.id)}
                            className={`rounded-md border px-2.5 py-1.5 text-[11px] text-left transition-colors ${
                              isSelected
                                ? "border-primary bg-primary/10 text-primary font-semibold"
                                : "border-border hover:bg-muted/50"
                            } ${isArchived ? "opacity-50 cursor-not-allowed" : ""}`}
                          >
                            {cand.name} ({cand.status})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="catalog-product-search" className="text-[11px] text-muted-foreground">
                    Or Search Existing Catalog Products
                  </Label>
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      id="catalog-product-search"
                      placeholder="Filter existing products by name or brand..."
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      className="pl-8 h-8 text-xs"
                    />
                  </div>
                </div>

                <Select value={existingProductId} onValueChange={setExistingProductId}>
                  <SelectTrigger className="h-9 text-xs">
                    <SelectValue
                      placeholder={
                        catalogProductsQuery.isLoading
                          ? "Loading catalog products..."
                          : "Choose an existing catalog product..."
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {quickCandidateProducts.map((cand) =>
                      !searchedCatalogProducts.some((sp) => sp.id === cand.id) &&
                      cand.status !== "ARCHIVED" ? (
                        <SelectItem key={cand.id} value={cand.id}>
                          {cand.name} [{cand.status}]
                        </SelectItem>
                      ) : null
                    )}
                    {searchedCatalogProducts.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} [{p.status}]
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="space-y-3 rounded-lg border border-border p-3 bg-background">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="import-product-name" className="text-[11px]">
                      New Product Name *
                    </Label>
                    <Input
                      id="import-product-name"
                      value={productName}
                      onChange={(e) => setProductName(e.target.value)}
                      className="h-8 text-xs"
                      maxLength={255}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="import-product-brand" className="text-[11px]">
                      Brand
                    </Label>
                    <Input
                      id="import-product-brand"
                      value={productBrand}
                      onChange={(e) => setProductBrand(e.target.value)}
                      placeholder="e.g. Sony"
                      className="h-8 text-xs"
                      maxLength={100}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="import-product-category" className="text-[11px]">
                      Category *
                    </Label>
                    <Select value={categoryId} onValueChange={setCategoryId}>
                      <SelectTrigger id="import-product-category" className="h-8 text-xs">
                        <SelectValue placeholder="Select category" />
                      </SelectTrigger>
                      <SelectContent>
                        {categories.map((cat) => (
                          <SelectItem key={cat.id} value={cat.id}>
                            {cat.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="import-product-image" className="text-[11px]">
                      Main Image URL (HTTPS only, non-placeholder) *
                    </Label>
                    <Input
                      id="import-product-image"
                      value={mainImage}
                      onChange={(e) => setMainImage(e.target.value)}
                      placeholder="https://..."
                      className="h-8 text-xs"
                      maxLength={2048}
                    />
                    {!group.proposedProduct.hasValidMainImage && (
                      <p className="text-[11px] text-amber-600">
                        {group.proposedProduct.imageValidationReason ||
                          "No valid HTTPS image from SerpAPI preview. Please provide one manually."}
                      </p>
                    )}
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="import-product-desc" className="text-[11px]">
                      Description (Optional)
                    </Label>
                    <Input
                      id="import-product-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Optional catalog notes or summary..."
                      className="h-8 text-xs"
                      maxLength={1000}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Offer Details & Explicit MRP Policy */}
            <div className="space-y-3 rounded-lg border border-border p-3 bg-background">
              <span className="font-semibold text-xs block">Selected Offer Details</span>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="import-offer-title" className="text-[11px]">
                    Offer Title *
                  </Label>
                  <Input
                    id="import-offer-title"
                    value={offerTitle}
                    onChange={(e) => setOfferTitle(e.target.value)}
                    className="h-8 text-xs"
                    maxLength={255}
                  />
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">Selling Price (INR)</Label>
                  <div className="h-8 rounded-md border border-input bg-muted/40 px-2.5 flex items-center text-xs font-semibold">
                    ₹{selectedOffer.sellingPrice.toLocaleString("en-IN")}
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="import-offer-mrp" className="text-[11px]">
                    Original Price / MRP (₹) *
                  </Label>
                  <Input
                    id="import-offer-mrp"
                    type="number"
                    min={selectedOffer.sellingPrice}
                    step="0.01"
                    disabled={useSellingPriceAsOriginalPrice}
                    value={
                      useSellingPriceAsOriginalPrice
                        ? String(selectedOffer.sellingPrice)
                        : originalPriceInput
                    }
                    onChange={(e) => setOriginalPriceInput(e.target.value)}
                    placeholder={`>= ${selectedOffer.sellingPrice}`}
                    className="h-8 text-xs"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useSellingPriceAsOriginalPrice}
                  onChange={(e) => setUseSellingPriceAsOriginalPrice(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-input accent-primary"
                />
                <span>
                  Upstream MRP unavailable — explicitly use selling price (₹
                  {selectedOffer.sellingPrice.toLocaleString("en-IN")}) as Original Price (0%
                  discount)
                </span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="import-offer-coupon" className="text-[11px]">
                    Coupon Code (Optional)
                  </Label>
                  <Input
                    id="import-offer-coupon"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value)}
                    placeholder="e.g. SAVE10"
                    className="h-8 text-xs"
                    maxLength={50}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="import-offer-availability" className="text-[11px]">
                    Availability
                  </Label>
                  <Select
                    value={availability}
                    onValueChange={(v) =>
                      setAvailability(v as "IN_STOCK" | "OUT_OF_STOCK" | "PRE_ORDER")
                    }
                  >
                    <SelectTrigger id="import-offer-availability" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="IN_STOCK">IN_STOCK</SelectItem>
                      <SelectItem value="OUT_OF_STOCK">OUT_OF_STOCK</SelectItem>
                      <SelectItem value="PRE_ORDER">PRE_ORDER</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            {/* Governance Reminder */}
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-[11px] text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <strong>DRAFT Governance & Affiliate Preservation:</strong> Cuelinks link
                conversion runs automatically during import; if conversion fails, the verified
                merchant URL is preserved. Records remain in <strong>DRAFT</strong> status until
                submitted for Super Admin approval.
              </div>
            </div>

            {validationError && (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{validationError}</span>
              </div>
            )}

            {submitError && (
              <div
                className={`rounded-md border p-3 text-xs flex items-start gap-2 ${
                  submitError.isConflict
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                    : "border-destructive/30 bg-destructive/10 text-destructive"
                }`}
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    {submitError.isConflict ? "Duplicate or Concurrent Conflict" : "Import Failed"}
                  </p>
                  <p>{submitError.message}</p>
                </div>
              </div>
            )}

            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onClose}
                disabled={isImporting}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={isImporting} className="gap-1.5">
                {isImporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {isImporting
                    ? "Importing..."
                    : mode === "CREATE_NEW_PRODUCT"
                    ? "Create DRAFT Product & Offer"
                    : "Attach DRAFT Offer"}
                </span>
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
