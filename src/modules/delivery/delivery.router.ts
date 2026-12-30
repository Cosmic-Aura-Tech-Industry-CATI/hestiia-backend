import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as controller from './delivery.controller.js';

const router = Router();

// 1. Public Endpoints (Static routes first)
router.get('/serviceability', controller.checkServiceability);
router.get('/geocode', controller.geocodeLocation);
router.get('/zones', controller.getDeliveryZones);
router.get('/status', controller.getStatus);

// 2. Staff / Dispatcher Protected Static Endpoints (MUST appear before /:orderNumber)
router.get(
  '/stats',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getDeliveryStats
);

router.get(
  '/',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getAllDeliveries
);

router.get(
  '/riders',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getRiders
);

router.post(
  '/riders',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.createRider
);

router.delete(
  '/riders/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.deleteRider
);

// 3. Verified Customer Tracking Route (guest cookie/header, tracking token, or phone proof)
router.get('/track/:orderNumber', optionalAuth, guestIdentityMiddleware, controller.getDeliveryByOrder);

router.post(
  '/:orderNumber/assign',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.assignRider
);

router.patch(
  '/:orderNumber/status',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.updateTrackingStatus
);

router.post(
  '/:orderNumber/verify-otp',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.verifyDeliveryOtp
);

// 4. Admin Zone Configuration
router.put(
  '/zones',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.updateDeliveryZones
);

export default router;
export const deliveryRouter = router;
