import {
  mockRoles,
  mockModules,
  mockPermissions,
  mockRoleModulePermissions,
  mockCategories,
  mockMerchants,
} from './mockData.js';

export interface MockStore {
  users: any[];
  roles: any[];
  modules: any[];
  modulePermissions: any[];
  roleModulePermissions: any[];
  refreshTokens: any[];
  auditLogs: any[];
  categories: any[];
  merchants: any[];
  products: any[];
  offers: any[];
  priceHistories: any[];
  affiliateLinks: any[];
  discoveredProducts: any[];
  carts: any[];
  cartItems: any[];
  wishlists: any[];
  wishlistItems: any[];
  affiliateClicks: any[];
  cuelinksCampaigns: any[];
  cuelinksTransactions: any[];
  cuelinksTransactionSyncLogs: any[];
}

export function createMockStore(): MockStore {
  return {
    roles: JSON.parse(JSON.stringify(mockRoles)),
    modules: JSON.parse(JSON.stringify(mockModules)),
    modulePermissions: JSON.parse(JSON.stringify(mockPermissions)),
    roleModulePermissions: JSON.parse(JSON.stringify(mockRoleModulePermissions)),
    categories: JSON.parse(JSON.stringify(mockCategories)),
    merchants: JSON.parse(JSON.stringify(mockMerchants)),
    users: [],
    refreshTokens: [],
    auditLogs: [],
    products: [],
    offers: [],
    priceHistories: [],
    affiliateLinks: [],
    discoveredProducts: [],
    carts: [],
    cartItems: [],
    wishlists: [],
    wishlistItems: [],
    affiliateClicks: [],
    cuelinksCampaigns: [],
    cuelinksTransactions: [],
    cuelinksTransactionSyncLogs: [],
  };
}

