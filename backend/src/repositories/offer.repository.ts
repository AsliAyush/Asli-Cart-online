import prisma from '../infra/database/prisma.js';
import { Prisma } from '@prisma/client';
import { canonicalizeMerchantUrl } from '../utils/discoveryValidation.js';
import {
  extractMerchantCanonicalIdentity,
  type MerchantCanonicalIdentity,
} from '../utils/merchantCanonicalIdentity.js';

export type OfferDbClient = typeof prisma | Prisma.TransactionClient;

export class OfferRepository {
  async findMany(params: {
    page: number;
    limit: number;
    productId?: string;
    merchantId?: string;
    status?: string;
    search?: string;
  }) {
    const { page, limit, productId, merchantId, status, search } = params;
    const skip = (page - 1) * limit;

    const where: Prisma.OfferWhereInput = {};

    if (productId) where.productId = productId;
    if (merchantId) where.merchantId = merchantId;
    if (status) where.status = status;

    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { product: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.offer.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          product: {
            select: { id: true, name: true, slug: true, mainImage: true },
          },
          merchant: {
            select: { id: true, name: true, slug: true, logoUrl: true },
          },
          createdBy: {
            select: { id: true, fullName: true, email: true },
          },
        },
      }),
      prisma.offer.count({ where }),
    ]);

    return { items, total };
  }

  async findById(id: string, db: OfferDbClient = prisma) {
    return db.offer.findUnique({
      where: { id },
      include: {
        product: true,
        merchant: true,
        createdBy: {
          select: { id: true, fullName: true, email: true },
        },
        priceHistories: {
          orderBy: { recordedAt: 'desc' },
          take: 10,
        },
        affiliateLinks: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  /**
   * Shared duplicate offer lookup using merchant canonical identity across both manual Offer
   * workflows, resubmissions, and Discovery imports.
   *
   * Uses deterministic primary-key keyset pagination (`id ASC` with `id > lastId`) in bounded
   * 200-row batches so deletions or URL edits in earlier batches never cause skipped rows.
   * Matches the planned partial unique index lifecycle by excluding `REJECTED` and `EXPIRED`
   * offers by default.
   */
  async findDuplicateByCanonicalIdentity(params: {
    merchantId: string;
    merchantSlug: string;
    canonicalIdentity: MerchantCanonicalIdentity;
    rawUrl?: string;
    excludeOfferId?: string;
    excludeStatuses?: string[];
    db?: OfferDbClient;
  }): Promise<{ id: string; productId: string; originalUrl: string; status: string } | null> {
    const {
      merchantId,
      merchantSlug,
      canonicalIdentity,
      rawUrl,
      excludeOfferId,
      excludeStatuses = ['REJECTED', 'EXPIRED'],
      db = prisma,
    } = params;

    // 1. Indexed fast-path lookup for offers with persisted confirmed canonicalKey
    if (canonicalIdentity.isConfirmedProductUrl && canonicalIdentity.canonicalKey) {
      const indexedMatch = await db.offer.findFirst({
        where: {
          merchantId,
          canonicalKey: canonicalIdentity.canonicalKey,
          ...(excludeOfferId ? { id: { not: excludeOfferId } } : {}),
          ...(excludeStatuses.length > 0 ? { status: { notIn: excludeStatuses } } : {}),
        },
        select: {
          id: true,
          productId: true,
          originalUrl: true,
          status: true,
        },
      });

      if (indexedMatch) {
        return indexedMatch;
      }
    }

    // 2. Legacy fallback scan ONLY for rows where canonicalKey IS NULL
    // Derive the narrowest merchant identifier token for DB pre-filtering (e.g. Amazon ASIN or Flipkart itmId)
    let idFilterToken = '';
    if (canonicalIdentity.extractedIdentifier) {
      const pidIdx = canonicalIdentity.extractedIdentifier.indexOf(':pid:');
      idFilterToken =
        pidIdx >= 0
          ? canonicalIdentity.extractedIdentifier.slice(0, pidIdx)
          : canonicalIdentity.extractedIdentifier;
    }

    const batchSize = 200;
    let lastId: string | null = null;

    while (true) {
      const andConditions: Prisma.OfferWhereInput[] = [{ canonicalKey: null }];
      if (excludeOfferId) {
        andConditions.push({ id: { not: excludeOfferId } });
      }
      if (lastId) {
        andConditions.push({ id: { gt: lastId } });
      }
      if (idFilterToken) {
        andConditions.push({
          OR: [
            { originalUrl: { contains: idFilterToken, mode: 'insensitive' } },
            // Retain percent-encoded legacy rows that might encode characters inside the identifier
            { originalUrl: { contains: '%' } },
          ],
        });
      }

      const where: Prisma.OfferWhereInput = {
        merchantId,
        ...(excludeStatuses.length > 0 ? { status: { notIn: excludeStatuses } } : {}),
        AND: andConditions,
      };

      const batch = await db.offer.findMany({
        where,
        take: batchSize,
        orderBy: { id: 'asc' },
        select: {
          id: true,
          productId: true,
          originalUrl: true,
          status: true,
        },
      });

      for (const candidate of batch) {
        try {
          const candidateIdentity = extractMerchantCanonicalIdentity(
            candidate.originalUrl,
            merchantSlug
          );
          if (
            candidateIdentity.canonicalKey === canonicalIdentity.canonicalKey &&
            candidateIdentity.isConfirmedProductUrl === canonicalIdentity.isConfirmedProductUrl
          ) {
            return candidate;
          }
        } catch {
          // Safely ignore legacy/malformed candidate URLs unless canonicalized raw URL matches directly
          try {
            if (canonicalizeMerchantUrl(candidate.originalUrl) === canonicalIdentity.canonicalUrl) {
              return candidate;
            }
          } catch {
            if (rawUrl && candidate.originalUrl.trim() === rawUrl.trim()) {
              return candidate;
            }
          }
        }
      }

      if (batch.length < batchSize) {
        break;
      }

      lastId = batch[batch.length - 1].id;
    }

    return null;
  }

  /**
   * Preserved wrapper for backward-compatible callers expecting canonical URL lookup.
   */
  async findDuplicateByCanonicalUrl(
    merchantId: string,
    rawUrl: string,
    canonicalUrl: string,
    db: OfferDbClient = prisma,
    merchantSlug?: string
  ): Promise<{ id: string; productId: string; originalUrl: string; status: string } | null> {
    if (merchantSlug) {
      const identity = extractMerchantCanonicalIdentity(rawUrl, merchantSlug);
      return this.findDuplicateByCanonicalIdentity({
        merchantId,
        merchantSlug,
        canonicalIdentity: identity,
        rawUrl,
        db,
      });
    }

    let pathToken = '';
    try {
      const parsed = new URL(canonicalUrl);
      if (parsed.pathname && parsed.pathname !== '/') {
        pathToken = parsed.pathname;
      }
    } catch {
      pathToken = '';
    }

    const where: Prisma.OfferWhereInput = {
      merchantId,
      ...(pathToken
        ? {
            originalUrl: {
              contains: pathToken,
              mode: 'insensitive',
            },
          }
        : {}),
    };

    const batchSize = 200;
    let skip = 0;

    while (true) {
      const batch = await db.offer.findMany({
        where,
        skip,
        take: batchSize,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          productId: true,
          originalUrl: true,
          status: true,
        },
      });

      for (const candidate of batch) {
        try {
          if (canonicalizeMerchantUrl(candidate.originalUrl) === canonicalUrl) {
            return candidate;
          }
        } catch {
          if (candidate.originalUrl.trim() === rawUrl.trim()) {
            return candidate;
          }
        }
      }

      if (batch.length < batchSize) {
        break;
      }

      skip += batchSize;
    }

    return null;
  }

  async create(
    data: {
      productId: string;
      merchantId: string;
      title: string;
      originalPrice: number;
      sellingPrice: number;
      discountPercentage: number;
      currency?: string;
      couponCode?: string;
      originalUrl: string;
      canonicalKey?: string | null;
      canonicalUrl?: string | null;
      affiliateUrl?: string | null;
      affiliateProvider?: string;
      conversionStatus?: string;
      isAffiliated?: boolean;
      lastConvertedAt?: Date;
      conversionError?: string | null;
      availability?: string;
      status?: string;
      priceVerifiedAt?: Date;
      priceSource?: string;
      startDate?: Date;
      endDate?: Date;
      createdById: string;
    },
    db: OfferDbClient = prisma
  ) {
    return db.offer.create({
      data: {
        productId: data.productId,
        merchantId: data.merchantId,
        title: data.title,
        originalPrice: data.originalPrice,
        sellingPrice: data.sellingPrice,
        discountPercentage: data.discountPercentage,
        currency: data.currency || 'INR',
        couponCode: data.couponCode,
        originalUrl: data.originalUrl,
        canonicalKey: data.canonicalKey ?? null,
        canonicalUrl: data.canonicalUrl ?? null,
        affiliateUrl: data.affiliateUrl,
        affiliateProvider: data.affiliateProvider || 'CUELINKS',
        conversionStatus: data.conversionStatus || 'NOT_CONVERTED',
        isAffiliated: data.isAffiliated || false,
        lastConvertedAt: data.lastConvertedAt,
        conversionError: data.conversionError,
        availability: data.availability || 'IN_STOCK',
        status: data.status || 'DRAFT',
        priceVerifiedAt: data.priceVerifiedAt || new Date(),
        priceSource: data.priceSource || 'manual',
        startDate: data.startDate,
        endDate: data.endDate,
        createdById: data.createdById,
      },
      include: {
        product: true,
        merchant: true,
      },
    });
  }

  async update(
    id: string,
    data: Prisma.OfferUpdateInput,
    db: OfferDbClient = prisma
  ) {
    return db.offer.update({
      where: { id },
      data,
      include: {
        product: true,
        merchant: true,
      },
    });
  }

  async count(where?: Prisma.OfferWhereInput): Promise<number> {
    return prisma.offer.count({ where });
  }
}

export const offerRepository = new OfferRepository();
