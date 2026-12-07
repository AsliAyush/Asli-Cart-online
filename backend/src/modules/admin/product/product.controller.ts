import { Request, Response, NextFunction } from 'express';
import { productService } from '../../../services/product.service.js';
import { ResponseFormatter } from '../../../utils/apiResponse.js';

export class AdminProductController {
  async listProducts(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { page, limit, categoryId, status, brand, search, isAssignedToSmm } = req.query as any;
      const result = await productService.listProducts({
        page: Number(page) || 1,
        limit: Number(limit) || 10,
        categoryId,
        status,
        brand,
        search,
        isAssignedToSmm,
      });

      ResponseFormatter.paginated(
        res,
        result.items,
        Number(page) || 1,
        Number(limit) || 10,
        result.total,
        'Products retrieved successfully'
      );
    } catch (err) {
      next(err);
    }
  }

  async getProductById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const product = await productService.getProductById(req.params.id);
      ResponseFormatter.success(res, 'Product details retrieved successfully', product);
    } catch (err) {
      next(err);
    }
  }

  async approveProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const updated = await productService.approveProduct(
        req.params.id,
        req.user!.id,
        req.user!.roleName
      );
      ResponseFormatter.success(res, 'Product successfully approved', updated);
    } catch (err) {
      next(err);
    }
  }

  async rejectProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const reason = req.body?.reason || req.body?.rejectionReason;
      const updated = await productService.rejectProduct(
        req.params.id,
        reason,
        req.user!.id,
        req.user!.roleName
      );
      ResponseFormatter.success(res, 'Product successfully rejected', updated);
    } catch (err) {
      next(err);
    }
  }

  async publishProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const updated = await productService.publishProduct(
        req.params.id,
        req.user!.id,
        req.user!.roleName
      );
      ResponseFormatter.success(res, 'Product successfully published', updated);
    } catch (err) {
      next(err);
    }
  }
}

export const adminProductController = new AdminProductController();
