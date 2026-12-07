import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as controller from './loyalty.controller.js';

const router = Router();

// 1. Public & Verified Customer Endpoints
router.get('/rewards', controller.getRewardsCatalog);
router.get('/status', controller.getStatus);
router.get('/profile', optionalAuth, guestIdentityMiddleware, controller.getMyProfile);
router.get('/me', optionalAuth, guestIdentityMiddleware, controller.getMyProfile);
router.post('/redeem', optionalAuth, guestIdentityMiddleware, controller.redeemPoints);
router.post('/vouchers/redeem', optionalAuth, guestIdentityMiddleware, controller.redeemVoucher);

// 2. Staff / Admin Protected Endpoints
router.get(
  '/stats',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getLoyaltyStats
);

router.get(
  '/customer/:idOrPhone',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getCustomerProfile
);

// 3. Admin Points Adjustment
router.post(
  '/adjust',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.manualAdjustment
);

export default router;
export const loyaltyRouter = router;
