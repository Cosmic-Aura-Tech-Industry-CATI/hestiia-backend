import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as invoicesController from './invoices.controller.js';

const router = Router();

router.get('/', protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), invoicesController.getInvoices);
router.get('/:identifier', optionalAuth, guestIdentityMiddleware, invoicesController.getInvoiceDetails);

export default router;
