import { z } from "zod";
import type { SerpApiPreviewRequest } from "./types";

export const SERPAPI_VERIFIED_MERCHANT_OPTIONS = [
  { slug: "amazon", label: "Amazon India" },
  { slug: "flipkart", label: "Flipkart" },
  { slug: "myntra", label: "Myntra" },
  { slug: "ajio", label: "AJIO" },
  { slug: "tatacliq", label: "Tata CLiQ" },
  { slug: "croma", label: "Croma" },
] as const;

export const serpapiPreviewFormSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1, "Search query is required")
      .max(200, "Search query cannot exceed 200 characters"),
    categoryId: z.string().trim().optional(),
    category: z.string().trim().optional(),
    location: z.string().trim().max(120, "Location cannot exceed 120 characters").optional(),
    minPrice: z
      .union([z.number().positive("Min price must be positive"), z.undefined()])
      .optional(),
    maxPrice: z
      .union([z.number().positive("Max price must be positive"), z.undefined()])
      .optional(),
    minRating: z
      .union([
        z.number().min(0, "Min rating cannot be below 0").max(5, "Min rating cannot exceed 5"),
        z.undefined(),
      ])
      .optional(),
    gl: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/, "gl must be a 2-letter country code")
      .optional(),
    hl: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}(?:-[a-zA-Z]{2})?$/, "hl must be a valid language code")
      .optional(),
    maxProducts: z.number().int().min(1).max(50).optional(),
    num: z.number().int().min(1).max(50).optional(),
    maxSearchRequests: z.number().int().min(1).max(5).optional(),
    maxProductLookups: z.number().int().min(0).max(25).optional(),
    allowedMerchants: z.array(z.string().trim().min(1)).max(20).optional(),
  })
  .superRefine((data, ctx) => {
    if (!data.categoryId && !data.category) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Please select a catalog category",
        path: ["categoryId"],
      });
    }
    if (
      data.minPrice !== undefined &&
      data.maxPrice !== undefined &&
      data.minPrice > data.maxPrice
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Min price cannot be greater than max price",
        path: ["minPrice"],
      });
    }
  });

export const serpapiHttpsImageSchema = z
  .string()
  .trim()
  .min(1, "Product main image URL is required")
  .max(2048, "Image URL cannot exceed 2048 characters")
  .url("Main image must be a valid URL")
  .refine(
    (url) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:") return false;
        const host = parsed.hostname.toLowerCase();
        return !host.includes("via.placeholder.com") && !host.includes("placeholder.com");
      } catch {
        return false;
      }
    },
    { message: "Main image must be a valid non-placeholder HTTPS image URL" }
  );

export function normalizeSerpApiPreviewPayload(
  input: SerpApiPreviewRequest
): SerpApiPreviewRequest {
  return {
    query: input.query.trim(),
    ...(input.categoryId ? { categoryId: input.categoryId.trim() } : {}),
    ...(!input.categoryId && input.category ? { category: input.category.trim() } : {}),
    ...(input.location?.trim() ? { location: input.location.trim() } : {}),
    currency: "INR",
    ...(input.minPrice !== undefined && Number.isFinite(input.minPrice)
      ? { minPrice: input.minPrice }
      : {}),
    ...(input.maxPrice !== undefined && Number.isFinite(input.maxPrice)
      ? { maxPrice: input.maxPrice }
      : {}),
    ...(input.minRating !== undefined && Number.isFinite(input.minRating)
      ? { minRating: input.minRating }
      : {}),
    ...(input.allowedMerchants && input.allowedMerchants.length > 0
      ? { allowedMerchants: input.allowedMerchants }
      : {}),
    ...(input.gl?.trim() ? { gl: input.gl.trim().toLowerCase() } : { gl: "in" }),
    ...(input.hl?.trim() ? { hl: input.hl.trim().toLowerCase() } : { hl: "en" }),
    ...(input.maxProducts ? { maxProducts: input.maxProducts } : {}),
    ...(input.pageToken?.trim() ? { pageToken: input.pageToken.trim() } : {}),
    ...(input.start !== undefined ? { start: input.start } : {}),
    ...(input.num ? { num: input.num } : {}),
    ...(input.maxSearchRequests ? { maxSearchRequests: input.maxSearchRequests } : {}),
    ...(input.maxProductLookups !== undefined ? { maxProductLookups: input.maxProductLookups } : {}),
  };
}
