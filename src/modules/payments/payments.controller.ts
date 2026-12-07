import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { paymentsService } from './payments.service.js';

export const getPayments = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const result = await paymentsService.getPayments(req.query);
  res.status(200).json({ success: true, ...result });
});

export const recordCollection = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user?.name || req.user?.username || 'Admin';
  const payment = await paymentsService.recordCollection(req.body, actor);
  res.status(200).json({
    success: true,
    payment,
    message: `Payment for order ${payment.orderNumber || ''} recorded as paid.`,
  });
});

export const generateQrPayment = catchAsync(async (req: Request, res: Response) => {
  const orderId =
    (Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId) ||
    req.body?.orderId ||
    req.body?.orderNumber ||
    (req.query?.orderId as string);
  const phone = req.body?.phone || (req.query?.phone as string) || (req.headers['x-customer-phone'] as string);
  const trackingToken =
    req.body?.trackingToken || (req.query?.token as string) || (req.headers['x-order-token'] as string);

  const result = await paymentsService.generateQrPayment(
    { orderId, phone, trackingToken },
    { user: (req as AuthenticatedRequest).user, guestId: req.guestId }
  );

  res.status(200).json({
    success: true,
    message: 'UPI QR payment details generated successfully.',
    ...result,
  });
});

export const submitManualUpi = catchAsync(async (req: Request, res: Response) => {
  const phone = req.body?.phone || (req.query?.phone as string) || (req.headers['x-customer-phone'] as string);
  const trackingToken =
    req.body?.trackingToken || (req.query?.token as string) || (req.headers['x-order-token'] as string);

  const payment = await paymentsService.submitManualUpiReference(
    { ...req.body, phone, trackingToken },
    { user: (req as AuthenticatedRequest).user, guestId: req.guestId }
  );
  res.status(200).json({
    success: true,
    message: 'UPI transaction reference submitted. Admin will verify and confirm.',
    payment,
  });
});

export const verifyManualUpi = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user?.name || req.user?.username || 'Admin';
  const payment = await paymentsService.verifyManualUpi(req.body, actor);
  res.status(200).json({
    success: true,
    message: req.body.approved
      ? 'UPI QR payment approved and order confirmed.'
      : 'UPI payment rejected.',
    payment,
  });
});

export const refundPayment = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user?.name || req.user?.username || 'Admin';
  const paymentId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const payment = await paymentsService.processRefund(
    { paymentId, reason: req.body.reason, refundAmount: req.body.amount },
    actor
  );
  if (!payment) {
    return res.status(404).json({ success: false, message: 'Payment record not found.' });
  }
  res.status(200).json({
    success: true,
    message: 'Payment refund processed successfully.',
    payment,
  });
});

export const getReconciliationReport = catchAsync(async (_req: AuthenticatedRequest, res: Response) => {
  const report = await paymentsService.getReconciliationReport();
  res.status(200).json({
    success: true,
    report,
  });
});
