import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { ordersService } from './orders.service.js';
import { paymentsService } from '../payments/payments.service.js';

function extractOrderAccessCtx(req: Request) {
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

export const createOrder = catchAsync(async (req: Request, res: Response) => {
  const result = await ordersService.createOrder(req.body, extractOrderAccessCtx(req));
  res.status(201).json({
    success: true,
    message: 'Your order has been received and sent to Hestiia kitchen!',
    ...result,
  });
});

export const getAdminOrders = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const result = await ordersService.getAdminOrders(req.query);
  res.status(200).json({ success: true, ...result });
});

export const getOrderDetails = catchAsync(async (req: Request, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const result = await ordersService.getOrderDetails(orderId, extractOrderAccessCtx(req));
  res.status(200).json({ success: true, ...result });
});

export const updateOrderStatus = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const actor = req.user?.name || req.user?.username || 'Staff';
  const order = await ordersService.updateOrderStatus(orderId, req.body.status, req.body.note, actor);
  res.status(200).json({
    success: true,
    order,
    message: `Order status updated to ${req.body.status.toUpperCase()}.`,
  });
});

export const updateOrderPayment = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const actor = req.user?.name || req.user?.username || 'Staff';
  const order = await ordersService.updateOrderPayment(orderId, req.body.paymentStatus, req.body.collectedBy, actor);
  res.status(200).json({
    success: true,
    order,
    message: `Payment status updated to ${req.body.paymentStatus.toUpperCase()}.`,
  });
});

export const cancelOrder = catchAsync(async (req: Request, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const authReq = req as AuthenticatedRequest;
  const isCustomer = !authReq.user;
  const actor = authReq.user ? (authReq.user.name || authReq.user.username || 'Staff') : 'Customer';
  const reason = req.body.reason || (isCustomer ? 'Customer requested cancellation' : 'Staff cancelled order');

  const order = await ordersService.cancelOrder(orderId, reason, actor, isCustomer, extractOrderAccessCtx(req));
  res.status(200).json({
    success: true,
    order,
    message: 'Order cancelled successfully.',
  });
});

export const trackOrder = catchAsync(async (req: Request, res: Response) => {
  const order = await ordersService.trackOrder(String(req.params.orderNumber), extractOrderAccessCtx(req));
  res.status(200).json({ success: true, order });
});

export const initiateOrderUpiPayment = catchAsync(async (req: Request, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const ctx = extractOrderAccessCtx(req);
  const result = await paymentsService.generateQrPayment(
    { orderId, phone: ctx.phone, trackingToken: ctx.trackingToken },
    { user: ctx.user, guestId: ctx.guestId }
  );
  res.status(200).json({
    success: true,
    message: 'Direct UPI payment URI generated successfully.',
    ...result,
  });
});

export const getOrderPaymentStatus = catchAsync(async (req: Request, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const status = await paymentsService.getOrderPaymentStatus(orderId, extractOrderAccessCtx(req));
  res.status(200).json({
    success: true,
    ...status,
  });
});

export const verifyOrderUpiPayment = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const orderId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const actor = req.user?.name || req.user?.username || 'Admin';
  const payment = await paymentsService.verifyManualUpi(
    {
      ...req.body,
      orderId,
    },
    actor
  );
  res.status(200).json({
    success: true,
    message:
      payment.paymentStatus === 'paid'
        ? 'Direct UPI payment verified and order confirmed.'
        : 'Direct UPI payment marked as failed.',
    payment,
  });
});
