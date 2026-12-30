import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { partyService } from './party.service.js';

export const createInquiry = catchAsync(async (req: Request, res: Response) => {
  const result = await partyService.createInquiry(req.body);
  res.status(201).json({
    success: true,
    inquiryId: result.inquiryId,
    message: 'Your party and banquet inquiry has been logged! Our banquet coordinator will contact you promptly.',
    inquiry: result.inquiry,
  });
});

export const getMyInquiriesByPhone = catchAsync(async (req: Request, res: Response) => {
  const phone = typeof req.query.phone === 'string' ? req.query.phone : '';
  const inquiries = await partyService.getInquiriesByPhone(phone);
  res.status(200).json({
    success: true,
    count: inquiries.length,
    inquiries,
  });
});

export const trackInquiryById = catchAsync(async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const inquiry = await partyService.getPublicInquiryById(String(id));
  res.status(200).json({
    success: true,
    inquiry,
  });
});

export const getAdminInquiries = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const result = await partyService.getAdminInquiries(req.query);
  res.status(200).json({ success: true, ...result });
});

export const getInquiryById = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const inquiry = await partyService.getInquiryById(String(req.params.id));
  res.status(200).json({ success: true, inquiry });
});

export const updateInquiryStatus = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user?.name || req.user?.username || 'Staff';
  const inquiry = await partyService.updateInquiryStatus(String(req.params.id), req.body, actor);
  res.status(200).json({
    success: true,
    inquiry,
    message: 'Party inquiry updated successfully.',
  });
});

export const deleteInquiry = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const actor = req.user?.name || req.user?.username || 'Staff';
  const result = await partyService.deleteInquiry(String(req.params.id), actor);
  res.status(200).json({
    success: true,
    ...result,
  });
});
