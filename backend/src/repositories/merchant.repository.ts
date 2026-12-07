import prisma from '../infra/database/prisma.js';
import { Prisma } from '@prisma/client';

export class MerchantRepository {
  async findAll(db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.merchant.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: { offers: true },
        },
      },
    });
  }

  async findById(id: string, db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.merchant.findUnique({
      where: { id },
    });
  }

  async findBySlug(slug: string, db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.merchant.findUnique({
      where: { slug },
    });
  }
}

export const merchantRepository = new MerchantRepository();

