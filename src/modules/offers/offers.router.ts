import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as controller from './offers.controller.js';

const router = Router();

// 1. Public Endpoints
router.get('/', controller.getPublicOffers);
router.get('/banners', controller.getBannerOffers);
router.post('/validate', controller.validateCoupon);
router.get('/status', controller.getStatus);

// 2. Admin Protected Static Routes (MUST appear before /:code)
router.get(
  '/stats',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getOffersStats
);

router.get(
  '/admin/all',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getAdminOffers
);

// 3. Public Parameterized Lookup (after static routes)
router.get('/:code', controller.getOfferByCode);

router.post(
  '/',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.createOffer
);

router.patch(
  '/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.updateOffer
);

router.delete(
  '/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.deleteOffer
);

export default router;
export const offersRouter = router;
