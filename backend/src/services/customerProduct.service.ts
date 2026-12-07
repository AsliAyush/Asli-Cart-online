import prisma from '../infra/database/prisma.js';
import { Prisma } from '@prisma/client';
import { AppError } from '../utils/appError.js';
import {
  buildCustomerVisibleProductWhere,
  buildEligibleOfferWhere,
  isOfferEligibleForCustomer,
} from '../utils/offerEligibility.js';

export interface ListCustomerProductsParams {
  page: number;
  limit: number;
  search?: string;
  brand?: string;
  category?: string; // slug or ID
  merchant?: string; // slug or ID
  minPrice?: number;
  maxPrice?: number;
  minDiscount?: number;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'discount_desc';
}

export class CustomerProductService {
  async listProducts(params: ListCustomerProductsParams) {
    const {
      page,
      limit,
      search,
      brand,
      category,
      merchant,
      minPrice,
      maxPrice,
      minDiscount,
      sort = 'newest',
    } = params;

    const skip = (page - 1) * limit;

    // Strict filter: Customers only see PUBLISHED products that have active eligible PUBLISHED offers
    const now = new Date();
    const baseEligibleOfferWhere = buildEligibleOfferWhere(now);
    const extraOfferConditions: Prisma.OfferWhereInput[] = [];

    if (merchant) {
      extraOfferConditions.push({
        merchant: {
          OR: [{ slug: merchant }, { id: merchant }],
        },
      });
    }

    if (typeof minPrice === 'number') {
      extraOfferConditions.push({ sellingPrice: { gte: minPrice } });
    }

    if (typeof maxPrice === 'number') {
      extraOfferConditions.push({ sellingPrice: { lte: maxPrice } });
    }

    if (typeof minDiscount === 'number') {
      extraOfferConditions.push({ discountPercentage: { gte: minDiscount } });
    }

    const offerFilter: Prisma.OfferWhereInput =
      extraOfferConditions.length > 0
        ? { AND: [baseEligibleOfferWhere, ...extraOfferConditions] }
        : baseEligibleOfferWhere;

    const where: Prisma.ProductWhereInput = {
      status: 'PUBLISHED',
      offers: {
        some: offerFilter,
      },
    };

    if (brand) {
      where.brand = { contains: brand, mode: 'insensitive' };
    }

    if (category) {
      where.category = {
        OR: [{ slug: category }, { id: category }],
      };
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
      ];
    }

    let orderBy: Prisma.ProductOrderByWithRelationInput = { createdAt: 'desc' };
    if (sort === 'newest') {
      orderBy = { createdAt: 'desc' };
    }

    const [rawProducts, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        select: {
          id: true,
          name: true,
          slug: true,
          brand: true,
          mainImage: true,
          createdAt: true,
          category: {
            select: { id: true, name: true, slug: true },
          },
          offers: {
            where: offerFilter,
            select: {
              id: true,
              status: true,
              availability: true,
              endDate: true,
              originalUrl: true,
              sellingPrice: true,
              originalPrice: true,
              discountPercentage: true,
              merchant: {
                select: { id: true, name: true, slug: true, logoUrl: true, isActive: true },
              },
            },
            orderBy: { sellingPrice: 'asc' },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);

    // Format products with best eligible deal highlight (lowest price)
    const items = rawProducts
      .map((p) => {
        const eligibleOffers = (p.offers || []).filter((o) =>
          isOfferEligibleForCustomer(o, now)
        );
        if (eligibleOffers.length === 0) {
          return null;
        }
        const bestOffer = eligibleOffers[0];
        return {
          id: p.id,
          name: p.name,
          slug: p.slug,
          brand: p.brand,
          mainImage: p.mainImage,
          category: p.category,
          bestPrice: Number(bestOffer.sellingPrice),
          originalPrice: Number(bestOffer.originalPrice),
          discountPercentage: Number(bestOffer.discountPercentage),
          merchantName: bestOffer.merchant.name || null,
          merchantLogo: bestOffer.merchant.logoUrl || null,
          totalOffers: eligibleOffers.length,
          createdAt: p.createdAt,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // Handle price or discount sorting in memory if requested
    if (sort === 'price_asc') {
      items.sort((a, b) => (a.bestPrice || 0) - (b.bestPrice || 0));
    } else if (sort === 'price_desc') {
      items.sort((a, b) => (b.bestPrice || 0) - (a.bestPrice || 0));
    } else if (sort === 'discount_desc') {
      items.sort((a, b) => b.discountPercentage - a.discountPercentage);
    }

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getProductDetails(idOrSlug: string) {
    const now = new Date();
    const eligibleOfferWhere = buildEligibleOfferWhere(now);

    const product = await prisma.product.findFirst({
      where: {
        ...buildCustomerVisibleProductWhere(now),
        OR: [{ id: idOrSlug }, { slug: idOrSlug }],
      },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        offers: {
          where: eligibleOfferWhere,
          include: {
            merchant: {
              select: {
                id: true,
                name: true,
                slug: true,
                logoUrl: true,
                websiteUrl: true,
                isActive: true,
              },
            },
          },
          orderBy: { sellingPrice: 'asc' },
        },
      },
    });

    if (!product) {
      throw AppError.notFound('Product not found or currently unavailable');
    }

    const eligibleOffers = (product.offers || []).filter((o) =>
      isOfferEligibleForCustomer(o, now)
    );

    if (eligibleOffers.length === 0) {
      throw AppError.notFound('Product not found or currently unavailable');
    }

    const bestOffer = eligibleOffers[0];

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.description,
      brand: product.brand,
      mainImage: product.mainImage,
      additionalImages: product.additionalImages,
      specifications: product.specifications,
      category: product.category,
      bestPrice: Number(bestOffer.sellingPrice),
      maxDiscount: Number(bestOffer.discountPercentage),
      offers: eligibleOffers.map((o) => ({
        id: o.id,
        merchant: {
          id: o.merchant.id,
          name: o.merchant.name,
          slug: o.merchant.slug,
          logoUrl: o.merchant.logoUrl,
          websiteUrl: o.merchant.websiteUrl,
        },
        title: o.title,
        originalPrice: Number(o.originalPrice),
        sellingPrice: Number(o.sellingPrice),
        discountPercentage: Number(o.discountPercentage),
        currency: o.currency,
        couponCode: o.couponCode,
        availability: o.availability,
        priceVerifiedAt: o.priceVerifiedAt,
        endDate: o.endDate,
      })),
      createdAt: product.createdAt,
    };
  }

  private categoriesCache: { data: any; expiry: number } | null = null;

  async getCategories() {
    const now = Date.now();
    // Use short TTL cache in production/development to avoid continuous database queries for static categories
    if (process.env.NODE_ENV !== 'test' && this.categoriesCache && this.categoriesCache.expiry > now) {
      return this.categoriesCache.data;
    }

    const currentDate = new Date(now);
    const categories = await prisma.category.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        _count: {
          select: {
            products: {
              where: buildCustomerVisibleProductWhere(currentDate),
            },
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    if (process.env.NODE_ENV !== 'test') {
      this.categoriesCache = {
        data: categories,
        expiry: now + 5 * 60 * 1000, // 5 minute TTL
      };
    }

    return categories;
  }
}

export const customerProductService = new CustomerProductService();
