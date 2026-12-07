import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as promotionsController from './promotions.controller.js';

const router = Router();

// Public
router.get('/', promotionsController.getPublicPromotions);

// Admin
router.get('/admin/all', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), promotionsController.getAdminPromotions);
router.post('/admin', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), promotionsController.createPromotion);
router.put('/admin/:id', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), promotionsController.updatePromotion);
router.delete('/admin/:id', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), promotionsController.deletePromotion);

export default router;
