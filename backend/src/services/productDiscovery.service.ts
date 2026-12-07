import crypto from 'crypto';
import prisma from '../infra/database/prisma.js';
import { distributedLock, DistributedLockManager } from '../infra/lock/distributedLock.js';
import { discoveredProductRepository, DiscoveredProductRepository } from '../repositories/discoveredProduct.repository.js';
import { productRepository, ProductRepository } from '../repositories/product.repository.js';
import { merchantRepository, MerchantRepository } from '../repositories/merchant.repository.js';
import { categoryRepository, CategoryRepository } from '../repositories/category.repository.js';
import { offerRepository, OfferRepository } from '../repositories/offer.repository.js';
import { productService, ProductService } from './product.service.js';
import { offerService, OfferService } from './offer.service.js';
import { getDiscoveryProvider, IProductDiscoveryProvider } from '../infra/integrations/discovery/index.js';
import { createProductSchema } from '../modules/product_manager/product/product.validator.js';
import { createOfferSchema } from '../modules/product_manager/offer/offer.validator.js';
import {
  isConfidentProductMatch,
  resolveActiveCategory,
  resolveKnownMerchantSlug,
  slugifyProductTitle,
  validateDiscoveryImageUrl,
  validateDiscoveryMerchantUrl,
  validateMerchantUrlOwnership,
} from '../utils/discoveryValidation.js';
import { extractMerchantCanonicalIdentity } from '../utils/merchantCanonicalIdentity.js';
import { AppError } from '../utils/appError.js';

export class ProductDiscoveryService {
  private readonly IMPORT_LOCK_TTL_SECONDS = 60;

  constructor(
    private discoveredRepo: DiscoveredProductRepository = discoveredProductRepository,
    private productRepo: ProductRepository = productRepository,
    private merchantRepo: MerchantRepository = merchantRepository,
    private categoryRepo: CategoryRepository = categoryRepository,
    private offerRepo: OfferRepository = offerRepository,
    private productSvc: ProductService = productService,
    private offerSvc: OfferService = offerService,
    private customDiscoveryProvider?: IProductDiscoveryProvider,
    private lockManager: DistributedLockManager = distributedLock
  ) { }

  private get discoveryProvider(): IProductDiscoveryProvider {
    return this.customDiscoveryProvider || getDiscoveryProvider();
  }

