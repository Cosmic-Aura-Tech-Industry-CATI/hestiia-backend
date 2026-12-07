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
// 2. ADMIN ORDER MANAGEMENT (STATIC ROUTES FIRST)
// ==========================================
// List all orders (supports /api/orders/admin/all, /api/orders/admin, and /api/admin/orders)
router.get('/admin/all', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.getAdminOrders);
router.get('/admin', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.getAdminOrders);

// Single order details & updates with /admin prefix
router.get('/admin/:id', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.getOrderDetails);
router.patch('/admin/:id/status', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.updateOrderStatus);
router.patch('/admin/:id/payment', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), ordersController.updateOrderPayment);

// List orders when mounted under /api/v1/admin/orders
router.get('/', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.getAdminOrders);

// ==========================================
// 3. PARAMETERIZED ROUTES (PLACED AFTER ALL STATIC ROUTES)
// ==========================================
router.post('/:id/cancel', optionalAuth, guestIdentityMiddleware, ordersController.cancelOrder);
router.patch('/:id/status', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), ordersController.updateOrderStatus);
router.patch('/:id/payment', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), ordersController.updateOrderPayment);
router.get('/:id', optionalAuth, guestIdentityMiddleware, ordersController.getOrderDetails);

export default router;
