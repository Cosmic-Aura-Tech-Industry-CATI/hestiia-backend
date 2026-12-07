import { Router } from 'express';
import { protect, optionalAuth, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { guestIdentityMiddleware } from '../wishlist/middleware/guestIdentity.middleware.js';
import * as controller from './conversations.controller.js';

const router = Router();

// 1. Staff / Admin Navbar Badges - Unread Messages Count
router.get(
  '/unread-count',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getUnreadCount
);

// 2. Staff / Admin - List All Active Conversations with Summaries
router.get(
  '/',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getAllConversations
);

// 3. Admin / Staff Reply to Specific Order Thread
router.post(
  '/:orderNumber/reply',
  protect,
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.sendAdminReply
);

// 4. Mark Messages as Read (Verified Customer or Staff)
router.patch('/:orderNumber/read', optionalAuth, guestIdentityMiddleware, controller.markAsRead);

// 5. Get Messages by Order Number (Verified Customer or Staff)
router.get('/:orderNumber', optionalAuth, guestIdentityMiddleware, controller.getMessagesByOrder);

// 6. Post Customer Message to Order Chat (Verified Customer or Staff)
router.post('/:orderNumber', optionalAuth, guestIdentityMiddleware, controller.sendMessage);

export default router;
export const conversationsRouter = router;
