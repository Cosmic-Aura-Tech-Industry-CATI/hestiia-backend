import { Router } from 'express';

// Primary Tier Routers
import adminRouter from '../api/admin/admin.router.js';
import staffRouter from '../api/staff/staff.router.js';
import customerRouter from '../api/customer/customer.router.js';
import webhooksRouter from '../api/webhooks/webhooks.router.js';

// Modular Feature Routers for Canonical /api/v1/<module> Endpoints
import authRouter from '../modules/auth/auth.router.js';
import dashboardRouter from '../modules/dashboard/dashboard.router.js';
import menuRouter from '../modules/menu/menu.router.js';
import categoriesRouter from '../modules/categories/categories.router.js';
import ordersRouter from '../modules/orders/orders.router.js';
import customersRouter from '../modules/customers/customers.router.js';
import paymentsRouter from '../modules/payments/payments.router.js';
import invoicesRouter from '../modules/invoices/invoices.router.js';
import bookingsRouter from '../modules/bookings/bookings.router.js';
import partyRouter from '../modules/party/party.router.js';
import promotionsRouter from '../modules/promotions/promotions.router.js';
import reviewsRouter from '../modules/reviews/reviews.router.js';
import settingsRouter from '../modules/settings/settings.router.js';
import reportsRouter from '../modules/reports/reports.router.js';
import analyticsRouter from '../modules/analytics/routes/analytics.routes.js';
import { uploadRouter } from '../modules/upload/index.js';
import { publicEventsRouter } from '../modules/events/routes/event.routes.js';
import { publicInquiryRouter } from '../modules/events/routes/eventInquiry.routes.js';
import wishlistRouter from '../modules/wishlist/routes/wishlist.routes.js';
import { cartRouter } from '../modules/cart/index.js';
import { customerGalleryRouter } from '../modules/gallery/gallery.router.js';
import { auditRouter } from '../modules/audit/index.js';
import { conversationsRouter } from '../modules/conversations/index.js';
import { contactRouter } from '../modules/contact/index.js';
import { deliveryRouter } from '../modules/delivery/index.js';
import { loyaltyRouter } from '../modules/loyalty/index.js';
import { offersRouter } from '../modules/offers/index.js';
import { pricingRouter } from '../modules/pricing/index.js';
import { restaurantRouter } from '../modules/restaurant/index.js';
import { tablesRouter } from '../modules/tables/index.js';
import { taxRouter } from '../modules/tax/index.js';
import { usersRouter } from '../modules/users/index.js';
import { notificationsRouter } from '../modules/notifications/index.js';

const mainRouter = Router();

// ============================================================================
// 1. PRIMARY ROLE-BASED V1 NAMESPACES
// ============================================================================

// Admin Management Portal (includes dedicated Admin Login: /api/v1/admin/auth/login)
mainRouter.use('/api/v1/admin', adminRouter);

// Staff Operations Portal (includes dedicated Staff Login: /api/v1/staff/auth/login)
mainRouter.use('/api/v1/staff', staffRouter);

// Customer Storefront & Public Operations
mainRouter.use('/api/v1/customer', customerRouter);

// External Payment Gateway Webhooks
mainRouter.use('/api/v1/webhooks', webhooksRouter);

// Central Authentication Router (/login, /admin/login, /staff/login, /refresh, /logout)
mainRouter.use('/api/v1/auth', authRouter);

// ============================================================================
// 2. DIRECT CANONICAL MODULE ROUTING (/api/v1/<module>)
// Single v1-only mounting for clean, non-duplicated dispatching
// ============================================================================
mainRouter.use('/api/v1/menu', menuRouter);
mainRouter.use('/api/v1/categories', categoriesRouter);
mainRouter.use('/api/v1/cart', cartRouter);
mainRouter.use('/api/v1/orders', ordersRouter);
mainRouter.use('/api/v1/bookings', bookingsRouter);
mainRouter.use('/api/v1/tables', tablesRouter);
mainRouter.use('/api/v1/payments', paymentsRouter);
mainRouter.use('/api/v1/invoices', invoicesRouter);
mainRouter.use('/api/v1/reviews', reviewsRouter);
mainRouter.use('/api/v1/restaurant', restaurantRouter);
mainRouter.use('/api/v1/offers', offersRouter);
mainRouter.use('/api/v1/delivery', deliveryRouter);
mainRouter.use('/api/v1/settings', settingsRouter);
mainRouter.use('/api/v1/dashboard', dashboardRouter);
mainRouter.use('/api/v1/reports', reportsRouter);
mainRouter.use('/api/v1/analytics', analyticsRouter);
mainRouter.use('/api/v1/audit', auditRouter);
mainRouter.use('/api/v1/users', usersRouter);
mainRouter.use('/api/v1/tax', taxRouter);
mainRouter.use('/api/v1/customers', customersRouter);
mainRouter.use('/api/v1/party', partyRouter);
mainRouter.use('/api/v1/promotions', promotionsRouter);
mainRouter.use('/api/v1/events', publicEventsRouter);
mainRouter.use('/api/v1/event-inquiries', publicInquiryRouter);
mainRouter.use('/api/v1/wishlist', wishlistRouter);
mainRouter.use('/api/v1/gallery', customerGalleryRouter);
mainRouter.use('/api/v1/contact', contactRouter);
mainRouter.use('/api/v1/conversations', conversationsRouter);
mainRouter.use('/api/v1/loyalty', loyaltyRouter);
mainRouter.use('/api/v1/pricing', pricingRouter);
mainRouter.use('/api/v1/notifications', notificationsRouter);
mainRouter.use('/api/v1/upload', uploadRouter);

export default mainRouter;
