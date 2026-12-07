import { Request, Response, NextFunction } from 'express';
import { productDiscoveryService } from './productDiscovery.service.js';
import { serpApiDiscoveryService } from '../../../services/serpapiDiscovery.service.js';
import { ResponseFormatter } from '../../../utils/apiResponse.js';
import { AppError } from '../../../utils/appError.js';

export class ProductDiscoveryController {
  async searchDiscovered(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { keyword, category, merchant, limit } = req.query as any;
      const items = await productDiscoveryService.searchDiscovered({
        keyword,
        category,
        merchant,
        limit: Number(limit) || 20,
      });

      ResponseFormatter.success(res, 'Discovered products retrieved successfully', items);
    } catch (err) {
      next(err);
    }
  }

  async getDiscoveredItem(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const item = await productDiscoveryService.getDiscoveredItem(req.params.externalId);
      ResponseFormatter.success(res, 'Discovered product details retrieved successfully', item);
    } catch (err) {
      next(err);
    }
  }

  async importProduct(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await productDiscoveryService.importProduct(
        req.body.externalId,
        req.user!.id
      );
      ResponseFormatter.created(res, result.message, {
        product: result.product,
        offer: result.offer,
      });
    } catch (err) {
      next(err);
    }
  }

  async previewSerpApiDiscovery(req: Request, res: Response, next: NextFunction): Promise<void> {
    const abortController = new AbortController();
    const onResponseClose = () => {
      if (!res.writableFinished) {
        abortController.abort(
          new AppError('Client closed connection before SerpAPI preview completed', 499)
        );
      }
    };

    if (typeof res.on === 'function') {
      res.on('close', onResponseClose);
    }

    try {
      const preview = await serpApiDiscoveryService.previewDiscovery(req.body, {
        cacheScope: req.user?.roleName || 'staff',
        signal: abortController.signal,
      });
      if (!res.writableEnded && !abortController.signal.aborted) {
        ResponseFormatter.success(
          res,
          'SerpAPI discovery preview generated successfully (read-only dry run)',
          preview
        );
      }
    } catch (err) {
      if (!abortController.signal.aborted) {
        next(err);
      }
    } finally {
      if (typeof res.off === 'function') {
        res.off('close', onResponseClose);
      }
    }
  }

  async importSerpApiDiscovery(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await serpApiDiscoveryService.importDiscovery(req.body, req.user!.id);
      ResponseFormatter.created(res, result.message, result);
    } catch (err) {
      next(err);
    }
  }
}

export const productDiscoveryController = new ProductDiscoveryController();

