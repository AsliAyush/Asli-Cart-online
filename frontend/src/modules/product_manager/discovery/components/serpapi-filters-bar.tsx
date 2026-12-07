import React, { useState, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Search,
  RotateCcw,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  MapPin,
  Loader2,
  AlertCircle,
} from "lucide-react";
import type { ProductCategorySummary } from "../../products/types";
import type { SerpApiPreviewRequest } from "../types";
import {
  SERPAPI_VERIFIED_MERCHANT_OPTIONS,
  serpapiPreviewFormSchema,
} from "../validators";

interface SerpApiFiltersBarProps {
  categories: ProductCategorySummary[];
  isCategoriesLoading: boolean;
  isLoading: boolean;
  onSearch: (payload: SerpApiPreviewRequest) => void;
  onReset: () => void;
}

export function SerpApiFiltersBar({
  categories,
  isCategoriesLoading,
  isLoading,
  onSearch,
  onReset,
}: SerpApiFiltersBarProps) {
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [location, setLocation] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [minRating, setMinRating] = useState("");
  const [allowedMerchants, setAllowedMerchants] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [gl, setGl] = useState("in");
  const [hl, setHl] = useState("en");
  const [maxProducts, setMaxProducts] = useState("10");
  const [num, setNum] = useState("20");
  const [maxSearchRequests, setMaxSearchRequests] = useState("1");
  const [maxProductLookups, setMaxProductLookups] = useState("10");

  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!categoryId && categories.length > 0) {
      const elec = categories.find((c) => c.slug === "electronics");
      setCategoryId((elec ?? categories[0]).id);
    }
  }, [categories, categoryId]);

  const toggleMerchant = (slug: string) => {
    setAllowedMerchants((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug]
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const parsedMinPrice = minPrice.trim() ? Number(minPrice) : undefined;
    const parsedMaxPrice = maxPrice.trim() ? Number(maxPrice) : undefined;
    const parsedMinRating = minRating.trim() ? Number(minRating) : undefined;
    const parsedMaxProducts = maxProducts.trim() ? Number(maxProducts) : 10;
    const parsedNum = num.trim() ? Number(num) : 20;
    const parsedMaxSearch = maxSearchRequests.trim() ? Number(maxSearchRequests) : 1;
    const parsedMaxLookups = maxProductLookups.trim() ? Number(maxProductLookups) : 10;

    const candidate = {
      query: query.trim(),
      categoryId: categoryId || undefined,
      location: location.trim() || undefined,
      minPrice: Number.isFinite(parsedMinPrice) ? parsedMinPrice : undefined,
      maxPrice: Number.isFinite(parsedMaxPrice) ? parsedMaxPrice : undefined,
      minRating: Number.isFinite(parsedMinRating) ? parsedMinRating : undefined,
      gl: gl.trim() || "in",
      hl: hl.trim() || "en",
      maxProducts: Number.isFinite(parsedMaxProducts) ? parsedMaxProducts : 10,
      num: Number.isFinite(parsedNum) ? parsedNum : 20,
      maxSearchRequests: Number.isFinite(parsedMaxSearch) ? parsedMaxSearch : 1,
      maxProductLookups: Number.isFinite(parsedMaxLookups) ? parsedMaxLookups : 10,
      allowedMerchants: allowedMerchants.length > 0 ? allowedMerchants : undefined,
    };

    const parsed = serpapiPreviewFormSchema.safeParse(candidate);
    if (!parsed.success) {
      setValidationError(
        parsed.error.issues[0]?.message || "Please check your search filters."
      );
      return;
    }

    onSearch({
      ...parsed.data,
      currency: "INR",
      start: 0,
    });
  };

  const handleResetAll = () => {
    setQuery("");
    setLocation("");
    setMinPrice("");
    setMaxPrice("");
    setMinRating("");
    setAllowedMerchants([]);
    setGl("in");
    setHl("en");
    setMaxProducts("10");
    setNum("20");
    setMaxSearchRequests("1");
    setMaxProductLookups("10");
    setValidationError(null);
    onReset();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="bg-card p-4 rounded-xl border border-border shadow-sm space-y-3"
    >
      {/* Primary Search Row */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-5 space-y-1">
          <Label htmlFor="serpapi-query" className="text-[11px] text-muted-foreground">
            Product Search Query *
          </Label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              id="serpapi-query"
              placeholder="e.g. Sony WH-1000XM5 Black, iPhone 15 128GB..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9 h-9 text-xs"
              maxLength={200}
            />
          </div>
        </div>

        <div className="md:col-span-3 space-y-1">
          <Label htmlFor="serpapi-category" className="text-[11px] text-muted-foreground">
            Target Catalog Category *
          </Label>
          <Select
            value={categoryId}
            onValueChange={setCategoryId}
            disabled={isCategoriesLoading || categories.length === 0}
          >
            <SelectTrigger id="serpapi-category" className="h-9 text-xs">
              <SelectValue
                placeholder={
                  isCategoriesLoading
                    ? "Loading categories..."
                    : "Select catalog category"
                }
              />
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

        <div className="md:col-span-2 space-y-1">
          <Label htmlFor="serpapi-location" className="text-[11px] text-muted-foreground">
            Location (Optional)
          </Label>
          <div className="relative">
            <MapPin className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              id="serpapi-location"
              placeholder="e.g. Mumbai, India"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="pl-8 h-9 text-xs"
              maxLength={120}
            />
          </div>
        </div>

        <div className="md:col-span-2 flex items-center gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={isLoading || categories.length === 0}
            className="h-9 flex-1 gap-1.5 text-xs"
          >
            {isLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            <span>{isLoading ? "Searching..." : "Preview"}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleResetAll}
            disabled={isLoading}
            className="h-9 px-2.5 shrink-0"
            title="Clear search and filters"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Price, Rating & Merchant Filters */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1 items-center">
        <div className="lg:col-span-5 grid grid-cols-4 gap-2">
          <div className="space-y-1">
            <Label htmlFor="serpapi-min-price" className="text-[10px] text-muted-foreground">
              Min ₹ Price
            </Label>
            <Input
              id="serpapi-min-price"
              type="number"
              min={1}
              step="1"
              placeholder="e.g. 5000"
              value={minPrice}
              onChange={(e) => setMinPrice(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-max-price" className="text-[10px] text-muted-foreground">
              Max ₹ Price
            </Label>
            <Input
              id="serpapi-max-price"
              type="number"
              min={1}
              step="1"
              placeholder="e.g. 50000"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-min-rating" className="text-[10px] text-muted-foreground">
              Min Rating
            </Label>
            <Input
              id="serpapi-min-rating"
              type="number"
              min={0}
              max={5}
              step="0.1"
              placeholder="4.0"
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[10px] text-muted-foreground block">Currency</Label>
            <div className="h-8 rounded-md border border-input bg-muted/50 px-2.5 flex items-center justify-between text-xs font-medium text-foreground">
              <span>INR</span>
              <Badge variant="outline" className="text-[9px] px-1 py-0">
                ₹ Only
              </Badge>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground font-medium mr-1">
              Allowed Stores:
            </span>
            {SERPAPI_VERIFIED_MERCHANT_OPTIONS.map((m) => {
              const selected = allowedMerchants.includes(m.slug);
              return (
                <button
                  key={m.slug}
                  type="button"
                  onClick={() => toggleMerchant(m.slug)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                    selected
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-background text-muted-foreground border-border hover:text-foreground hover:bg-muted/50"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowAdvanced((v) => !v)}
            className="h-7 px-2 text-[11px] text-muted-foreground gap-1"
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>Quota & Locale</span>
            {showAdvanced ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </Button>
        </div>
      </div>

      {/* Advanced Quota & Locale Parameters */}
      {showAdvanced && (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 pt-2 border-t border-border">
          <div className="space-y-1">
            <Label htmlFor="serpapi-gl" className="text-[10px] text-muted-foreground">
              Country (`gl`)
            </Label>
            <Input
              id="serpapi-gl"
              value={gl}
              onChange={(e) => setGl(e.target.value)}
              maxLength={2}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-hl" className="text-[10px] text-muted-foreground">
              Language (`hl`)
            </Label>
            <Input
              id="serpapi-hl"
              value={hl}
              onChange={(e) => setHl(e.target.value)}
              maxLength={5}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-max-products" className="text-[10px] text-muted-foreground">
              Max Groups (1-50)
            </Label>
            <Input
              id="serpapi-max-products"
              type="number"
              min={1}
              max={50}
              value={maxProducts}
              onChange={(e) => setMaxProducts(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-num" className="text-[10px] text-muted-foreground">
              Page Size (`num`, 1-50)
            </Label>
            <Input
              id="serpapi-num"
              type="number"
              min={1}
              max={50}
              value={num}
              onChange={(e) => setNum(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-max-search" className="text-[10px] text-muted-foreground">
              Search Calls (1-5)
            </Label>
            <Input
              id="serpapi-max-search"
              type="number"
              min={1}
              max={5}
              value={maxSearchRequests}
              onChange={(e) => setMaxSearchRequests(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="serpapi-max-lookups" className="text-[10px] text-muted-foreground">
              Seller Lookups (0-25)
            </Label>
            <Input
              id="serpapi-max-lookups"
              type="number"
              min={0}
              max={25}
              value={maxProductLookups}
              onChange={(e) => setMaxProductLookups(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
        </div>
      )}

      {validationError && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{validationError}</span>
        </div>
      )}
    </form>
  );
}
