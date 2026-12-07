import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../infra/database/prisma.js';
import { distributedLock, DistributedLockManager } from '../infra/lock/distributedLock.js';
import { offerRepository, OfferRepository, OfferDbClient } from '../repositories/offer.repository.js';
import { productRepository, ProductRepository } from '../repositories/product.repository.js';
import { merchantRepository, MerchantRepository } from '../repositories/merchant.repository.js';
import { priceHistoryRepository, PriceHistoryRepository } from '../repositories/priceHistory.repository.js';
import { affiliateLinkRepository, AffiliateLinkRepository } from '../repositories/affiliateLink.repository.js';
import { auditLogRepository, AuditLogRepository } from '../repositories/auditLog.repository.js';
import { pricingService, PricingService } from './pricing.service.js';
import { cuelinksLinkConversionService } from './cuelinksLinkConversion.service.js';
import { cuelinksClient } from '../infra/integrations/cuelinks/cuelinksClient.js';
import {
  extractMerchantCanonicalIdentity,
  MerchantCanonicalIdentity,
} from '../utils/merchantCanonicalIdentity.js';
import { AppError } from '../utils/appError.js';
import { ROLES } from '../constants/roles.js';
import { MODULES } from '../constants/modules.js';

export interface CreateOfferInput {
  productId: string;
  merchantId: string;
  title: string;
  originalPrice: number;
  sellingPrice: number;
  currency?: string;
  couponCode?: string;
  originalUrl: string;
  availability?: 'IN_STOCK' | 'OUT_OF_STOCK' | 'PRE_ORDER';
  startDate?: string;
  endDate?: string;
  priceSource?: string;
}

export interface UpdateOfferInput {
  merchantId?: string;
  title?: string;
  originalPrice?: number;
  sellingPrice?: number;
  currency?: string;
  couponCode?: string;
  originalUrl?: string;
  availability?: 'IN_STOCK' | 'OUT_OF_STOCK' | 'PRE_ORDER';
  startDate?: string;
  endDate?: string;
}

export interface AffiliateConversionOutcome {
  affiliateUrl: string | null;
  conversionStatus: string;
  isAffiliated: boolean;
  conversionError: string | null;
  lastConvertedAt?: Date;
}

export class OfferService {
  private readonly OFFER_LOCK_TTL_SECONDS = 60;

  constructor(
    private offerRepo: OfferRepository = offerRepository,
    private productRepo: ProductRepository = productRepository,
    private merchantRepo: MerchantRepository = merchantRepository,
    private priceHistoryRepo: PriceHistoryRepository = priceHistoryRepository,
    private affiliateRepo: AffiliateLinkRepository = affiliateLinkRepository,
    private auditRepo: AuditLogRepository = auditLogRepository,
    private pricingSvc: PricingService = pricingService,
    private lockManager: DistributedLockManager = distributedLock
  ) { }

  private buildCanonicalLockKey(merchantId: string, canonicalKey: string): string {
    const hash = crypto.createHash('sha256').update(canonicalKey).digest('hex');
    return `offer:canonical:${merchantId}:${hash}`;
  }

  private assertConfirmedCanonicalIdentity(
    rawUrl: string,
    merchantSlug: string
  ): MerchantCanonicalIdentity {
    const identity = extractMerchantCanonicalIdentity(rawUrl, merchantSlug);
    if (!identity.isConfirmedProductUrl) {
      throw AppError.badRequest(
        `Offer URL rejected: ${identity.urlClassification === 'NON_PRODUCT_URL'
          ? 'category, search, homepage, or promotional URLs cannot be used as product offers'
          : 'URL must be a recognized product page belonging to the selected merchant'
        }`
      );
    }
    return identity;
  }

