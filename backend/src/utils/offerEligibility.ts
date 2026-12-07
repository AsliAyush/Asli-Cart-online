import { Prisma } from '@prisma/client';

/**
 * Shared Prisma filter matching offers eligible for public customer visibility
 * and valid product publication gating.
 */
export function buildEligibleOfferWhere(now: Date = new Date()): Prisma.OfferWhereInput {
  return {
    status: 'PUBLISHED',
    availability: 'IN_STOCK',
    OR: [{ endDate: null }, { endDate: { gte: now } }],
    sellingPrice: { gt: 0 },
    originalPrice: { gt: 0 },
    originalUrl: { not: '' },
    merchant: {
      isActive: true,
    },
  };
}

/**
 * Shared Prisma filter matching products visible in public customer listings,
 * detail lookups, and active category counts.
 */
export function buildCustomerVisibleProductWhere(
  now: Date = new Date()
): Prisma.ProductWhereInput {
  return {
    status: 'PUBLISHED',
    offers: {
      some: buildEligibleOfferWhere(now),
    },
  };
}

/**
 * Runtime check verifying all customer eligibility rules on an offer record:
 * - status === 'PUBLISHED'
 * - availability === 'IN_STOCK'
 * - endDate is null or >= current time
 * - active merchant (if merchant relation is loaded)
 * - positive sellingPrice <= originalPrice
 * - valid http/https originalUrl
 */
export function isOfferEligibleForCustomer(
  offer:
    | {
        status?: string | null;
        availability?: string | null;
        endDate?: Date | string | null;
        originalUrl?: string | null;
        sellingPrice?: number | string | { toNumber?: () => number } | null;
        originalPrice?: number | string | { toNumber?: () => number } | null;
        merchant?: { isActive?: boolean } | null;
      }
    | null
    | undefined,
  now: Date = new Date()
): boolean {
  if (!offer) return false;
  if (offer.status !== 'PUBLISHED') return false;
  if (offer.availability !== 'IN_STOCK') return false;
  if (offer.endDate && new Date(offer.endDate) < now) return false;
  if (!offer.merchant || offer.merchant.isActive === false) return false;

  const selling = Number(offer.sellingPrice);
  const original = Number(offer.originalPrice);
  if (
    !Number.isFinite(selling) ||
    !Number.isFinite(original) ||
    selling <= 0 ||
    original <= 0
  ) {
    return false;
  }
  if (selling > original) return false;

  if (!offer.originalUrl || typeof offer.originalUrl !== 'string' || !offer.originalUrl.trim()) {
    return false;
  }

  try {
    const parsed = new URL(offer.originalUrl.trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}
