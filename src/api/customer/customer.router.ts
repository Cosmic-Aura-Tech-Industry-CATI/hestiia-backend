import { Router, Request, Response } from 'express';
import { menuService } from '../../modules/menu/menu.service.js';
import { categoriesService } from '../../modules/categories/categories.service.js';
import { ordersService } from '../../modules/orders/orders.service.js';
import { paymentsService } from '../../modules/payments/payments.service.js';
import { bookingsService } from '../../modules/bookings/bookings.service.js';
import { partyService } from '../../modules/party/party.service.js';
import { reviewsService } from '../../modules/reviews/reviews.service.js';
import { conversationsRouter } from '../../modules/conversations/index.js';
import { invoicesService } from '../../modules/invoices/invoices.service.js';
import { restaurantRouter } from '../../modules/restaurant/index.js';
import wishlistRouter from '../../modules/wishlist/routes/wishlist.routes.js';
import { cartRouter } from '../../modules/cart/index.js';
import { customerGalleryRouter } from '../../modules/gallery/gallery.router.js';
import { contactRouter } from '../../modules/contact/index.js';
import { deliveryRouter } from '../../modules/delivery/index.js';
import { loyaltyRouter } from '../../modules/loyalty/index.js';
import { offersRouter } from '../../modules/offers/index.js';
import { pricingRouter } from '../../modules/pricing/index.js';
import { tablesRouter } from '../../modules/tables/index.js';
import { optionalAuth, AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../../modules/wishlist/middleware/guestIdentity.middleware.js';
import { catchAsync } from '../../shared/utils/index.js';
import { sendSuccess } from '../../shared/responses/index.js';

const router = Router();

function getCustomerAccessContext(req: Request) {
  const authReq = req as AuthenticatedRequest;
  const headerToken = req.headers['x-tracking-token'];
  const trackingToken =
    (typeof req.query.token === 'string' && req.query.token) ||
    (typeof req.body?.trackingToken === 'string' && req.body.trackingToken) ||
    (Array.isArray(headerToken) ? headerToken[0] : headerToken) ||
    undefined;
  const phone =
    (typeof req.query.phone === 'string' && req.query.phone) ||
    (typeof req.body?.phone === 'string' && req.body.phone) ||
    (typeof req.body?.customerPhone === 'string' && req.body.customerPhone) ||
    undefined;
  return {
    user: authReq.user,
    guestId: req.guestId,
    phone,
    trackingToken,
  };
}

// 1. Restaurant Details, Status & Public Settings
router.use('/restaurant', restaurantRouter);

// 2. Menu & Categories
router.get('/menu', catchAsync(async (req: Request, res: Response) => {
  const result = await menuService.getPublicMenu(req.query as any);
  sendSuccess(res, result);
}));

router.get('/categories', catchAsync(async (_req: Request, res: Response) => {
  const result = await categoriesService.getPublicCategories();
  sendSuccess(res, result);
}));

// 3. Orders & Tracking
router.post('/orders', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const result = await ordersService.createOrder(req.body, getCustomerAccessContext(req));
  sendSuccess(res, result, 201, 'Order placed successfully');
}));

router.post('/orders/qr-payment', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const ctx = getCustomerAccessContext(req);
  const result = await paymentsService.generateQrPayment(
    { ...req.body, phone: ctx.phone, trackingToken: ctx.trackingToken },
    { user: ctx.user, guestId: ctx.guestId }
  );
  sendSuccess(res, result, 200, 'UPI QR payment generated');
}));

router.post('/orders/submit-upi', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const ctx = getCustomerAccessContext(req);
  const payment = await paymentsService.submitManualUpiReference(
    { ...req.body, phone: ctx.phone, trackingToken: ctx.trackingToken },
    { user: ctx.user, guestId: ctx.guestId }
  );
  sendSuccess(res, { payment }, 200, 'UPI reference submitted for verification');
}));

router.post('/orders/:id/cancel', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const ctx = getCustomerAccessContext(req);
  const order = await ordersService.cancelOrder(id, req.body.reason, 'Customer', true, ctx);
  sendSuccess(res, { order }, 200, 'Order cancelled successfully');
}));

router.get('/orders/:id', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const result = await ordersService.getOrderDetails(id, getCustomerAccessContext(req));
  sendSuccess(res, result);
}));

// 4. Invoices
router.get('/invoices/:id', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const result = await invoicesService.getInvoiceDetails(id, getCustomerAccessContext(req));
  sendSuccess(res, result);
}));

// 5. Dining Table Reservations & Floor Plan
router.use('/tables', tablesRouter);

router.post('/bookings', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const result = await bookingsService.createBooking(req.body);
  sendSuccess(res, result, 201, 'Table reservation requested');
}));

router.get('/bookings/:ref', optionalAuth, guestIdentityMiddleware, catchAsync(async (req: Request, res: Response) => {
  const ref = Array.isArray(req.params.ref) ? req.params.ref[0] : req.params.ref;
  const ctx = getCustomerAccessContext(req);
  const result = await bookingsService.getBookingByRef(ref, {
    user: ctx.user,
    phone: ctx.phone,
    trackingToken: ctx.trackingToken,
  });
  sendSuccess(res, { confirmation: result });
}));

// 6. Party / Banquet Inquiries
router.post('/party', catchAsync(async (req: Request, res: Response) => {
  const result = await partyService.createInquiry(req.body);
  sendSuccess(res, result, 201, 'Banquet inquiry submitted');
}));

// 7. Live Order Chat
router.use('/conversations', conversationsRouter);

// 8. Reviews
router.get('/reviews', catchAsync(async (_req: Request, res: Response) => {
  const result = await reviewsService.getPublicReviews();
  sendSuccess(res, result);
}));

router.post('/reviews', catchAsync(async (req: Request, res: Response) => {
  const review = await reviewsService.submitReview(req.body);
  sendSuccess(res, { review }, 201, 'Review submitted for moderation');
}));

// 9. Guest Wishlist & Dining Tray Cart
router.use('/wishlist', wishlistRouter);
router.use('/cart', cartRouter);

// 11. Public Gallery & Guest Customer Uploads
router.use('/gallery', customerGalleryRouter);

// 12. Contact Inquiries
router.use('/contact', contactRouter);

// 13. Delivery Tracking & Serviceability
router.use('/delivery', deliveryRouter);

// 14. Loyalty Dining Club & Rewards
router.use('/loyalty', loyaltyRouter);

// 15. Promotional Offers & Coupons
router.use('/offers', offersRouter);

// 16. Dynamic Pricing, Surcharges & Bill Quotations
router.use('/pricing', pricingRouter);

export default router;
