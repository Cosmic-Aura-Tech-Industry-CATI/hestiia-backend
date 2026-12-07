import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as controller from './contact.controller.js';

const router = Router();

// 1. Public Endpoints
router.post('/', controller.submitInquiry);
router.get('/status', controller.getStatus);

// 2. Protected Admin Endpoints
router.get(
  '/stats',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getContactStats
);

router.get(
  '/',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getInquiries
);

router.get(
  '/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getInquiryById
);

router.patch(
  '/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.updateInquiry
);

// 3. Admin Delete Endpoint
router.delete(
  '/:id',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.deleteInquiry
);

export default router;
export const contactRouter = router;
