import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as bookingsController from './bookings.controller.js';

const router = Router();

// Public routes (optionalAuth allows authenticated staff/admin walk-in booking when public module is paused)
router.post('/', optionalAuth, bookingsController.createBooking);
router.get('/my-bookings', bookingsController.getMyBookingsByPhone);
router.get('/verify/:ref', optionalAuth, bookingsController.getBookingByRef);

// Admin & Dining Floor routes
router.get('/admin', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), bookingsController.getAdminBookings);
router.get('/admin/:id', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), bookingsController.getBookingById);

router.patch('/admin/:id/status', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'), bookingsController.updateBookingStatus);

router.delete('/admin/:id', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), bookingsController.deleteBooking);

export default router;
