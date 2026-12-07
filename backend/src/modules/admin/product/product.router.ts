import { Router } from 'express';
import { adminProductController } from './product.controller.js';
import { authenticate, requireRole } from '../../../middlewares/authMiddleware.js';
import { requirePermission } from '../../../middlewares/permissionMiddleware.js';
import { validateRequest } from '../../../middlewares/validateRequest.js';
import {
  listAdminProductsQuerySchema,
  adminProductIdParamSchema,
  rejectProductSchema,
} from './product.validator.js';
import { MODULES, PERMISSIONS } from '../../../constants/modules.js';
import { ROLES } from '../../../constants/roles.js';

const router = Router();

// All admin product routes require authentication and SUPER_ADMIN role
router.use(authenticate);
router.use(requireRole(ROLES.SUPER_ADMIN));

router.get(
  '/',
  requirePermission(MODULES.PRODUCT, PERMISSIONS.VIEW),
  validateRequest({ query: listAdminProductsQuerySchema }),
  adminProductController.listProducts
);

router.get(
  '/:id',
  requirePermission(MODULES.PRODUCT, PERMISSIONS.VIEW),
  validateRequest({ params: adminProductIdParamSchema }),
  adminProductController.getProductById
);

router.patch(
  '/:id/approve',
  requirePermission(MODULES.PRODUCT, PERMISSIONS.APPROVE),
  validateRequest({ params: adminProductIdParamSchema }),
  adminProductController.approveProduct
);

router.patch(
  '/:id/reject',
  requirePermission(MODULES.PRODUCT, PERMISSIONS.REJECT),
  validateRequest({ params: adminProductIdParamSchema, body: rejectProductSchema }),
  adminProductController.rejectProduct
);

router.patch(
  '/:id/publish',
  requirePermission(MODULES.PRODUCT, PERMISSIONS.MANAGE),
  validateRequest({ params: adminProductIdParamSchema }),
  adminProductController.publishProduct
);

export default router;