export function buildMockPrisma(store: MockStore) {
  const matchesNumericFilter = (rawVal: any, filter: any): boolean => {
    if (filter === undefined || filter === null) return true;
    const val = Number(rawVal);
    if (typeof filter === 'number') return val === filter;
    if (filter.gt !== undefined && !(val > Number(filter.gt))) return false;
    if (filter.gte !== undefined && !(val >= Number(filter.gte))) return false;
    if (filter.lt !== undefined && !(val < Number(filter.lt))) return false;
    if (filter.lte !== undefined && !(val <= Number(filter.lte))) return false;
    return true;
  };

  const matchesOfferWhere = (o: any, where?: any): boolean => {
    if (!where) return true;
    if (where.AND) {
      const andList = Array.isArray(where.AND) ? where.AND : [where.AND];
      if (!andList.every((sub: any) => matchesOfferWhere(o, sub))) return false;
    }
    if (where.OR) {
      const matchesOr = where.OR.some((cond: any) => matchesOfferWhere(o, cond));
      if (!matchesOr) return false;
    }
    if (where.id) {
      if (typeof where.id === 'string' && o.id !== where.id) return false;
      if (typeof where.id === 'object') {
        if (where.id.not !== undefined && o.id === where.id.not) return false;
        if (where.id.gt !== undefined && !(o.id > where.id.gt)) return false;
      }
    }
    if (where.productId && o.productId !== where.productId) return false;
    if (where.merchantId && o.merchantId !== where.merchantId) return false;
    if (where.status) {
      if (typeof where.status === 'string' && o.status !== where.status) return false;
      if (typeof where.status === 'object') {
        if (Array.isArray(where.status.in) && !where.status.in.includes(o.status)) return false;
        if (Array.isArray(where.status.notIn) && where.status.notIn.includes(o.status)) return false;
      }
    }
    if (where.availability && o.availability !== where.availability) return false;
    if (where.conversionStatus && o.conversionStatus !== where.conversionStatus) return false;
    if (where.isAffiliated !== undefined && o.isAffiliated !== where.isAffiliated) return false;
    if (where.endDate === null && o.endDate != null) return false;
    if (where.endDate && typeof where.endDate === 'object') {
      if (where.endDate.gte !== undefined) {
        if (!o.endDate || new Date(o.endDate).getTime() < new Date(where.endDate.gte).getTime()) {
          return false;
        }
      }
      if (where.endDate.gt !== undefined) {
        if (!o.endDate || new Date(o.endDate).getTime() <= new Date(where.endDate.gt).getTime()) {
          return false;
        }
      }
    }
    if (where.sellingPrice && !matchesNumericFilter(o.sellingPrice, where.sellingPrice)) return false;
    if (where.originalPrice && !matchesNumericFilter(o.originalPrice, where.originalPrice)) return false;
    if (where.discountPercentage && !matchesNumericFilter(o.discountPercentage, where.discountPercentage)) {
      return false;
    }
    if (where.originalUrl?.contains) {
      const needle = where.originalUrl.contains.toLowerCase();
      if (!o.originalUrl || !o.originalUrl.toLowerCase().includes(needle)) return false;
    }
    if (where.originalUrl?.not !== undefined) {
      if ((o.originalUrl ?? null) === where.originalUrl.not) return false;
    }
    if (where.canonicalKey !== undefined) {
      if (where.canonicalKey === null) {
        if (o.canonicalKey != null) return false;
      } else if (typeof where.canonicalKey === 'string') {
        if (o.canonicalKey !== where.canonicalKey) return false;
      }
    }
    if (where.merchant) {
      const merch = store.merchants.find((m) => m.id === o.merchantId);
      if (!merch) return false;
      if (where.merchant.isActive !== undefined && Boolean(merch.isActive) !== Boolean(where.merchant.isActive)) {
        return false;
      }
      if (where.merchant.OR) {
        const matchesMerchOr = where.merchant.OR.some(
          (cond: any) =>
            (cond.slug && merch.slug === cond.slug) || (cond.id && merch.id === cond.id)
        );
        if (!matchesMerchOr) return false;
      }
    }
    return true;
  };

  const matchesProductWhere = (p: any, where?: any): boolean => {
    if (!where) return true;
    if (where.AND) {
      const andList = Array.isArray(where.AND) ? where.AND : [where.AND];
      if (!andList.every((sub: any) => matchesProductWhere(p, sub))) return false;
    }
    if (where.id && p.id !== where.id) return false;
    if (where.slug && p.slug !== where.slug) return false;
    if (where.categoryId && p.categoryId !== where.categoryId) return false;
    if (where.status && p.status !== where.status) return false;
    if (where.isAssignedToSmm !== undefined && p.isAssignedToSmm !== where.isAssignedToSmm) {
      return false;
    }
    if (where.brand?.contains) {
      if (!p.brand || !p.brand.toLowerCase().includes(where.brand.contains.toLowerCase())) {
        return false;
      }
    }
    if (where.category?.OR) {
      const cat = store.categories.find((c) => c.id === p.categoryId);
      if (!cat) return false;
      const matchesCat = where.category.OR.some(
        (cond: any) => (cond.slug && cat.slug === cond.slug) || (cond.id && cat.id === cond.id)
      );
      if (!matchesCat) return false;
    }
    if (where.offers?.some) {
      const hasMatchingOffer = store.offers.some(
        (o) => o.productId === p.id && matchesOfferWhere(o, where.offers.some)
      );
      if (!hasMatchingOffer) return false;
    }
    if (where.OR) {
      const matches = where.OR.some((cond: any) => {
        if (cond.id && p.id === cond.id) return true;
        if (cond.slug && p.slug === cond.slug) return true;
        if (cond.name?.contains && p.name?.toLowerCase().includes(cond.name.contains.toLowerCase())) {
          return true;
        }
        if (
          cond.description?.contains &&
          p.description?.toLowerCase().includes(cond.description.contains.toLowerCase())
        ) {
          return true;
        }
        if (cond.brand?.contains && p.brand?.toLowerCase().includes(cond.brand.contains.toLowerCase())) {
          return true;
        }
        return false;
      });
      if (!matches) return false;
    }
    return true;
  };

  const mapFilteredOffersForProduct = (productId: string, offerWhere?: any, offerOrderBy?: any) => {
    let list = store.offers.filter(
      (o) => o.productId === productId && matchesOfferWhere(o, offerWhere)
    );
    if (offerOrderBy?.sellingPrice === 'asc') {
      list = [...list].sort((a, b) => Number(a.sellingPrice) - Number(b.sellingPrice));
    }
    return list.map((o) => ({
      ...o,
      merchant: store.merchants.find((m) => m.id === o.merchantId),
    }));
  };

  const mockPrisma = {
    user: {
      findUnique: async ({ where, include }: any) => {
        let user: any = null;
        if (where.id) {
          user = store.users.find((u) => u.id === where.id);
        } else if (where.email) {
          user = store.users.find((u) => u.email.toLowerCase() === where.email.toLowerCase());
        }
        if (!user) return null;
        const res: any = { ...user };
        if (include?.role) {
          res.role = store.roles.find((r) => r.id === user.roleId);
        }
        return res;
      },
      findFirst: async ({ where }: any) => {
        return (
          store.users.find((u) => {
            if (where.isActive !== undefined && u.isActive !== where.isActive) return false;
            if (where.role?.name) {
              const role = store.roles.find((r) => r.id === u.roleId);
              if (!role || role.name !== where.role.name) return false;
            }
            return true;
          }) || null
        );
      },
      findMany: async ({ where, skip = 0, take = 10 }: any) => {
        let items = store.users.filter((u) => {
          if (where?.roleId && u.roleId !== where.roleId) return false;
          if (where?.isActive !== undefined && u.isActive !== where.isActive) return false;
          if (where?.OR) {
            const matches = where.OR.some((cond: any) => {
              if (cond.fullName?.contains) {
                return u.fullName.toLowerCase().includes(cond.fullName.contains.toLowerCase());
              }
              if (cond.email?.contains) {
                return u.email.toLowerCase().includes(cond.email.contains.toLowerCase());
              }
              return false;
            });
            if (!matches) return false;
          }
          return true;
        });

        const paged = items.slice(skip, skip + take).map((u) => {
          const role = store.roles.find((r) => r.id === u.roleId);
          return {
            id: u.id,
            fullName: u.fullName,
            email: u.email,
            roleId: u.roleId,
            isActive: u.isActive,
            emailVerified: u.emailVerified,
            createdAt: u.createdAt,
            updatedAt: u.updatedAt,
            role: role ? { id: role.id, name: role.name, description: role.description, isSystem: role.isSystem } : null,
          };
        });
        return paged;
      },
      count: async ({ where }: any = {}) => {
        return store.users.filter((u) => {
          if (where?.roleId && u.roleId !== where.roleId) return false;
          if (where?.isActive !== undefined && u.isActive !== where.isActive) return false;
          if (where?.role?.name) {
            const role = store.roles.find((r) => r.id === u.roleId);
            if (!role || role.name !== where.role.name) return false;
          }
          return true;
        }).length;
      },
      create: async ({ data, include }: any) => {
        const newUser = {
          id: `user-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          fullName: data.fullName,
          email: data.email.toLowerCase(),
          passwordHash: data.passwordHash,
          roleId: data.roleId,
          isActive: data.isActive ?? true,
          emailVerified: data.emailVerified ?? false,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.users.push(newUser);
        const res: any = { ...newUser };
        if (include?.role) {
          res.role = store.roles.find((r) => r.id === newUser.roleId);
        }
        return res;
      },
      update: async ({ where, data, include }: any) => {
        const user = store.users.find((u) => u.id === where.id);
        if (!user) throw new Error('User not found');
        if (data.fullName !== undefined) user.fullName = data.fullName;
        if (data.phone !== undefined) user.phone = data.phone;
        if (data.avatarUrl !== undefined) user.avatarUrl = data.avatarUrl;
        if (data.passwordHash !== undefined) user.passwordHash = data.passwordHash;
        if (data.isActive !== undefined) user.isActive = data.isActive;
        if (data.role?.connect?.id) user.roleId = data.role.connect.id;
        user.updatedAt = new Date();

        const res: any = { ...user };
        if (include?.role) {
          res.role = store.roles.find((r) => r.id === user.roleId);
        }
        return res;
      },
    },
    role: {
      findMany: async () => {
        return store.roles.map((r) => ({
          ...r,
          _count: {
            users: store.users.filter((u) => u.roleId === r.id).length,
            roleModulePermissions: store.roleModulePermissions.filter((rmp) => rmp.roleId === r.id).length,
          },
        }));
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return store.roles.find((r) => r.id === where.id) || null;
        if (where.name) return store.roles.find((r) => r.name === where.name) || null;
        return null;
      },
    },
    module: {
      findMany: async () => {
        return store.modules.map((m) => ({
          ...m,
          _count: {
            modulePermissions: store.modulePermissions.filter((mp) => mp.moduleId === m.id).length,
          },
        }));
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return store.modules.find((m) => m.id === where.id) || null;
        if (where.name) return store.modules.find((m) => m.name === where.name) || null;
        return null;
      },
    },
    modulePermission: {
      findMany: async ({ where }: any = {}) => {
        return store.modulePermissions
          .filter((mp) => {
            if (where?.moduleId && mp.moduleId !== where.moduleId) return false;
            if (where?.id?.in && !where.id.in.includes(mp.id)) return false;
            return true;
          })
          .map((mp) => ({
            ...mp,
            module: store.modules.find((m) => m.id === mp.moduleId),
          }));
      },
    },
    roleModulePermission: {
      findMany: async ({ where }: any) => {
        return store.roleModulePermissions
          .filter((rmp) => rmp.roleId === where.roleId)
          .map((rmp) => {
            const mp = store.modulePermissions.find((p) => p.id === rmp.modulePermissionId);
            return {
              ...rmp,
              modulePermission: mp
                ? {
                    ...mp,
                    module: store.modules.find((m) => m.id === mp.moduleId),
                  }
                : null,
            };
          });
      },
      findFirst: async ({ where }: any) => {
        return (
          store.roleModulePermissions.find((rmp) => {
            if (rmp.roleId !== where.roleId) return false;
            const mp = store.modulePermissions.find((p) => p.id === rmp.modulePermissionId);
            if (!mp) return false;
            if (where.modulePermission?.permissionKey && mp.permissionKey !== where.modulePermission.permissionKey) {
              return false;
            }
            if (where.modulePermission?.module?.name) {
              const mod = store.modules.find((m) => m.id === mp.moduleId);
              if (!mod || mod.name !== where.modulePermission.module.name) return false;
            }
            return true;
          }) || null
        );
      },
      deleteMany: async ({ where }: any) => {
        store.roleModulePermissions = store.roleModulePermissions.filter((rmp) => rmp.roleId !== where.roleId);
        return { count: 0 };
      },
      createMany: async ({ data }: any) => {
        for (const item of data) {
          store.roleModulePermissions.push({
            id: `rmp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            roleId: item.roleId,
            modulePermissionId: item.modulePermissionId,
            createdAt: new Date(),
          });
        }
        return { count: data.length };
      },
    },
    category: {
      findMany: async ({ where, select }: any = {}) => {
        const cats = store.categories.filter((c) => {
          if (where?.isActive !== undefined && Boolean(c.isActive) !== Boolean(where.isActive)) {
            return false;
          }
          return true;
        });
        const productWhere = select?._count?.select?.products?.where || { status: 'PUBLISHED' };
        return cats.map((c) => ({
          ...c,
          _count: {
            products: store.products.filter(
              (p) => p.categoryId === c.id && matchesProductWhere(p, productWhere)
            ).length,
          },
        }));
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return store.categories.find((c) => c.id === where.id) || null;
        if (where.slug) return store.categories.find((c) => c.slug === where.slug) || null;
        return null;
      },
    },
    merchant: {
      findMany: async () => store.merchants,
      findUnique: async ({ where }: any) => {
        if (where.id) return store.merchants.find((m) => m.id === where.id) || null;
        if (where.slug) return store.merchants.find((m) => m.slug === where.slug) || null;
        return null;
      },
    },
    product: {
      findMany: async ({ where, select, include, skip = 0, take = 10 }: any) => {
        const items = store.products.filter((p) => matchesProductWhere(p, where));
        const offerWhere = select?.offers?.where ?? include?.offers?.where;
        const offerOrderBy = select?.offers?.orderBy ?? include?.offers?.orderBy;

        return items.slice(skip, skip + take).map((p) => {
          const category = store.categories.find((c) => c.id === p.categoryId);
          const createdBy = store.users.find((u) => u.id === p.createdById);
          const offers = mapFilteredOffersForProduct(p.id, offerWhere, offerOrderBy);
          return {
            ...p,
            category,
            createdBy,
            offers,
            _count: { offers: offers.length },
          };
        });
      },
      findFirst: async ({ where, include, select }: any) => {
        const p = store.products.find((prod) => matchesProductWhere(prod, where));
        if (!p) return null;
        const offerWhere = select?.offers?.where ?? include?.offers?.where;
        const offerOrderBy = select?.offers?.orderBy ?? include?.offers?.orderBy;
        return {
          ...p,
          category: store.categories.find((c) => c.id === p.categoryId),
          offers: mapFilteredOffersForProduct(p.id, offerWhere, offerOrderBy),
        };
      },
      findUnique: async ({ where, include, select }: any) => {
        const p = store.products.find((prod) => matchesProductWhere(prod, where));
        if (!p) return null;
        const offerWhere = select?.offers?.where ?? include?.offers?.where;
        const offerOrderBy = select?.offers?.orderBy ?? include?.offers?.orderBy;
        return {
          ...p,
          category: store.categories.find((c) => c.id === p.categoryId),
          createdBy: store.users.find((u) => u.id === p.createdById),
          offers: mapFilteredOffersForProduct(p.id, offerWhere, offerOrderBy),
          priceHistories: store.priceHistories.filter((ph) => ph.productId === p.id),
        };
      },
      create: async ({ data }: any) => {
        const newProduct = {
          id: `prod-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          name: data.name,
          slug: data.slug,
          description: data.description || null,
          brand: data.brand || null,
          categoryId: data.categoryId,
          mainImage: data.mainImage,
          additionalImages: data.additionalImages || [],
          specifications: data.specifications || null,
          status: data.status || 'DRAFT',
          isAssignedToSmm: data.isAssignedToSmm ?? false,
          createdById: data.createdById,
          updatedById: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.products.push(newProduct);
        return {
          ...newProduct,
          category: store.categories.find((c) => c.id === newProduct.categoryId),
        };
      },
      update: async ({ where, data }: any) => {
        const product = store.products.find((p) => p.id === where.id);
        if (!product) throw new Error('Product not found');
        if (data.name !== undefined) product.name = data.name;
        if (data.description !== undefined) product.description = data.description;
        if (data.brand !== undefined) product.brand = data.brand;
        if (data.category?.connect?.id) product.categoryId = data.category.connect.id;
        if (data.mainImage !== undefined) product.mainImage = data.mainImage;
        if (data.status !== undefined) product.status = data.status;
        if (data.isAssignedToSmm !== undefined) product.isAssignedToSmm = data.isAssignedToSmm;
        if (data.updatedBy?.connect?.id) product.updatedById = data.updatedBy.connect.id;
        product.updatedAt = new Date();
        return {
          ...product,
          category: store.categories.find((c) => c.id === product.categoryId),
        };
      },
      count: async ({ where }: any = {}) => {
        return store.products.filter((p) => matchesProductWhere(p, where)).length;
      },
    },
    offer: {
      findMany: async ({ where, orderBy, skip = 0, take = 10 }: any) => {
        let items = store.offers.filter((o) => matchesOfferWhere(o, where));
        const orderList = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
        for (const ord of orderList) {
          if (ord?.sellingPrice === 'asc') {
            items.sort((a, b) => Number(a.sellingPrice) - Number(b.sellingPrice));
          } else if (ord?.discountPercentage === 'desc') {
            items.sort((a, b) => Number(b.discountPercentage) - Number(a.discountPercentage));
          } else if (ord?.createdAt === 'desc') {
            items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          } else if (ord?.id === 'asc') {
            items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          } else if (ord?.id === 'desc') {
            items.sort((a, b) => (b.id < a.id ? -1 : b.id > a.id ? 1 : 0));
          }
        }
        return items.slice(skip, skip + take).map((o) => ({
          ...o,
          product: store.products.find((p) => p.id === o.productId),
          merchant: store.merchants.find((m) => m.id === o.merchantId),
          createdBy: store.users.find((u) => u.id === o.createdById),
        }));
      },
      findFirst: async ({ where, orderBy }: any = {}) => {
        let items = store.offers.filter((o) => matchesOfferWhere(o, where));
        const orderList = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
        for (const ord of orderList) {
          if (ord?.id === 'asc') {
            items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          } else if (ord?.createdAt === 'desc') {
            items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          }
        }
        const first = items[0];
        if (!first) return null;
        return {
          ...first,
          product: store.products.find((p) => p.id === first.productId),
          merchant: store.merchants.find((m) => m.id === first.merchantId),
        };
      },
      findUnique: async ({ where }: any) => {
        const o = store.offers.find((off) => off.id === where.id);
        if (!o) return null;
        return {
          ...o,
          product: store.products.find((p) => p.id === o.productId),
          merchant: store.merchants.find((m) => m.id === o.merchantId),
          createdBy: store.users.find((u) => u.id === o.createdById),
          priceHistories: store.priceHistories.filter((ph) => ph.offerId === o.id),
          affiliateLinks: store.affiliateLinks.filter((al) => al.offerId === o.id),
        };
      },
      create: async ({ data }: any) => {
        const newOffer = {
          id: `offer-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          productId: data.productId,
          merchantId: data.merchantId,
          title: data.title,
          originalPrice: data.originalPrice,
          sellingPrice: data.sellingPrice,
          discountPercentage: data.discountPercentage,
          currency: data.currency || 'INR',
          couponCode: data.couponCode || null,
          originalUrl: data.originalUrl,
          canonicalKey: data.canonicalKey ?? null,
          canonicalUrl: data.canonicalUrl ?? null,
          affiliateUrl: data.affiliateUrl || null,
          affiliateProvider: data.affiliateProvider || null,
          conversionStatus: data.conversionStatus || 'PENDING',
          isAffiliated: data.isAffiliated ?? false,
          lastConvertedAt: data.lastConvertedAt || null,
          conversionError: data.conversionError || null,
          availability: data.availability || 'IN_STOCK',
          status: data.status || 'DRAFT',
          priceVerifiedAt: data.priceVerifiedAt || new Date(),
          priceSource: data.priceSource || 'manual',
          rejectionReason: null,
          startDate: data.startDate || null,
          endDate: data.endDate || null,
          createdById: data.createdById,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.offers.push(newOffer);
        return {
          ...newOffer,
          product: store.products.find((p) => p.id === newOffer.productId),
          merchant: store.merchants.find((m) => m.id === newOffer.merchantId),
        };
      },
      update: async ({ where, data }: any) => {
        const offer = store.offers.find((o) => o.id === where.id);
        if (!offer) throw new Error('Offer not found');
        const nextData = { ...data };
        if (nextData.merchant?.connect?.id) {
          nextData.merchantId = nextData.merchant.connect.id;
          delete nextData.merchant;
        }
        Object.assign(offer, nextData);
        offer.updatedAt = new Date();
        return {
          ...offer,
          product: store.products.find((p) => p.id === offer.productId),
          merchant: store.merchants.find((m) => m.id === offer.merchantId),
        };
      },
      count: async ({ where }: any = {}) => {
        return store.offers.filter((o) => {
          if (where?.status && o.status !== where.status) return false;
          if (where?.conversionStatus && o.conversionStatus !== where.conversionStatus) return false;
          if (where?.isAffiliated !== undefined && o.isAffiliated !== where.isAffiliated) return false;
          return true;
        }).length;
      },
    },
    priceHistory: {
      create: async ({ data }: any) => {
        const ph = {
          id: `ph-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          productId: data.productId,
          offerId: data.offerId || null,
          price: data.price,
          originalPrice: data.originalPrice || null,
          discountPercentage: data.discountPercentage || null,
          currency: data.currency || 'INR',
          source: data.source || 'manual',
          recordedAt: new Date(),
        };
        store.priceHistories.push(ph);
        return ph;
      },
      findMany: async ({ where, take = 20 }: any) => {
        return store.priceHistories
          .filter((ph) => ph.productId === where.productId)
          .slice(0, take)
          .map((ph) => ({
            ...ph,
            offer: store.offers.find((o) => o.id === ph.offerId),
          }));
      },
    },
    affiliateLink: {
      create: async ({ data }: any) => {
        const link = {
          id: `aff-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          offerId: data.offerId || null,
          originalUrl: data.originalUrl,
          affiliateUrl: data.affiliateUrl,
          provider: data.provider || 'CUELINKS',
          subId1: data.subId1 || null,
          subId2: data.subId2 || null,
          status: data.status || 'ACTIVE',
          createdById: data.createdById,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.affiliateLinks.push(link);
        return link;
      },
      findMany: async ({ where, skip = 0, take = 20 }: any) => {
        let items = store.affiliateLinks.filter((al) => {
          if (where?.offerId && al.offerId !== where.offerId) return false;
          if (where?.status && al.status !== where.status) return false;
          return true;
        });
        return items.slice(skip, skip + take);
      },
      findUnique: async ({ where }: any) => {
        return store.affiliateLinks.find((al) => al.id === where.id) || null;
      },
      count: async () => store.affiliateLinks.length,
    },
    discoveredProduct: {
      findMany: async () => store.discoveredProducts,
      findByExternalId: async (merchantId: string, externalId: string) => {
        return (
          store.discoveredProducts.find(
            (dp) => dp.merchantId === merchantId && dp.externalId === externalId
          ) || null
        );
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return store.discoveredProducts.find((dp) => dp.id === where.id) || null;
        if (where.merchantId_externalId) {
          return (
            store.discoveredProducts.find(
              (dp) =>
                dp.merchantId === where.merchantId_externalId.merchantId &&
                dp.externalId === where.merchantId_externalId.externalId
            ) || null
          );
        }
        return null;
      },
      create: async ({ data }: any) => {
        const duplicate = store.discoveredProducts.find(
          (d) => d.merchantId === data.merchantId && d.externalId === data.externalId
        );
        if (duplicate) {
          const err: any = new Error('Unique constraint failed on the fields: (`merchantId`,`externalId`)');
          err.code = 'P2002';
          throw err;
        }
        const dp = {
          id: `disc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          ...data,
          discoveredAt: new Date(),
        };
        store.discoveredProducts.push(dp);
        return dp;
      },
      update: async ({ where, data }: any) => {
        const dp = store.discoveredProducts.find((d) => d.id === where.id);
        if (!dp) throw new Error('Discovered product not found');
        if (data.imported !== undefined) dp.imported = data.imported;
        if (data.importedProductId !== undefined) dp.importedProductId = data.importedProductId;
        return dp;
      },
      count: async () => store.discoveredProducts.length,
    },
    refreshToken: {
      create: async ({ data }: any) => {
        const token = {
          id: `rt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          userId: data.userId,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          revokedAt: null,
          createdAt: new Date(),
        };
        store.refreshTokens.push(token);
        return token;
      },
      findUnique: async ({ where }: any) => {
        const token = store.refreshTokens.find((t) => t.tokenHash === where.tokenHash);
        if (!token) return null;
        const user = store.users.find((u) => u.id === token.userId);
        return {
          ...token,
          user: user
            ? {
                ...user,
                role: store.roles.find((r) => r.id === user.roleId),
              }
            : null,
        };
      },
      update: async ({ where, data }: any) => {
        const token = store.refreshTokens.find((t) => t.id === where.id);
        if (!token) throw new Error('Token not found');
        if (data.revokedAt) token.revokedAt = data.revokedAt;
        return token;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const token of store.refreshTokens) {
          if (token.userId === where.userId && (where.revokedAt === null ? token.revokedAt === null : true)) {
            token.revokedAt = data.revokedAt;
            count++;
          }
        }
        return { count };
      },
      deleteMany: async () => ({ count: 0 }),
    },
    auditLog: {
      create: async ({ data }: any) => {
        const log = {
          id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          actorUserId: data.actorUserId,
          action: data.action,
          moduleName: data.moduleName,
          entityId: data.entityId,
          metadata: data.metadata,
          createdAt: new Date(),
        };
        store.auditLogs.push(log);
        return log;
      },
      findMany: async () => store.auditLogs,
      count: async () => store.auditLogs.length,
    },
    cart: {
      findUnique: async ({ where }: any) => {
        let cart: any = null;
        if (where.customerId) cart = store.carts.find((c) => c.customerId === where.customerId);
        if (where.id) cart = store.carts.find((c) => c.id === where.id);
        if (!cart) return null;

        const items = store.cartItems
          .filter((ci) => ci.cartId === cart.id)
          .map((ci) => {
            const offer = store.offers.find((o) => o.id === ci.offerId);
            const product = offer ? store.products.find((p) => p.id === offer.productId) : null;
            const merchant = offer ? store.merchants.find((m) => m.id === offer.merchantId) : null;
            const affLinks = offer ? store.affiliateLinks.filter((al) => al.offerId === offer.id) : [];

            return {
              ...ci,
              offer: offer
                ? {
                    ...offer,
                    product,
                    merchant,
                    affiliateLinks: affLinks,
                  }
                : null,
            };
          });

        return { ...cart, items };
      },
      create: async ({ data }: any) => {
        const cart = {
          id: `cart-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          customerId: data.customerId,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.carts.push(cart);
        return cart;
      },
    },
    cartItem: {
      findUnique: async ({ where }: any) => {
        if (where.id) {
          const item = store.cartItems.find((ci) => ci.id === where.id);
          if (!item) return null;
          const cart = store.carts.find((c) => c.id === item.cartId);
          const offer = store.offers.find((o) => o.id === item.offerId);
          return { ...item, cart, offer };
        }
        if (where.cartId_offerId) {
          return (
            store.cartItems.find(
              (ci) =>
                ci.cartId === where.cartId_offerId.cartId &&
                ci.offerId === where.cartId_offerId.offerId
            ) || null
          );
        }
        return null;
      },
      findMany: async ({ where }: any) => {
        let items = store.cartItems;
        if (where?.cartId) items = items.filter((ci) => ci.cartId === where.cartId);
        return items.map((ci) => {
          const offer = store.offers.find((o) => o.id === ci.offerId);
          const product = offer ? store.products.find((p) => p.id === offer.productId) : null;
          const merchant = offer ? store.merchants.find((m) => m.id === offer.merchantId) : null;
          return {
            ...ci,
            offer: offer ? { ...offer, product, merchant } : null,
          };
        });
      },
      create: async ({ data }: any) => {
        const item = {
          id: `ci-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          cartId: data.cartId,
          offerId: data.offerId,
          quantity: data.quantity || 1,
          priceSnapshot: data.priceSnapshot,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.cartItems.push(item);
        const offer = store.offers.find((o) => o.id === item.offerId);
        const product = offer ? store.products.find((p) => p.id === offer.productId) : null;
        const merchant = offer ? store.merchants.find((m) => m.id === offer.merchantId) : null;
        return { ...item, offer: offer ? { ...offer, product, merchant } : null };
      },
      update: async ({ where, data }: any) => {
        const item = store.cartItems.find((ci) => ci.id === where.id);
        if (!item) throw new Error('Cart item not found');
        if (data.quantity !== undefined) item.quantity = data.quantity;
        item.updatedAt = new Date();
        const offer = store.offers.find((o) => o.id === item.offerId);
        const product = offer ? store.products.find((p) => p.id === offer.productId) : null;
        const merchant = offer ? store.merchants.find((m) => m.id === offer.merchantId) : null;
        return { ...item, offer: offer ? { ...offer, product, merchant } : null };
      },
      delete: async ({ where }: any) => {
        const idx = store.cartItems.findIndex((ci) => ci.id === where.id);
        if (idx !== -1) {
          const deleted = store.cartItems.splice(idx, 1)[0];
          return deleted;
        }
        return null;
      },
      deleteMany: async ({ where }: any) => {
        const initial = store.cartItems.length;
        if (where?.cartId) {
          store.cartItems = store.cartItems.filter((ci) => ci.cartId !== where.cartId);
        }
        return { count: initial - store.cartItems.length };
      },
      count: async ({ where }: any) => {
        let items = store.cartItems;
        if (where?.cartId) items = items.filter((ci) => ci.cartId === where.cartId);
        return items.length;
      },
    },
    wishlist: {
      findUnique: async ({ where, include }: any) => {
        let wishlist: any = null;
        if (where.customerId) wishlist = store.wishlists.find((w) => w.customerId === where.customerId);
        if (where.id) wishlist = store.wishlists.find((w) => w.id === where.id);
        if (!wishlist) return null;

        const offerWhere = include?.items?.include?.product?.include?.offers?.where || {
          status: 'PUBLISHED',
        };

        const items = store.wishlistItems
          .filter((wi) => wi.wishlistId === wishlist.id)
          .map((wi) => {
            const product = store.products.find((p) => p.id === wi.productId);
            const category = product ? store.categories.find((c) => c.id === product.categoryId) : null;
            const offers = product
              ? mapFilteredOffersForProduct(product.id, offerWhere)
              : [];

            return {
              ...wi,
              product: product
                ? {
                    ...product,
                    category,
                    offers,
                  }
                : null,
            };
          });

        return { ...wishlist, items };
      },
      create: async ({ data }: any) => {
        const wishlist = {
          id: `w-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          customerId: data.customerId,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.wishlists.push(wishlist);
        return wishlist;
      },
    },
    wishlistItem: {
      findUnique: async ({ where }: any) => {
        if (where.id) {
          const item = store.wishlistItems.find((wi) => wi.id === where.id);
          if (!item) return null;
          const wishlist = store.wishlists.find((w) => w.id === item.wishlistId);
          const product = store.products.find((p) => p.id === item.productId);
          return { ...item, wishlist, product };
        }
        if (where.wishlistId_productId) {
          return (
            store.wishlistItems.find(
              (wi) =>
                wi.wishlistId === where.wishlistId_productId.wishlistId &&
                wi.productId === where.wishlistId_productId.productId
            ) || null
          );
        }
        return null;
      },
      findMany: async ({ where }: any) => {
        let items = store.wishlistItems;
        if (where?.wishlistId) items = items.filter((wi) => wi.wishlistId === where.wishlistId);
        return items;
      },
      create: async ({ data }: any) => {
        const item = {
          id: `wi-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          wishlistId: data.wishlistId,
          productId: data.productId,
          createdAt: new Date(),
        };
        store.wishlistItems.push(item);
        const product = store.products.find((p) => p.id === item.productId);
        const category = product ? store.categories.find((c) => c.id === product.categoryId) : null;
        const offers = product ? store.offers.filter((o) => o.productId === product.id) : [];
        return {
          ...item,
          product: product ? { ...product, category, offers } : null,
        };
      },
      delete: async ({ where }: any) => {
        const idx = store.wishlistItems.findIndex((wi) => wi.id === where.id);
        if (idx !== -1) {
          const deleted = store.wishlistItems.splice(idx, 1)[0];
          return deleted;
        }
        return null;
      },
      count: async ({ where }: any) => {
        let items = store.wishlistItems;
        if (where?.wishlistId) items = items.filter((wi) => wi.wishlistId === where.wishlistId);
        return items.length;
      },
    },
    affiliateClick: {
      create: async ({ data }: any) => {
        const click = {
          id: `clk-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          ...data,
          clickedAt: new Date(),
        };
        store.affiliateClicks.push(click);
        const offer = store.offers.find((o) => o.id === data.offerId);
        const product = store.products.find((p) => p.id === data.productId);
        const merchant = store.merchants.find((m) => m.id === data.merchantId);
        return {
          ...click,
          offer: offer ? { ...offer, merchant } : null,
          product,
        };
      },
      findUnique: async ({ where }: any) => {
        const click = store.affiliateClicks.find((c) => c.clickReference === where.clickReference);
        if (!click) return null;
        const offer = store.offers.find((o) => o.id === click.offerId);
        const product = store.products.find((p) => p.id === click.productId);
        const merchant = store.merchants.find((m) => m.id === click.merchantId);
        const affLinks = offer ? store.affiliateLinks.filter((al) => al.offerId === offer.id) : [];
        return {
          ...click,
          offer: offer ? { ...offer, merchant, affiliateLinks: affLinks } : null,
          product,
          merchant,
        };
      },
      count: async () => store.affiliateClicks.length,
    },
    cuelinksCampaign: {
      findMany: async ({ where = {}, orderBy = {}, skip = 0, take = 50 }: any = {}) => {
        let results = [...store.cuelinksCampaigns];
        if (where.accessStatus) {
          results = results.filter((c) => c.accessStatus.toLowerCase() === where.accessStatus.toLowerCase());
        }
        if (where.category) {
          results = results.filter((c) => c.category && c.category.toLowerCase().includes(where.category.toLowerCase()));
        }
        if (where.country) {
          results = results.filter((c) => c.country && c.country.toLowerCase() === where.country.toLowerCase());
        }
        if (where.name?.contains) {
          results = results.filter((c) => c.name.toLowerCase().includes(where.name.contains.toLowerCase()));
        }
        if (where.OR) {
          results = results.filter((c) => {
            return where.OR.some((clause: any) => {
              if (clause.name?.contains) {
                return c.name.toLowerCase().includes(clause.name.contains.toLowerCase());
              }
              if (clause.domain?.contains) {
                return c.domain && c.domain.toLowerCase().includes(clause.domain.contains.toLowerCase());
              }
              return false;
            });
          });
        }
        // Sorting
        if (orderBy.lastSyncedAt) {
          results.sort((a, b) => orderBy.lastSyncedAt === 'asc' ? a.lastSyncedAt.getTime() - b.lastSyncedAt.getTime() : b.lastSyncedAt.getTime() - a.lastSyncedAt.getTime());
        } else if (orderBy.name) {
          results.sort((a, b) => orderBy.name === 'asc' ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name));
        }
        return results.slice(skip, skip + take);
      },
      count: async ({ where = {} }: any = {}) => {
        let results = [...store.cuelinksCampaigns];
        if (where.accessStatus) {
          results = results.filter((c) => c.accessStatus.toLowerCase() === where.accessStatus.toLowerCase());
        }
        if (where.OR) {
          results = results.filter((c) => {
            return where.OR.some((clause: any) => {
              if (clause.name?.contains) {
                return c.name.toLowerCase().includes(clause.name.contains.toLowerCase());
              }
              if (clause.domain?.contains) {
                return c.domain && c.domain.toLowerCase().includes(clause.domain.contains.toLowerCase());
              }
              return false;
            });
          });
        }
        return results.length;
      },
      findUnique: async ({ where }: any) => {
        if (where.id) {
          return store.cuelinksCampaigns.find((c) => c.id === where.id) || null;
        }
        if (where.externalCampaignId) {
          return store.cuelinksCampaigns.find((c) => c.externalCampaignId === where.externalCampaignId) || null;
        }
        return null;
      },
      findFirst: async ({ where }: any) => {
        return store.cuelinksCampaigns.find((c) => {
          if (where.id && c.id !== where.id) return false;
          if (where.externalCampaignId && c.externalCampaignId !== where.externalCampaignId) return false;
          return true;
        }) || null;
      },
      create: async ({ data }: any) => {
        const item = {
          id: data.id || `campaign-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          ...data,
          lastSyncedAt: data.lastSyncedAt || new Date(),
          createdAt: data.createdAt || new Date(),
          updatedAt: data.updatedAt || new Date(),
        };
        store.cuelinksCampaigns.push(item);
        return item;
      },
      update: async ({ where, data }: any) => {
        const idx = store.cuelinksCampaigns.findIndex((c) => (where.id && c.id === where.id) || (where.externalCampaignId && c.externalCampaignId === where.externalCampaignId));
        if (idx === -1) throw new Error('CuelinksCampaign not found');
        store.cuelinksCampaigns[idx] = {
          ...store.cuelinksCampaigns[idx],
          ...data,
          updatedAt: new Date(),
        };
        return store.cuelinksCampaigns[idx];
      },
      upsert: async ({ where, update, create }: any) => {
        const idx = store.cuelinksCampaigns.findIndex((c) => where.externalCampaignId && c.externalCampaignId === where.externalCampaignId);
        if (idx !== -1) {
          store.cuelinksCampaigns[idx] = {
            ...store.cuelinksCampaigns[idx],
            ...update,
            updatedAt: new Date(),
          };
          return store.cuelinksCampaigns[idx];
        } else {
          const item = {
            id: create.id || `campaign-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            ...create,
            lastSyncedAt: create.lastSyncedAt || new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          store.cuelinksCampaigns.push(item);
          return item;
        }
      },
    },
    cuelinksTransaction: {
      findMany: async ({ where = {}, orderBy = {}, skip = 0, take = 50, select }: any = {}) => {
        let results = [...store.cuelinksTransactions];
        if (where.status?.equals) {
          results = results.filter((t) => t.status.toLowerCase() === where.status.equals.toLowerCase());
        }
        if (where.campaignId) {
          results = results.filter((t) => Number(t.campaignId) === Number(where.campaignId));
        }
        if (where.subId?.contains) {
          results = results.filter((t) => t.subId && t.subId.toLowerCase().includes(where.subId.contains.toLowerCase()));
        }
        if (where.invoiceNumber?.contains) {
          results = results.filter((t) => t.invoiceNumber && t.invoiceNumber.toLowerCase().includes(where.invoiceNumber.contains.toLowerCase()));
        }
        if (where.transactionDate?.gte) {
          results = results.filter((t) => new Date(t.transactionDate) >= new Date(where.transactionDate.gte));
        }
        if (where.transactionDate?.lte) {
          results = results.filter((t) => new Date(t.transactionDate) <= new Date(where.transactionDate.lte));
        }
        if (where.OR) {
          results = results.filter((t) => {
            return where.OR.some((clause: any) => {
              if (clause.externalTransactionId?.contains) return t.externalTransactionId.includes(clause.externalTransactionId.contains);
              if (clause.productName?.contains) return t.productName && t.productName.toLowerCase().includes(clause.productName.contains.toLowerCase());
              if (clause.campaignName?.contains) return t.campaignName && t.campaignName.toLowerCase().includes(clause.campaignName.contains.toLowerCase());
              if (clause.orderId?.contains) return t.orderId && t.orderId.toLowerCase().includes(clause.orderId.contains.toLowerCase());
              if (clause.merchantRefId?.contains) return t.merchantRefId && t.merchantRefId.toLowerCase().includes(clause.merchantRefId.contains.toLowerCase());
              if (clause.subId?.contains) return t.subId && t.subId.toLowerCase().includes(clause.subId.contains.toLowerCase());
              return false;
            });
          });
        }
        const sliced = results.slice(skip, skip + take);
        if (select) {
          return sliced.map((item) => {
            const projected: any = {};
            for (const key of Object.keys(select)) {
              if (select[key]) {
                projected[key] = item[key];
              }
            }
            return projected;
          });
        }
        return sliced;
      },
      count: async ({ where = {} }: any = {}) => {
        let results = [...store.cuelinksTransactions];
        if (where.status?.equals) {
          results = results.filter((t) => t.status.toLowerCase() === where.status.equals.toLowerCase());
        }
        if (where.campaignId) {
          results = results.filter((t) => Number(t.campaignId) === Number(where.campaignId));
        }
        if (where.subId?.contains) {
          results = results.filter((t) => t.subId && t.subId.toLowerCase().includes(where.subId.contains.toLowerCase()));
        }
        if (where.invoiceNumber?.contains) {
          results = results.filter((t) => t.invoiceNumber && t.invoiceNumber.toLowerCase().includes(where.invoiceNumber.contains.toLowerCase()));
        }
        if (where.transactionDate?.gte) {
          results = results.filter((t) => new Date(t.transactionDate) >= new Date(where.transactionDate.gte));
        }
        if (where.transactionDate?.lte) {
          results = results.filter((t) => new Date(t.transactionDate) <= new Date(where.transactionDate.lte));
        }
        return results.length;
      },
      findUnique: async ({ where }: any) => {
        if (where.id) {
          return store.cuelinksTransactions.find((t) => t.id === where.id) || null;
        }
        if (where.externalTransactionId) {
          return store.cuelinksTransactions.find((t) => String(t.externalTransactionId) === String(where.externalTransactionId)) || null;
        }
        return null;
      },
      findFirst: async ({ where }: any) => {
        return store.cuelinksTransactions.find((t) => {
          if (where.id && t.id !== where.id) return false;
          if (where.externalTransactionId && String(t.externalTransactionId) !== String(where.externalTransactionId)) return false;
          if (where.OR) {
            return where.OR.some((clause: any) => {
              if (clause.id && t.id === clause.id) return true;
              if (clause.externalTransactionId && String(t.externalTransactionId) === String(clause.externalTransactionId)) return true;
              return false;
            });
          }
          return true;
        }) || null;
      },
      create: async ({ data }: any) => {
        const item = {
          id: data.id || `tx-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          ...data,
          lastSyncedAt: data.lastSyncedAt || new Date(),
          createdAt: data.createdAt || new Date(),
          updatedAt: data.updatedAt || new Date(),
        };
        store.cuelinksTransactions.push(item);
        return item;
      },
      update: async ({ where, data }: any) => {
        const idx = store.cuelinksTransactions.findIndex(
          (t) => (where.id && t.id === where.id) || (where.externalTransactionId && String(t.externalTransactionId) === String(where.externalTransactionId))
        );
        if (idx === -1) throw new Error('CuelinksTransaction not found');
        store.cuelinksTransactions[idx] = {
          ...store.cuelinksTransactions[idx],
          ...data,
          updatedAt: new Date(),
        };
        return store.cuelinksTransactions[idx];
      },
      upsert: async ({ where, update, create }: any) => {
        const idx = store.cuelinksTransactions.findIndex(
          (t) => where.externalTransactionId && String(t.externalTransactionId) === String(where.externalTransactionId)
        );
        if (idx !== -1) {
          store.cuelinksTransactions[idx] = {
            ...store.cuelinksTransactions[idx],
            ...update,
            updatedAt: new Date(),
          };
          return store.cuelinksTransactions[idx];
        } else {
          const item = {
            id: create.id || `tx-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
            ...create,
            lastSyncedAt: create.lastSyncedAt || new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          store.cuelinksTransactions.push(item);
          return item;
        }
      },
    },
    cuelinksTransactionSyncLog: {
      create: async ({ data }: any) => {
        const item = {
          id: data.id || `synclog-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          ...data,
          startedAt: data.startedAt || new Date(),
          createdAt: new Date(),
        };
        store.cuelinksTransactionSyncLogs.push(item);
        return item;
      },
      update: async ({ where, data }: any) => {
        const idx = store.cuelinksTransactionSyncLogs.findIndex((l) => l.id === where.id);
        if (idx !== -1) {
          store.cuelinksTransactionSyncLogs[idx] = {
            ...store.cuelinksTransactionSyncLogs[idx],
            ...data,
          };
          return store.cuelinksTransactionSyncLogs[idx];
        }
        return null;
      },
      findFirst: async ({ where = {}, orderBy = {} }: any = {}) => {
        let results = [...store.cuelinksTransactionSyncLogs];
        if (where.status) {
          results = results.filter((l) => l.status === where.status);
        }
        if (where.isPartial !== undefined) {
          results = results.filter((l) => Boolean(l.isPartial) === Boolean(where.isPartial));
        }
        if (where.lastProcessedDate && where.lastProcessedDate.not === null) {
          results = results.filter((l) => l.lastProcessedDate != null);
        }
        if (orderBy?.startedAt === 'desc' || orderBy?.completedAt === 'desc') {
          results.sort((a, b) => new Date(b.startedAt || 0).getTime() - new Date(a.startedAt || 0).getTime());
        }
        return results[0] || null;
      },
      findMany: async ({ where = {} }: any = {}) => {
        return store.cuelinksTransactionSyncLogs;
      },
      count: async () => store.cuelinksTransactionSyncLogs.length,
    },
    $queryRaw: async () => [{ '1': 1 }],
    $transaction: async (cb: any) => {
      const snapshot: Record<string, any[]> = {};
      for (const key of Object.keys(store) as Array<keyof MockStore>) {
        if (Array.isArray(store[key])) {
          snapshot[key] = structuredClone(store[key]);
        }
      }
      try {
        return await cb(mockPrisma);
      } catch (err) {
        for (const key of Object.keys(snapshot) as Array<keyof MockStore>) {
          store[key].splice(0, store[key].length, ...snapshot[key]);
        }
        throw err;
      }
    },
    $disconnect: async () => {},
  };

  return mockPrisma;
}
