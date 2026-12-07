import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { sendSuccess } from '../../shared/responses/index.js';
import { conversationsService } from './conversations.service.js';

function getChatAccessContext(req: Request) {
  const user = (req as any).user;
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
  const role = String(user?.role || '').toUpperCase();
  const isStaff = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role);
  return {
    isStaff,
    user,
    accessCtx: {
      user,
      guestId: req.guestId,
      phone,
      trackingToken,
    },
  };
}

/**
 * Get all active conversations with unread counter & last message preview (Admin / Staff)
 */
export const getAllConversations = catchAsync(async (_req: Request, res: Response) => {
  const conversations = await conversationsService.getAllConversations();
  sendSuccess(res, {
    count: conversations.length,
    conversations,
  });
});

/**
 * Get full chronological chat history for a specific order
 */
export const getMessagesByOrder = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const { isStaff, accessCtx } = getChatAccessContext(req);

  const messages = await conversationsService.getMessagesByOrder(orderNumber, accessCtx);

  // Auto-mark as read if requested via query parameter (never trust client-supplied role)
  if (req.query.markRead === 'true') {
    const readerRole = isStaff ? 'admin' : 'customer';
    await conversationsService.markMessagesAsRead(orderNumber, readerRole, accessCtx);
  }

  sendSuccess(res, {
    orderNumber,
    count: messages.length,
    messages,
  });
});

/**
 * Post a customer (or authenticated staff) message to the live order chat
 */
export const sendMessage = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const { isStaff, user, accessCtx } = getChatAccessContext(req);
  const senderRole = isStaff ? 'admin' : 'customer';
  const rawGuestName = String(req.body.senderName || 'Customer').trim();
  const safeGuestName = /^(admin|staff|manager|support|system)$/i.test(rawGuestName)
    ? 'Customer'
    : rawGuestName || 'Customer';
  const senderName = isStaff ? 'Hestiia Support' : safeGuestName;
  const text = req.body.text;

  const message = await conversationsService.sendMessage(
    orderNumber,
    senderRole,
    senderName,
    text,
    accessCtx
  );
  sendSuccess(res, { message }, 201, 'Message sent successfully');
});

/**
 * Send an official admin/staff reply to an order thread
 */
export const sendAdminReply = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const senderName = 'Hestiia Support';
  const text = req.body.text;

  const message = await conversationsService.sendMessage(
    orderNumber,
    'admin',
    senderName,
    text
  );
  sendSuccess(res, { message }, 201, 'Admin reply sent successfully');
});

/**
 * Mark messages in an order chat as read
 */
export const markAsRead = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const { isStaff, accessCtx } = getChatAccessContext(req);
  const readerRole = isStaff ? 'admin' : 'customer';

  const result = await conversationsService.markMessagesAsRead(orderNumber, readerRole, accessCtx);
  sendSuccess(res, result, 200, 'Messages marked as read');
});

/**
 * Get global unread messages count for staff notification badges
 */
export const getUnreadCount = catchAsync(async (_req: Request, res: Response) => {
  const result = await conversationsService.getUnreadAdminCount();
  sendSuccess(res, result);
});
