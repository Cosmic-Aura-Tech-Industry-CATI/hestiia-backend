import { Router } from 'express';
import { protect, restrictTo, optionalAuth } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as paymentsController from './payments.controller.js';

const router = Router();

// Customer / Public QR Payment Endpoints (UPI QR Only — Razorpay removed)
router.post('/qr', optionalAuth, guestIdentityMiddleware, paymentsController.generateQrPayment);
router.get('/qr/:orderId', optionalAuth, guestIdentityMiddleware, paymentsController.generateQrPayment);
router.post('/manual-upi', optionalAuth, guestIdentityMiddleware, paymentsController.submitManualUpi);

// Protected Admin Payment Operations
router.get('/', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), paymentsController.getPayments);
router.get('/reconciliation', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), paymentsController.getReconciliationReport);
router.post('/record-collection', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), paymentsController.recordCollection);
router.post('/verify-upi', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), paymentsController.verifyManualUpi);
router.post('/:id/refund', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), paymentsController.refundPayment);

export default router;
