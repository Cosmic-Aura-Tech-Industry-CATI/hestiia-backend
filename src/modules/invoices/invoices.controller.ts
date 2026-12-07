import { Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { invoicesService } from './invoices.service.js';

export const getInvoices = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const result = await invoicesService.getInvoices(req.query);
  res.status(200).json({ success: true, ...result });
});

export const getInvoiceDetails = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const headerToken = req.headers['x-tracking-token'];
  const trackingToken =
    (typeof req.query.token === 'string' && req.query.token) ||
    (Array.isArray(headerToken) ? headerToken[0] : headerToken) ||
    undefined;
  const phone = typeof req.query.phone === 'string' ? req.query.phone : undefined;

  const result = await invoicesService.getInvoiceDetails(String(req.params.identifier), {
    user: req.user,
    guestId: req.guestId,
    phone,
    trackingToken,
  });
  res.status(200).json({ success: true, ...result });
});
