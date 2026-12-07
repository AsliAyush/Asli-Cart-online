import { z } from 'zod';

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

