import { z } from 'zod';
import {
  httpsImageUrlSchema,
  productSpecificationsSchema,
} from '../product/product.validator.js';

export const searchDiscoveryQuerySchema = z.object({
  keyword: z.string().optional(),
  category: z.string().optional(),
  merchant: z.string().optional(),
  limit: z
    .string()
    .optional()
    .default('20')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().min(1).max(100)),
});

export const externalIdParamSchema = z.object({
  externalId: z.string().min(1, 'External ID is required'),
});

export const importProductSchema = z.object({
  externalId: z.string().min(1, 'External product ID is required'),
});

const optionalNumericField = (schema: z.ZodNumber) =>
  z.preprocess(
    (val) => (val === undefined || val === null || val === '' ? undefined : val),
    z.coerce.number().pipe(schema).optional()
  );

export const serpapiDiscoveryPreviewSchema = z
  .object({
    query: z.string().trim().min(1, 'Search query is required').max(200),
    category: z.string().trim().min(1).optional(),
    categoryId: z.string().trim().min(1).optional(),
    minPrice: optionalNumericField(z.number().positive().finite()),
    maxPrice: optionalNumericField(z.number().positive().finite()),
    gl: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/, 'gl must be a 2-letter country code')
      .optional()
      .default('in'),
    hl: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}(?:-[a-zA-Z]{2})?$/, 'hl must be a valid language code')
      .optional()
      .default('en'),
    location: z.string().trim().min(1, 'location cannot be empty').max(120).optional(),
    currency: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{3}$/, 'currency must be a 3-letter code')
      .transform((val) => val.toUpperCase())
      .refine((val) => val === 'INR', 'Unsupported currency: Asli Cart currently supports INR only')
      .optional(),
    allowedMerchants: z.array(z.string().trim().min(1)).max(20).optional(),
    minRating: optionalNumericField(z.number().min(0).max(5)),
    maxProducts: z.preprocess(
      (val) => (val === undefined || val === null || val === '' ? 10 : val),
      z.coerce.number().int().min(1).max(50)
    ),
    pageToken: z.string().trim().min(1).max(500).optional(),
    start: optionalNumericField(z.number().int().min(0).max(500)),
    num: optionalNumericField(z.number().int().min(1).max(50)),
    maxSearchRequests: optionalNumericField(z.number().int().min(1).max(5)),
    maxProductLookups: optionalNumericField(z.number().int().min(0).max(25)),
  })
  .superRefine((data, ctx) => {
    if (!data.category && !data.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Either categoryId or category is required',
        path: ['categoryId'],
      });
    }
    if (
      data.minPrice !== undefined &&
      data.maxPrice !== undefined &&
      data.minPrice > data.maxPrice
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'minPrice cannot be greater than maxPrice',
        path: ['minPrice'],
      });
    }
  });

export const serpapiDiscoveryImportProductSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Product name must be at least 2 characters')
    .max(255, 'Product name cannot exceed 255 characters'),
  slug: z.string().trim().min(1).max(255).optional(),
  description: z.string().trim().max(10000, 'Description cannot exceed 10000 characters').optional(),
  brand: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? null : val),
    z.string().trim().max(100).nullable().optional()
  ),
  categoryId: z.string().trim().min(1, 'Category ID is required').max(100),
  mainImage: httpsImageUrlSchema,
  additionalImages: z
    .array(httpsImageUrlSchema)
    .max(20, 'Cannot exceed 20 additional images')
    .optional(),
  specifications: productSpecificationsSchema.optional(),
});

export const serpapiDiscoveryImportOfferSchema = z.object({
  merchantId: z.string().trim().min(1, 'Selected merchantId is required').max(100),
  merchantSlug: z.string().trim().min(1).max(100).optional(),
  title: z
    .string()
    .trim()
    .min(3, 'Offer title must be at least 3 characters')
    .max(255, 'Offer title cannot exceed 255 characters'),
  resolvedUrl: z
    .string()
    .trim()
    .url('Selected offer resolvedUrl must be a valid URL')
    .max(2048, 'URL cannot exceed 2048 characters'),
  sellingPrice: z.coerce
    .number()
    .positive('Selling price must be greater than zero')
    .finite('Selling price must be finite'),
  originalPrice: z.preprocess(
    (val) => (val === undefined || val === '' ? undefined : val),
    z.coerce.number().positive('Original price must be greater than zero').finite().nullable().optional()
  ),
  useSellingPriceAsOriginalPrice: z.boolean().optional().default(false),
  currency: z
    .string()
    .trim()
    .regex(/^[a-zA-Z]{3}$/, 'currency must be a 3-letter code')
    .transform((val) => val.toUpperCase())
    .refine((val) => val === 'INR', 'Unsupported currency: Asli Cart currently supports INR only')
    .optional()
    .default('INR'),
  couponCode: z.string().trim().max(50, 'Coupon code cannot exceed 50 characters').optional(),
  availability: z.enum(['IN_STOCK', 'OUT_OF_STOCK', 'PRE_ORDER']).optional().default('IN_STOCK'),
  googleProductId: z.string().trim().max(200).nullable().optional(),
  immersiveProductToken: z.string().trim().max(500).nullable().optional(),
  resolutionSource: z
    .enum(['direct_search_result', 'google_product_api', 'google_immersive_product_api'])
    .optional(),
});

export const serpapiDiscoveryImportSchema = z
  .object({
    mode: z.enum(['CREATE_NEW_PRODUCT', 'ATTACH_TO_EXISTING_PRODUCT']),
    existingProductId: z.string().trim().min(1).max(100).optional(),
    product: serpapiDiscoveryImportProductSchema.optional(),
    selectedOffer: serpapiDiscoveryImportOfferSchema,
  })
  .superRefine((data, ctx) => {
    if (data.mode === 'ATTACH_TO_EXISTING_PRODUCT') {
      if (!data.existingProductId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'existingProductId is required when mode is ATTACH_TO_EXISTING_PRODUCT',
          path: ['existingProductId'],
        });
      }
      if (data.product !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'product payload cannot be provided when attaching to an existing product',
          path: ['product'],
        });
      }
    } else if (data.mode === 'CREATE_NEW_PRODUCT') {
      if (!data.product) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'product payload is required when mode is CREATE_NEW_PRODUCT',
          path: ['product'],
        });
      }
      if (data.existingProductId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'existingProductId cannot be provided when mode is CREATE_NEW_PRODUCT',
          path: ['existingProductId'],
        });
      }
    }

    const { originalPrice, sellingPrice, useSellingPriceAsOriginalPrice } = data.selectedOffer;
    if (originalPrice === undefined || originalPrice === null) {
      if (!useSellingPriceAsOriginalPrice) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'originalPrice is required when omitted upstream; supply originalPrice explicitly or set useSellingPriceAsOriginalPrice=true',
          path: ['selectedOffer', 'originalPrice'],
        });
      }
    } else if (sellingPrice > originalPrice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Selling price cannot be greater than original price (cannot represent a discount)',
        path: ['selectedOffer', 'sellingPrice'],
      });
    }
  });

