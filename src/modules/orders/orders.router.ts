import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as ordersController from './orders.controller.js';

const router = Router();

// ==========================================
// 1. PUBLIC ORDER PLACEMENT & TRACKING
// ==========================================
router.post('/', optionalAuth, guestIdentityMiddleware, ordersController.createOrder);
router.get('/track/:orderNumber', optionalAuth, guestIdentityMiddleware, ordersController.trackOrder);

// ==========================================
// 2. ADMIN & STAFF ORDER MANAGEMENT
// ==========================================
router.get('/', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.getAdminOrders);

// ==========================================
// 3. PARAMETERIZED ORDER OPERATIONS
// ==========================================
router.post('/:id/payment/upi', optionalAuth, guestIdentityMiddleware, ordersController.initiateOrderUpiPayment);
router.get('/:id/payment-status', optionalAuth, guestIdentityMiddleware, ordersController.getOrderPaymentStatus);
router.patch('/:id/verify-payment', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), ordersController.verifyOrderUpiPayment);
router.post('/:id/cancel', optionalAuth, guestIdentityMiddleware, ordersController.cancelOrder);
router.patch('/:id/status', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.updateOrderStatus);
router.patch('/:id/payment', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), ordersController.updateOrderPayment);
router.get('/:id', optionalAuth, guestIdentityMiddleware, ordersController.getOrderDetails);

export default router;
