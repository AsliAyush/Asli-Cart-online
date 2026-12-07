import prisma from '../infra/database/prisma.js';
import { AppError } from '../utils/appError.js';
import {
  buildEligibleOfferWhere,
  isOfferEligibleForCustomer,
} from '../utils/offerEligibility.js';

export class CustomerOfferService {
  async compareOffersForProduct(
    productId: string,
    sort: 'price_asc' | 'discount_desc' = 'price_asc'
  ) {
    const product = await prisma.product.findUnique({
      where: { id: productId, status: 'PUBLISHED' },
      select: { id: true, name: true, slug: true, brand: true, mainImage: true },
    });

    if (!product) {
      throw AppError.notFound('Product not found or currently unavailable');
    }

    const now = new Date();
    const rawOffers = await prisma.offer.findMany({
      where: {
        productId,
        ...buildEligibleOfferWhere(now),
      },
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
      orderBy: sort === 'discount_desc' ? { discountPercentage: 'desc' } : { sellingPrice: 'asc' },
    });

    const offers = rawOffers.filter((o) => isOfferEligibleForCustomer(o, now));

    return {
      product,
      totalOffers: offers.length,
      offers: offers.map((o) => ({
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
        savings: Number(o.originalPrice) - Number(o.sellingPrice),
        discountPercentage: Number(o.discountPercentage),
        currency: o.currency,
        couponCode: o.couponCode,
        availability: o.availability,
        priceVerifiedAt: o.priceVerifiedAt,
        endDate: o.endDate,
      })),
    };
  }

  async getOfferById(offerId: string) {
    const now = new Date();
    const offer = await prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            slug: true,
            mainImage: true,
            brand: true,
            status: true,
          },
        },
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
    });

    if (!offer || offer.status !== 'PUBLISHED' || offer.product.status !== 'PUBLISHED') {
      throw AppError.notFound('Offer not found or no longer available');
    }

    if (offer.endDate && new Date(offer.endDate) < now) {
      throw AppError.badRequest('This offer has expired');
    }

    if (offer.availability !== 'IN_STOCK') {
      throw AppError.badRequest('This offer is currently unavailable');
    }

    if (!isOfferEligibleForCustomer(offer, now)) {
      throw AppError.notFound('Offer not found or no longer available');
    }

    return {
      id: offer.id,
      title: offer.title,
      product: offer.product,
      merchant: {
        id: offer.merchant.id,
        name: offer.merchant.name,
        slug: offer.merchant.slug,
        logoUrl: offer.merchant.logoUrl,
        websiteUrl: offer.merchant.websiteUrl,
      },
      originalPrice: Number(offer.originalPrice),
      sellingPrice: Number(offer.sellingPrice),
      savings: Number(offer.originalPrice) - Number(offer.sellingPrice),
      discountPercentage: Number(offer.discountPercentage),
      currency: offer.currency,
      couponCode: offer.couponCode,
      availability: offer.availability,
      priceVerifiedAt: offer.priceVerifiedAt,
      startDate: offer.startDate,
      endDate: offer.endDate,
    };
  }
}

export const customerOfferService = new CustomerOfferService();
