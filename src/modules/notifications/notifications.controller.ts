import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { sendSuccess, sendCreated } from '../../shared/responses/index.js';
import { notificationsService, notificationStreamEmitter } from './notifications.service.js';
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

export const streamNotifications = (req: AuthenticatedRequest, res: Response) => {
  const allowedRecipients = getAllowedRecipientTypes(req.user?.role);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  res.write(': connected\n\n');

  const onNewNotification = (payload: any) => {
    if (!payload) return;
    if (!allowedRecipients.includes(payload.recipientType)) return;
    res.write(`event: notification\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  notificationStreamEmitter.on('notification:new', onNewNotification);

  // Keep proxy/load-balancer connections open with periodic ping
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    notificationStreamEmitter.off('notification:new', onNewNotification);
    res.end();
  });
};

export const deleteNotification = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const allowedRecipients = getAllowedRecipientTypes(req.user?.role);
  const result = await notificationsService.deleteNotification(id, allowedRecipients);
  sendSuccess(res, result, 200, 'Notification deleted successfully');
});

export const clearReadNotifications = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const allowedRecipients = getAllowedRecipientTypes(req.user?.role);
  const result = await notificationsService.clearReadNotifications(allowedRecipients);
  sendSuccess(res, result, 200, `${result.deletedCount} read notification(s) cleared`);
});

export const getStatus = catchAsync(async (_req: Request, res: Response) => {
  const status = await notificationsService.getStatus();
  sendSuccess(res, status);
});
