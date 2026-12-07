import prisma from '../infra/database/prisma.js';
import { Prisma } from '@prisma/client';

export class CategoryRepository {
  async findAll(db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.category.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: { products: true },
        },
      },
    });
  }

  async findById(id: string, db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.category.findUnique({
      where: { id },
    });
  }

  async findBySlug(slug: string, db: typeof prisma | Prisma.TransactionClient = prisma) {
    return db.category.findUnique({
      where: { slug },
    });
  }
}

export const categoryRepository = new CategoryRepository();