  private hashLockComponent(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  async searchDiscovered(params: {
    keyword?: string;
    category?: string;
    merchant?: string;
    limit?: number;
  }) {
    return this.discoveryProvider.searchDiscovered(params);
  }

  async getDiscoveredItem(externalId: string) {
    const item = await this.discoveryProvider.getDiscoveredById(externalId);
    if (!item) {
      throw AppError.notFound('Discovered product not found');
    }
    return item;
  }

  async importProduct(externalId: string, actorId: string) {
    const item = await this.discoveryProvider.getDiscoveredById(externalId);
    if (!item) {
      throw AppError.notFound('Discovered product could not be found for import');
    }

    // 1. Validate merchant URL strictly (HTTP/HTTPS only, no Google Shopping/redirect wrapper URLs)
    const urlValidation = validateDiscoveryMerchantUrl(item.productUrl);
    if (!urlValidation.valid) {
      throw AppError.badRequest(`Discovery import rejected: ${urlValidation.reason}`);
    }

    // 2. Validate image URL strictly using existing httpsImageUrlSchema (no placeholder fallback)
    const imageValidation = validateDiscoveryImageUrl(item.imageUrl);
    if (!imageValidation.valid) {
      throw AppError.badRequest(`Discovery import rejected: ${imageValidation.reason}`);
    }

    // 3. Safe merchant resolution via verified mapping + active DB Merchant record (never guess merchants[0])
    const resolvedSlug = resolveKnownMerchantSlug({
      merchantSlug: item.merchantSlug,
      merchantName: item.merchantName,
      productUrl: urlValidation.url,
    });
    if (!resolvedSlug) {
      throw AppError.badRequest(
        `Discovery import skipped: merchant "${item.merchantName || item.merchantSlug || 'unknown'}" is not in the verified merchant list`
      );
    }

    const merchant = await this.merchantRepo.findBySlug(resolvedSlug);
    if (!merchant || !merchant.isActive) {
      throw AppError.badRequest(
        `Discovery import skipped: merchant "${resolvedSlug}" is unavailable or inactive`
      );
    }

    // 4. Enforce verified merchant domain ownership on productUrl (cannot save Flipkart URL under Amazon, etc.)
    const ownershipValidation = validateMerchantUrlOwnership(urlValidation.url, merchant.slug);
    if (!ownershipValidation.valid) {
      throw AppError.badRequest(`Discovery import rejected: ${ownershipValidation.reason}`);
    }

    // 4b. Extract deterministic merchant-specific canonical product identity and reject non-product/unconfirmed URLs
    const canonicalIdentity = extractMerchantCanonicalIdentity(urlValidation.url, merchant.slug);
    if (!canonicalIdentity.isConfirmedProductUrl) {
      throw AppError.badRequest(
        `Discovery import rejected: ${canonicalIdentity.urlClassification === 'NON_PRODUCT_URL'
          ? 'category, search, homepage, or promotional URLs cannot be imported as product offers'
          : 'URL must resolve to a confirmed product page for the merchant'
        }`
      );
    }

    // 5. Safe category resolution via explicit mapping + active DB Category record (never guess categories[0])
    const categories = await this.categoryRepo.findAll();
    const category = resolveActiveCategory(categories, item.category);
    if (!category) {
      throw AppError.badRequest(
        `Discovery import skipped: category "${item.category || 'unknown'}" could not be resolved to an active catalog category`
      );
    }

    // 6. Validate normalized Product and Offer payloads against existing Zod schemas before locking/writing
    const normalizedTitle = item.title.trim().replace(/\s+/g, ' ');
    const validatedProductInput = createProductSchema.safeParse({
      name: normalizedTitle,
      brand: item.brand?.trim() || undefined,
      categoryId: category.id,
      mainImage: imageValidation.url,
      specifications: item.specifications || {},
    });

    if (!validatedProductInput.success) {
      const issueMsg =
        validatedProductInput.error.issues[0]?.message || 'Invalid product payload';
      throw AppError.badRequest(`Discovery import rejected: ${issueMsg}`);
    }

    const validatedOfferInput = createOfferSchema.safeParse({
      productId: 'pending-product-id',
      merchantId: merchant.id,
      title: normalizedTitle.slice(0, 255),
      originalPrice: item.originalPrice,
      sellingPrice: item.sellingPrice,
      currency: item.currency || 'INR',
      originalUrl: urlValidation.url,
      availability: 'IN_STOCK',
      priceSource: 'discovery_provider',
    });

    if (!validatedOfferInput.success) {
      const issueMsg =
        validatedOfferInput.error.issues[0]?.message || 'Invalid offer payload';
      throw AppError.badRequest(`Discovery import rejected: ${issueMsg}`);
    }

    // 7. Acquire deterministic multi-instance distributed locks in fixed order (externalId lock, then shared offer canonical lock)
    const lockKeys = [
      `discovery:import:ext:${merchant.id}:${this.hashLockComponent(item.externalId)}`,
      `offer:canonical:${merchant.id}:${this.hashLockComponent(canonicalIdentity.canonicalKey)}`,
    ];
    const acquiredLocks: Array<{ resourceKey: string; token: string }> = [];

    try {
      for (const resourceKey of lockKeys) {
        const lockResult = await this.lockManager.acquireLock(
          resourceKey,
          this.IMPORT_LOCK_TTL_SECONDS
        );
        if (!lockResult.acquired || !lockResult.token) {
          throw AppError.conflict(
            'A concurrent import for this product or merchant URL is already in progress'
          );
        }
        acquiredLocks.push({ resourceKey, token: lockResult.token });
      }

      // 8. Pre-check duplicates before any external Cuelinks API call
      const preExistingDiscovered = await this.discoveredRepo.findByExternalId(
        merchant.id,
        item.externalId
      );
      if (preExistingDiscovered && preExistingDiscovered.imported) {
        throw AppError.conflict('This product has already been imported into the catalog');
      }

      const preDuplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
        merchantId: merchant.id,
        merchantSlug: merchant.slug,
        canonicalIdentity,
        rawUrl: urlValidation.url,
      });
      if (preDuplicateOffer) {
        throw AppError.conflict(
          'An offer with this canonical merchant URL already exists in the catalog'
        );
      }

      // 9. Perform external Cuelinks conversion BEFORE opening DB transaction (never hold DB tx during HTTP I/O)
      const precomputedConversion = await this.offerSvc.resolveAffiliateConversion(
        validatedOfferInput.data.originalUrl,
        {
          subId2: merchant.slug,
        }
      );

      // Verify lock leases remain active prior to transactional DB persistence
      for (const lock of acquiredLocks) {
        const renewed = await this.lockManager.renewLock(
          lock.resourceKey,
          lock.token,
          this.IMPORT_LOCK_TTL_SECONDS
        );
        if (!renewed) {
          throw AppError.conflict(
            'Import distributed lock expired before database commit; please retry'
          );
        }
      }

      // 10. Execute duplicate re-checks + Product/Offer/DiscoveredProduct creation atomically in a single DB transaction
      return await prisma.$transaction(async (tx) => {
        const existingDiscovered = await this.discoveredRepo.findByExternalId(
          merchant.id,
          item.externalId,
          tx
        );
        if (existingDiscovered && existingDiscovered.imported) {
          throw AppError.conflict('This product has already been imported into the catalog');
        }

        const duplicateOffer = await this.offerRepo.findDuplicateByCanonicalIdentity({
          merchantId: merchant.id,
          merchantSlug: merchant.slug,
          canonicalIdentity,
          rawUrl: urlValidation.url,
          db: tx,
        });
        if (duplicateOffer) {
          throw AppError.conflict(
            'An offer with this canonical merchant URL already exists in the catalog'
          );
        }

        // Confident canonical Product match (exact normalized title + category + brand + non-conflicting variant specs)
        const baseSlug = slugifyProductTitle(normalizedTitle);
        let targetProduct = null;

        if (baseSlug) {
          const slugCandidate = await this.productRepo.findBySlug(baseSlug, tx);
          if (
            slugCandidate &&
            isConfidentProductMatch(slugCandidate, {
              title: normalizedTitle,
              categoryId: category.id,
              brand: validatedProductInput.data.brand,
              specifications: validatedProductInput.data.specifications,
            })
          ) {
            targetProduct = slugCandidate;
          }
        }

        if (!targetProduct) {
          const candidates = await this.productRepo.findMany(
            {
              page: 1,
              limit: 50,
              categoryId: category.id,
              search: normalizedTitle,
            },
            tx
          );
          targetProduct =
            candidates.items.find((candidate) =>
              isConfidentProductMatch(candidate, {
                title: normalizedTitle,
                categoryId: category.id,
                brand: validatedProductInput.data.brand,
                specifications: validatedProductInput.data.specifications,
              })
            ) || null;
        }

        let isNewProduct = false;
        if (!targetProduct) {
          targetProduct = await this.productSvc.createProduct(
            {
              name: validatedProductInput.data.name,
              brand: validatedProductInput.data.brand,
              categoryId: validatedProductInput.data.categoryId,
              mainImage: validatedProductInput.data.mainImage,
              specifications: validatedProductInput.data.specifications,
            },
            actorId,
            tx
          );
          isNewProduct = true;
        }

        const newOffer = await this.offerSvc.createOffer(
          {
            productId: targetProduct.id,
            merchantId: merchant.id,
            title: validatedOfferInput.data.title,
            originalPrice: validatedOfferInput.data.originalPrice,
            sellingPrice: validatedOfferInput.data.sellingPrice,
            currency: validatedOfferInput.data.currency,
            originalUrl: validatedOfferInput.data.originalUrl,
            availability: 'IN_STOCK',
            priceSource: 'discovery_provider',
          },
          actorId,
          {
            db: tx,
            precomputedConversion,
            precomputedIdentity: canonicalIdentity,
            skipCanonicalLock: true,
          }
        );

        if (existingDiscovered) {
          await this.discoveredRepo.markImported(existingDiscovered.id, targetProduct.id, tx);
        } else {
          const disc = await this.discoveredRepo.create(
            {
              externalId: item.externalId,
              merchantId: merchant.id,
              title: validatedProductInput.data.name,
              brand: validatedProductInput.data.brand,
              category: category.name,
              price: validatedOfferInput.data.sellingPrice,
              originalPrice: validatedOfferInput.data.originalPrice,
              discountPercentage: item.discountPercentage,
              currency: validatedOfferInput.data.currency || 'INR',
              imageUrl: validatedProductInput.data.mainImage,
              productUrl: validatedOfferInput.data.originalUrl,
              imported: true,
            },
            tx
          );
          await this.discoveredRepo.markImported(disc.id, targetProduct.id, tx);
        }

        return {
          product: targetProduct,
          offer: newOffer,
          matchedExistingProduct: !isNewProduct,
          message: isNewProduct
            ? 'Product successfully imported from discovery feed'
            : 'Offer attached to existing catalog product in DRAFT status',
        };
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw AppError.conflict('This product or offer has already been imported');
      }
      throw err;
    } finally {
      for (const lock of acquiredLocks.reverse()) {
        try {
          await this.lockManager.releaseLock(lock.resourceKey, lock.token);
        } catch {
          // Safe cleanup: ignore lock release failure so primary error is preserved
        }
      }
    }
  }
}

export const productDiscoveryService = new ProductDiscoveryService();

