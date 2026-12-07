import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { sendSuccess, sendCreated } from '../../shared/responses/index.js';
import { notificationsService } from './notifications.service.js';
import type { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import type { NotificationRecipientType } from './notifications.interface.js';

function getAllowedRecipientTypes(role?: string, requestedType?: string): NotificationRecipientType[] {
  const userRole = String(role || '').toUpperCase();
  const isAdmin = userRole === 'ADMIN' || userRole === 'SUPERADMIN' || userRole === 'MANAGER';
  if (!isAdmin) {
    return ['staff', 'operations'];
  }
  if (requestedType === 'admin' || requestedType === 'staff' || requestedType === 'operations') {
    return [requestedType];
  }
  return ['admin', 'staff', 'operations'];
}

export const getNotifications = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const requestedType = typeof req.query?.recipientType === 'string' ? req.query.recipientType : undefined;
  const query: any = {
    ...req.query,
    recipientTypes: getAllowedRecipientTypes(req.user?.role, requestedType),
  };
  delete query.recipientType;
  const result = await notificationsService.getNotifications(query);
  sendSuccess(res, result);
});

export const createNotification = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const notification = await notificationsService.createNotification(req.body);
  sendCreated(res, { notification }, 'Notification dispatched successfully');
});

export const markAsRead = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const allowedRecipients = getAllowedRecipientTypes(req.user?.role);
  const notification = await notificationsService.markAsRead(id, allowedRecipients);
  sendSuccess(res, { notification }, 200, 'Notification marked as read');
});

export const markAllAsRead = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const recipientId = (req.body?.recipientId as string) || (req.query?.recipientId as string);
  const requestedType = (req.body?.recipientType as string) || (req.query?.recipientType as string);
  const allowedRecipients = getAllowedRecipientTypes(req.user?.role, requestedType);
  const result = await notificationsService.markAllAsRead(recipientId, allowedRecipients);
  sendSuccess(res, result, 200, `${result.modifiedCount} notifications marked as read`);
});

export const getStatus = catchAsync(async (_req: Request, res: Response) => {
  const status = await notificationsService.getStatus();
  sendSuccess(res, status);
});
