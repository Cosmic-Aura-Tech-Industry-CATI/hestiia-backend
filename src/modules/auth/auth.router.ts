import { Router } from 'express';
import * as authController from './auth.controller.js';

const router = Router();

// ==========================================
// PASSWORD RECOVERY & SUPERADMIN BOOTSTRAP (/api/v1/auth/*)
// (Admin auth -> /api/v1/admin/auth/*, Staff auth -> /api/v1/staff/auth/*, User CRUD -> /api/v1/users/*)
// ==========================================
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password', authController.resetPassword);
router.post('/create-superadmin', authController.createSuperAdmin);

export default router;