  private isPrismaUniqueConstraintError(err: unknown): boolean {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return true;
    }
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    );
  }

  private isValidHttpUrl(url?: string | null): boolean {
    if (!url || typeof url !== 'string' || !url.trim()) return false;
    try {
      const parsed = new URL(url.trim());
      return ['http:', 'https:'].includes(parsed.protocol);
    } catch {
      return false;
    }
  }

  public async resolveAffiliateConversion(
    originalUrl: string,
    options?: { subId1?: string; subId2?: string }
  ): Promise<AffiliateConversionOutcome> {
    if (!cuelinksClient.isConfigured()) {
      return {
        affiliateUrl: null,
        conversionStatus: 'NOT_CONVERTED',
        isAffiliated: false,
        conversionError: 'NOT_CONFIGURED',
        lastConvertedAt: undefined,
      };
    }

    try {
      const conversion = await cuelinksLinkConversionService.convertUrl(originalUrl, {
        subId1: options?.subId1,
        subId2: options?.subId2,
      });

      const lastConvertedAt = new Date();
      if (
        conversion.affiliated === true &&
        conversion.conversionStatus === 'CONVERTED' &&
        this.isValidHttpUrl(conversion.affiliateUrl)
      ) {
        return {
          affiliateUrl: conversion.affiliateUrl!.trim(),
          conversionStatus: 'CONVERTED',
          isAffiliated: true,
          conversionError: null,
          lastConvertedAt,
        };
      }

      if (conversion.affiliated === true) {
        return {
          affiliateUrl: null,
          conversionStatus: 'FAILED',
          isAffiliated: false,
          conversionError: 'INVALID_AFFILIATE_URL',
          lastConvertedAt,
        };
      }

      return {
        affiliateUrl: null,
        conversionStatus: conversion.conversionStatus,
        isAffiliated: false,
        conversionError: conversion.errorCategory || null,
        lastConvertedAt,
      };
    } catch (convErr: any) {
      return {
        affiliateUrl: null,
        conversionStatus: 'FAILED',
        isAffiliated: false,
        conversionError: convErr.message || 'CONVERSION_FAILED',
        lastConvertedAt: new Date(),
      };
    }
  }

  async listOffers(params: {
    page: number;
    limit: number;
    productId?: string;
    merchantId?: string;
    status?: string;
    search?: string;
  }) {
    return this.offerRepo.findMany(params);
  }

  async getOfferById(id: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }
    return offer;
  }

  async createOffer(
    input: CreateOfferInput,
    actorId: string,
    options?: {
      db?: OfferDbClient;
      precomputedConversion?: AffiliateConversionOutcome;
      precomputedIdentity?: MerchantCanonicalIdentity;
      skipCanonicalLock?: boolean;
    }
  ) {
    const externalDb = options?.db;
    const lookupDb = externalDb ?? prisma;

    const product = await this.productRepo.findById(input.productId, lookupDb);
    if (!product) {
      throw AppError.badRequest('Referenced product does not exist');
    }

    const merchant = await this.merchantRepo.findById(input.merchantId, lookupDb);
    if (!merchant || !merchant.isActive) {
      throw AppError.badRequest('Referenced merchant does not exist or is inactive');
    }

    if (!this.isValidHttpUrl(input.originalUrl)) {
      throw AppError.badRequest('Merchant original URL must use http or https protocol');
    }

    const priceCalc = this.pricingSvc.calculateDiscount(input.originalPrice, input.sellingPrice);
    const identity = options?.precomputedIdentity
      ? options.precomputedIdentity
      : this.assertConfirmedCanonicalIdentity(input.originalUrl, merchant.slug);

    if (!identity.isConfirmedProductUrl) {
      throw AppError.badRequest(
        'Offer URL rejected: URL must be a confirmed product page belonging to the selected merchant'
      );
    }

    const persistOfferRecords = async (
      tx: OfferDbClient,
      conversionOutcome: AffiliateConversionOutcome
    ) => {
      const {
        affiliateUrl,
        conversionStatus,
        isAffiliated,
        conversionError,
        lastConvertedAt,
      } = conversionOutcome;

      const offer = await this.offerRepo.create(
        {
          productId: input.productId,
          merchantId: input.merchantId,
          title: input.title,
          originalPrice: priceCalc.originalPrice,
          sellingPrice: priceCalc.sellingPrice,
          discountPercentage: priceCalc.discountPercentage,
          currency: input.currency || 'INR',
          couponCode: input.couponCode,
          originalUrl: input.originalUrl,
          canonicalKey: identity.canonicalKey,
          canonicalUrl: identity.canonicalUrl,
          affiliateUrl,
          affiliateProvider: 'CUELINKS',
          conversionStatus,
          isAffiliated,
          lastConvertedAt,
          conversionError,
          availability: input.availability || 'IN_STOCK',
          status: 'DRAFT',
          priceVerifiedAt: new Date(),
          priceSource: input.priceSource || 'manual',
          startDate: input.startDate ? new Date(input.startDate) : undefined,
          endDate: input.endDate ? new Date(input.endDate) : undefined,
          createdById: actorId,
        },
        tx
      );

      // Store affiliate link entry if affiliated
      if (isAffiliated && affiliateUrl) {
        await this.affiliateRepo.create(
          {
            offerId: offer.id,
            originalUrl: input.originalUrl,
            affiliateUrl,
            provider: 'CUELINKS',
            subId1: product.id,
            subId2: merchant.slug,
            status: 'ACTIVE',
            createdById: actorId,
          },
          tx
        );
      }

      // Store initial price history
      await this.priceHistoryRepo.create(
        {
          productId: product.id,
          offerId: offer.id,
          price: priceCalc.sellingPrice,
          originalPrice: priceCalc.originalPrice,
          discountPercentage: priceCalc.discountPercentage,
          currency: input.currency || 'INR',
          source: input.priceSource || 'manual',
        },
        tx
      );

      await this.auditRepo.create(
        {
          actorUserId: actorId,
          action: 'offer.create',
          moduleName: MODULES.OFFER,
          entityId: offer.id,
          metadata: {
            productId: product.id,
            merchantId: merchant.id,
            title: offer.title,
            canonicalKey: identity.canonicalKey,
          },
        },
        tx
      );

      return offer;
    };

    // Transactional caller path (e.g. ProductDiscoveryService already holds locks and outer transaction)
    if (externalDb) {
      if (!options?.skipCanonicalLock) {
        const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
          merchantId: merchant.id,
          merchantSlug: merchant.slug,
          canonicalIdentity: identity,
          rawUrl: input.originalUrl,
          db: externalDb,
        });
        if (duplicateOffer) {
          throw AppError.conflict(
            'An offer with this canonical merchant URL already exists in the catalog'
          );
        }
      }

      const conversionOutcome =
        options?.precomputedConversion ??
        (await this.resolveAffiliateConversion(input.originalUrl, {
          subId1: product.id,
          subId2: merchant.slug,
        }));

      try {
        return await persistOfferRecords(externalDb, conversionOutcome);
      } catch (err) {
        if (this.isPrismaUniqueConstraintError(err)) {
          throw AppError.conflict(
            'An offer with this canonical merchant URL already exists in the catalog'
          );
        }
        throw err;
      }
    }

    // Standalone manual creation path: shared lock -> pre-check -> external Cuelinks HTTP -> renew -> atomic tx
    const lockKey = this.buildCanonicalLockKey(merchant.id, identity.canonicalKey);
    const lockResult = await this.lockManager.acquireLock(lockKey, this.OFFER_LOCK_TTL_SECONDS);
    if (!lockResult.acquired || !lockResult.token) {
      throw AppError.conflict(
        'A concurrent operation for this merchant product is already in progress'
      );
    }

    try {
      const preDuplicate = await this.offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: merchant.id,
        merchantSlug: merchant.slug,
        canonicalIdentity: identity,
        rawUrl: input.originalUrl,
      });
      if (preDuplicate) {
        throw AppError.conflict(
          'An offer with this canonical merchant URL already exists in the catalog'
        );
      }

      // Perform external Cuelinks conversion BEFORE opening DB transaction
      const conversionOutcome =
        options?.precomputedConversion ??
        (await this.resolveAffiliateConversion(input.originalUrl, {
          subId1: product.id,
          subId2: merchant.slug,
        }));

      const renewed = await this.lockManager.renewLock(
        lockKey,
        lockResult.token,
        this.OFFER_LOCK_TTL_SECONDS
      );
      if (!renewed) {
        throw AppError.conflict(
          'Offer creation distributed lock expired before database commit; please retry'
        );
      }

      try {
        return await prisma.$transaction(async (tx) => {
          const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
            merchantId: merchant.id,
            merchantSlug: merchant.slug,
            canonicalIdentity: identity,
            rawUrl: input.originalUrl,
            db: tx,
          });
          if (duplicateOffer) {
            throw AppError.conflict(
              'An offer with this canonical merchant URL already exists in the catalog'
            );
          }

          return persistOfferRecords(tx, conversionOutcome);
        });
      } catch (err) {
        if (this.isPrismaUniqueConstraintError(err)) {
          throw AppError.conflict(
            'An offer with this canonical merchant URL already exists in the catalog'
          );
        }
        throw err;
      }
    } finally {
      await this.lockManager.releaseLock(lockKey, lockResult.token);
    }
  }

  async updateOffer(id: string, input: UpdateOfferInput, actorId: string) {
    const existing = await this.offerRepo.findById(id);
    if (!existing) {
      throw AppError.notFound('Offer not found');
    }

    const originalPrice =
      input.originalPrice !== undefined ? input.originalPrice : Number(existing.originalPrice);
    const sellingPrice =
      input.sellingPrice !== undefined ? input.sellingPrice : Number(existing.sellingPrice);

    const priceCalc = this.pricingSvc.calculateDiscount(originalPrice, sellingPrice);
    const priceChanged =
      input.originalPrice !== undefined || input.sellingPrice !== undefined;

    const targetMerchantId = input.merchantId ?? existing.merchantId;
    const targetUrl = input.originalUrl ?? existing.originalUrl;
    const merchantChanged = targetMerchantId !== existing.merchantId;
    const urlChanged = Boolean(input.originalUrl && input.originalUrl !== existing.originalUrl);
    const identityRelevantChange = merchantChanged || urlChanged;

    const persistUpdate = async (
      tx: OfferDbClient,
      conversionOutcome?: AffiliateConversionOutcome,
      targetMerchantSlug?: string,
      recomputedIdentity?: MerchantCanonicalIdentity
    ) => {
      const updateAffiliateFields = urlChanged && conversionOutcome;

      const updated = await this.offerRepo.update(
        id,
        {
          ...(merchantChanged ? { merchant: { connect: { id: targetMerchantId } } } : {}),
          ...(recomputedIdentity
            ? {
                canonicalKey: recomputedIdentity.canonicalKey,
                canonicalUrl: recomputedIdentity.canonicalUrl,
              }
            : {}),
          ...(input.title ? { title: input.title } : {}),
          originalPrice: priceCalc.originalPrice,
          sellingPrice: priceCalc.sellingPrice,
          discountPercentage: priceCalc.discountPercentage,
          ...(input.currency ? { currency: input.currency } : {}),
          ...(input.couponCode !== undefined ? { couponCode: input.couponCode } : {}),
          ...(updateAffiliateFields
            ? {
              originalUrl: targetUrl,
              affiliateUrl: conversionOutcome.affiliateUrl,
              conversionStatus: conversionOutcome.conversionStatus,
              isAffiliated: conversionOutcome.isAffiliated,
              conversionError: conversionOutcome.conversionError,
              lastConvertedAt: conversionOutcome.lastConvertedAt ?? null,
            }
            : {}),
          ...(input.availability ? { availability: input.availability } : {}),
          ...(input.startDate ? { startDate: new Date(input.startDate) } : {}),
          ...(input.endDate ? { endDate: new Date(input.endDate) } : {}),
          ...(priceChanged ? { priceVerifiedAt: new Date() } : {}),
        },
        tx
      );

      if (
        updateAffiliateFields &&
        conversionOutcome.isAffiliated &&
        conversionOutcome.affiliateUrl
      ) {
        await this.affiliateRepo.create(
          {
            offerId: existing.id,
            originalUrl: targetUrl,
            affiliateUrl: conversionOutcome.affiliateUrl,
            provider: 'CUELINKS',
            subId1: existing.productId,
            subId2: targetMerchantSlug || existing.merchant.slug,
            status: 'ACTIVE',
            createdById: actorId,
          },
          tx
        );
      }

      if (priceChanged) {
        await this.priceHistoryRepo.create(
          {
            productId: existing.productId,
            offerId: existing.id,
            price: priceCalc.sellingPrice,
            originalPrice: priceCalc.originalPrice,
            discountPercentage: priceCalc.discountPercentage,
            currency: input.currency || existing.currency,
            source: 'manual_update',
          },
          tx
        );
      }

      await this.auditRepo.create(
        {
          actorUserId: actorId,
          action: 'offer.update',
          moduleName: MODULES.OFFER,
          entityId: id,
          metadata: {
            changes: Object.keys(input),
            ...(recomputedIdentity ? { canonicalKey: recomputedIdentity.canonicalKey } : {}),
          },
        },
        tx
      );

      return updated;
    };

    if (!identityRelevantChange) {
      return prisma.$transaction(async (tx) => persistUpdate(tx));
    }

    if (!this.isValidHttpUrl(targetUrl)) {
      throw AppError.badRequest('Merchant original URL must use http or https protocol');
    }

    const targetMerchant = merchantChanged
      ? await this.merchantRepo.findById(targetMerchantId)
      : existing.merchant;
    if (!targetMerchant || !targetMerchant.isActive) {
      throw AppError.badRequest('Referenced merchant does not exist or is inactive');
    }

    const identity = this.assertConfirmedCanonicalIdentity(targetUrl, targetMerchant.slug);
    const lockKey = this.buildCanonicalLockKey(targetMerchant.id, identity.canonicalKey);
    const lockResult = await this.lockManager.acquireLock(lockKey, this.OFFER_LOCK_TTL_SECONDS);
    if (!lockResult.acquired || !lockResult.token) {
      throw AppError.conflict(
        'A concurrent operation for this merchant product is already in progress'
      );
    }

    try {
      const preDuplicate = await this.offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: targetMerchant.id,
        merchantSlug: targetMerchant.slug,
        canonicalIdentity: identity,
        rawUrl: targetUrl,
        excludeOfferId: existing.id,
      });
      if (preDuplicate) {
        throw AppError.conflict(
          'An offer with this canonical merchant URL already exists in the catalog'
        );
      }

      const conversionOutcome = urlChanged
        ? await this.resolveAffiliateConversion(targetUrl, {
          subId1: existing.productId,
          subId2: targetMerchant.slug,
        })
        : undefined;

      const renewed = await this.lockManager.renewLock(
        lockKey,
        lockResult.token,
        this.OFFER_LOCK_TTL_SECONDS
      );
      if (!renewed) {
        throw AppError.conflict(
          'Offer update distributed lock expired before database commit; please retry'
        );
      }

      try {
        return await prisma.$transaction(async (tx) => {
          const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
            merchantId: targetMerchant.id,
            merchantSlug: targetMerchant.slug,
            canonicalIdentity: identity,
            rawUrl: targetUrl,
            excludeOfferId: existing.id,
            db: tx,
          });
          if (duplicateOffer) {
            throw AppError.conflict(
              'An offer with this canonical merchant URL already exists in the catalog'
            );
          }

          return persistUpdate(
            tx,
            conversionOutcome,
            targetMerchant.slug,
            identity
          );
        });
      } catch (err) {
        if (this.isPrismaUniqueConstraintError(err)) {
          throw AppError.conflict(
            'An offer with this canonical merchant URL already exists in the catalog'
          );
        }
        throw err;
      }
    } finally {
      await this.lockManager.releaseLock(lockKey, lockResult.token);
    }
  }

  async submitForApproval(id: string, actorId: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    if (offer.status === 'PENDING_APPROVAL') {
      throw AppError.badRequest('Offer is already pending approval');
    }

    if (['PUBLISHED', 'EXPIRED'].includes(offer.status)) {
      throw AppError.badRequest(`Cannot submit offer in ${offer.status} status for approval`);
    }

    // Standard active Offer submission (e.g. DRAFT -> PENDING_APPROVAL) stays within active lifecycle
    if (offer.status !== 'REJECTED') {
      const updated = await this.offerRepo.update(id, {
        status: 'PENDING_APPROVAL',
        rejectionReason: null,
      });

      await this.auditRepo.create({
        actorUserId: actorId,
        action: 'offer.submit_approval',
        moduleName: MODULES.OFFER,
        entityId: id,
        metadata: { previousStatus: offer.status, newStatus: 'PENDING_APPROVAL' },
      });

      return updated;
    }

    // REJECTED -> PENDING_APPROVAL reactivation path:
    // Must re-validate merchant & confirmed canonical product identity, lock the shared
    // canonical key, and prevent duplicate active Offers before re-entering PENDING_APPROVAL.
    const merchant = offer.merchant ?? (await this.merchantRepo.findById(offer.merchantId));
    if (!merchant || !merchant.isActive) {
      throw AppError.badRequest('Referenced merchant does not exist or is inactive');
    }

    if (!this.isValidHttpUrl(offer.originalUrl)) {
      throw AppError.badRequest('Merchant original URL must use http or https protocol');
    }

    const identity = this.assertConfirmedCanonicalIdentity(offer.originalUrl, merchant.slug);
    const lockKey = this.buildCanonicalLockKey(merchant.id, identity.canonicalKey);
    const lockResult = await this.lockManager.acquireLock(lockKey, this.OFFER_LOCK_TTL_SECONDS);
    if (!lockResult.acquired || !lockResult.token) {
      throw AppError.conflict(
        'A concurrent operation for this merchant product is already in progress'
      );
    }

    try {
      const preDuplicate = await this.offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: merchant.id,
        merchantSlug: merchant.slug,
        canonicalIdentity: identity,
        rawUrl: offer.originalUrl,
        excludeOfferId: offer.id,
      });
      if (preDuplicate) {
        throw AppError.conflict(
          'An active offer with this canonical merchant URL already exists in the catalog'
        );
      }

      const renewed = await this.lockManager.renewLock(
        lockKey,
        lockResult.token,
        this.OFFER_LOCK_TTL_SECONDS
      );
      if (!renewed) {
        throw AppError.conflict(
          'Offer resubmission distributed lock expired before database commit; please retry'
        );
      }

      try {
        return await prisma.$transaction(async (tx) => {
          const latestOffer = await this.offerRepo.findById(id, tx);
          if (!latestOffer) {
            throw AppError.notFound('Offer not found');
          }
          if (latestOffer.status === 'PENDING_APPROVAL') {
            throw AppError.badRequest('Offer is already pending approval');
          }
          if (['PUBLISHED', 'EXPIRED'].includes(latestOffer.status)) {
            throw AppError.badRequest(
              `Cannot submit offer in ${latestOffer.status} status for approval`
            );
          }
          if (
            latestOffer.merchantId !== offer.merchantId ||
            latestOffer.originalUrl !== offer.originalUrl
          ) {
            throw AppError.conflict(
              'Offer merchant or URL changed concurrently; please retry resubmission'
            );
          }

          const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
            merchantId: merchant.id,
            merchantSlug: merchant.slug,
            canonicalIdentity: identity,
            rawUrl: latestOffer.originalUrl,
            excludeOfferId: latestOffer.id,
            db: tx,
          });
          if (duplicateOffer) {
            throw AppError.conflict(
              'An active offer with this canonical merchant URL already exists in the catalog'
            );
          }

          const needsCanonicalRepair =
            latestOffer.canonicalKey !== identity.canonicalKey ||
            latestOffer.canonicalUrl !== identity.canonicalUrl;

          const updated = await this.offerRepo.update(
            id,
            {
              status: 'PENDING_APPROVAL',
              rejectionReason: null,
              ...(needsCanonicalRepair
                ? {
                    canonicalKey: identity.canonicalKey,
                    canonicalUrl: identity.canonicalUrl,
                  }
                : {}),
            },
            tx
          );

          await this.auditRepo.create(
            {
              actorUserId: actorId,
              action: 'offer.submit_approval',
              moduleName: MODULES.OFFER,
              entityId: id,
              metadata: {
                previousStatus: latestOffer.status,
                newStatus: 'PENDING_APPROVAL',
                canonicalKey: identity.canonicalKey,
              },
            },
            tx
          );

          return updated;
        });
      } catch (err) {
        if (this.isPrismaUniqueConstraintError(err)) {
          throw AppError.conflict(
            'An active offer with this canonical merchant URL already exists in the catalog'
          );
        }
        throw err;
      }
    } finally {
      await this.lockManager.releaseLock(lockKey, lockResult.token);
    }
  }

  async approveOffer(id: string, actorId: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    if (offer.status !== 'PENDING_APPROVAL') {
      throw AppError.badRequest(
        `Cannot approve offer in ${offer.status} status. Only offers in PENDING_APPROVAL can be approved.`
      );
    }

    const updated = await this.offerRepo.update(id, {
      status: 'APPROVED',
      rejectionReason: null,
    });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: 'offer.approve',
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: { previousStatus: offer.status, newStatus: 'APPROVED' },
    });

    return updated;
  }

  async rejectOffer(id: string, reason: string | undefined, actorId: string) {
    const effectiveReason = (reason || '').trim();
    if (!effectiveReason) {
      throw AppError.badRequest('Rejection reason is required');
    }

    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    if (offer.status !== 'PENDING_APPROVAL') {
      throw AppError.badRequest(
        `Cannot reject offer in ${offer.status} status. Only offers in PENDING_APPROVAL can be rejected.`
      );
    }

    const updated = await this.offerRepo.update(id, {
      status: 'REJECTED',
      rejectionReason: effectiveReason,
    });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: 'offer.reject',
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: {
        previousStatus: offer.status,
        newStatus: 'REJECTED',
        rejectionReason: reason || null,
      },
    });

    return updated;
  }

  async publishOffer(id: string, actorId: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    // Business rule: Only APPROVED offers can be published
    if (offer.status !== 'APPROVED') {
      throw AppError.badRequest(
        `Cannot publish offer in ${offer.status} status. Offer must be APPROVED by Admin before publishing.`
      );
    }

    // Validate pricing & eligibility
    if (Number(offer.sellingPrice) <= 0) {
      throw AppError.badRequest('Cannot publish offer with zero or negative selling price');
    }
    if (Number(offer.sellingPrice) > Number(offer.originalPrice)) {
      throw AppError.badRequest('Selling price cannot exceed original price');
    }
    if (!offer.originalUrl) {
      throw AppError.badRequest('Cannot publish offer without a valid original merchant URL');
    }

    const updated = await this.offerRepo.update(id, {
      status: 'PUBLISHED',
      priceVerifiedAt: new Date(),
    });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: 'offer.publish',
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: { previousStatus: offer.status, newStatus: 'PUBLISHED' },
    });

    return updated;
  }

  async pauseOffer(id: string, actorId: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    if (offer.status !== 'PUBLISHED') {
      throw AppError.badRequest(
        `Cannot pause offer in ${offer.status} status. Only PUBLISHED offers can be paused.`
      );
    }

    const updated = await this.offerRepo.update(id, { status: 'PAUSED' });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: 'offer.pause',
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: { previousStatus: offer.status, newStatus: 'PAUSED' },
    });

    return updated;
  }

  async expireOffer(id: string, actorId: string) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    if (!['PUBLISHED', 'PAUSED'].includes(offer.status)) {
      throw AppError.badRequest(
        `Cannot expire offer in ${offer.status} status. Only PUBLISHED or PAUSED offers can be expired.`
      );
    }

    const updated = await this.offerRepo.update(id, { status: 'EXPIRED' });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: 'offer.expire',
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: { previousStatus: offer.status, newStatus: 'EXPIRED' },
    });

    return updated;
  }

  async updateStatus(
    id: string,
    status: 'PAUSED' | 'EXPIRED',
    actorId: string,
    userRole: string
  ) {
    const offer = await this.offerRepo.findById(id);
    if (!offer) {
      throw AppError.notFound('Offer not found');
    }

    // Product Managers can only pause or expire offers, not directly approve or publish
    if (['APPROVED', 'PUBLISHED'].includes(status) && userRole !== ROLES.SUPER_ADMIN) {
      throw AppError.forbidden(
        'Product Managers cannot publish or approve offers directly. Admin review required.'
      );
    }

    // Prevent reactivating terminal/inactive offers (REJECTED / EXPIRED) back into PAUSED
    // without going through resubmission and duplicate validation.
    if (offer.status === 'EXPIRED') {
      throw AppError.badRequest('Cannot change status of an EXPIRED offer');
    }
    if (offer.status === 'REJECTED' && status === 'PAUSED') {
      throw AppError.badRequest(
        'Cannot pause a REJECTED offer. Use submit-approval to resubmit after review.'
      );
    }

    const updated = await this.offerRepo.update(id, { status });

    await this.auditRepo.create({
      actorUserId: actorId,
      action: `offer.${status.toLowerCase()}`,
      moduleName: MODULES.OFFER,
      entityId: id,
      metadata: { previousStatus: offer.status, newStatus: status },
    });

    return updated;
  }

  async convertAffiliateLink(id: string, actorId: string, actorRole?: string) {
    return cuelinksLinkConversionService.convertOffer(id, actorId, actorRole);
  }

  async getAffiliateStatus(id: string) {
    return cuelinksLinkConversionService.getOfferAffiliateStatus(id);
  }
}

export const offerService = new OfferService();

