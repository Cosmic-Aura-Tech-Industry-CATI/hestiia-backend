import { Router } from 'express';
import { protect, restrictTo } from '../../middleware/auth.middleware.js';
import * as authController from '../../modules/auth/auth.controller.js';

const router = Router();

// ==========================================
// DEDICATED ADMIN AUTHENTICATION (/api/v1/admin/auth/*)
// ==========================================
router.post('/auth/login', authController.adminLogin);
router.post('/auth/verify-otp', authController.adminVerifyOtp);
router.post('/auth/resend-otp', authController.resendOtp);
router.post('/auth/refresh', authController.refresh);
router.post('/auth/logout', protect, authController.logout);
router.post('/auth/change-password', protect, authController.changePassword);
router.get('/auth/me', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), authController.getMe);

export default router;
