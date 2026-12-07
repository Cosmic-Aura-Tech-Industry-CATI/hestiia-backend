import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as controller from './pricing.controller.js';

const router = Router();

// 1. Public Endpoints
router.post('/calculate', controller.calculateBillQuote);
router.post('/quote', controller.calculateBillQuote);
router.get('/rules', controller.getPublicPricingRules);
router.get('/tax-estimate', controller.getTaxEstimate);
router.get('/status', controller.getStatus);

// 2. Admin Protected Endpoints
router.get(
  '/admin/rules',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getAdminPricingRules
);

router.post(
  '/rules',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.createPricingRule
);

router.patch(
  '/rules/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.updatePricingRule
);

router.delete(
  '/rules/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.deletePricingRule
);

export default router;
export const pricingRouter = router;
