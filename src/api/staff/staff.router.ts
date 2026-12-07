import { Router } from 'express';
import { staffRouter as staffOperationsRouter } from '../../modules/staff/index.js';
import * as authController from '../../modules/auth/auth.controller.js';
import { requireAuth } from '../../shared/middlewares/auth.middleware.js';

const router = Router();

// ==========================================
// 1. STAFF AUTHENTICATION (/api/v1/staff/auth/*)
// ==========================================
router.post('/auth/login', authController.staffLogin);
router.post('/auth/verify-otp', authController.staffVerifyOtp);
router.post('/auth/resend-otp', authController.resendOtp);
router.post('/auth/refresh', authController.refresh);

// ==========================================
// 2. AUTHENTICATED STAFF SESSION
// ==========================================
router.post('/auth/logout', requireAuth, authController.logout);
router.post('/auth/change-password', requireAuth, authController.changePassword);
router.get('/auth/me', requireAuth, authController.getMe);

// ==========================================
// 3. STAFF OPERATIONS (KDS, Shifts, Dining Floor)
// ==========================================
router.use('/', staffOperationsRouter);

export default router;
export { router as staffRouter };
