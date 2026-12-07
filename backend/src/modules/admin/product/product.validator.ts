import { z } from 'zod';

export const listAdminProductsQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .default('1')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().min(1)),
  limit: z
    .string()
    .optional()
    .default('10')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().min(1).max(100)),
  categoryId: z.string().optional(),
  status: z
    .enum([
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED',
      'PUBLISHED',
      'REJECTED',
      'ARCHIVED',
    ])
    .optional(),
  brand: z.string().optional(),
  search: z.string().optional(),
  isAssignedToSmm: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => (val === undefined ? undefined : val === 'true')),
});

export const adminProductIdParamSchema = z.object({
  id: z.string().min(1, 'Product ID is required'),
});

export const rejectProductSchema = z
  .object({
    reason: z.string().max(500, 'Rejection reason cannot exceed 500 characters').optional(),
    rejectionReason: z.string().max(500, 'Rejection reason cannot exceed 500 characters').optional(),
  })
  .refine(
    (data) =>
      Boolean(
        (data.reason && data.reason.trim().length > 0) ||
          (data.rejectionReason && data.rejectionReason.trim().length > 0)
      ),
    {
      message: 'Rejection reason is required',
      path: ['reason'],
    }
  );

export type ListAdminProductsQueryInput = z.infer<typeof listAdminProductsQuerySchema>;
export type AdminProductIdParamInput = z.infer<typeof adminProductIdParamSchema>;
export type RejectProductInput = z.infer<typeof rejectProductSchema>;
