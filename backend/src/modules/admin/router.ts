import { Router } from 'express';
import authRouter from './auth/auth.router.js';
import userRouter from './user/user.router.js';
import roleRouter from './role/role.router.js';
import moduleRouter from './module/module.router.js';
import dashboardRouter from './dashboard/dashboard.router.js';
import auditLogRouter from './auditLog/auditLog.router.js';
import offerRouter from './offer/offer.router.js';
import productRouter from './product/product.router.js';
import integrationsRouter from './integrations/cuelinks.router.js';

const router = Router();

router.use('/auth', authRouter);
router.use('/dashboard', dashboardRouter);
router.use('/users', userRouter);
router.use('/roles', roleRouter);
router.use('/modules', moduleRouter);
router.use('/audit-logs', auditLogRouter);
router.use('/products', productRouter);
router.use('/offers', offerRouter);
router.use('/integrations', integrationsRouter);

export default router;

