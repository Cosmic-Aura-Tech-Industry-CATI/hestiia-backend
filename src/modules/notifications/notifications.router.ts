import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as controller from './notifications.controller.js';

const router = Router();

router.use(protect);
router.use(restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'));

router.get('/stream', controller.streamNotifications);
router.get('/', controller.getNotifications);
router.post('/', restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'), controller.createNotification);
router.patch('/read-all', controller.markAllAsRead);
router.delete('/clear-read', controller.clearReadNotifications);
router.patch('/:id/read', controller.markAsRead);
router.delete('/:id', controller.deleteNotification);
router.get('/status', controller.getStatus);

export default router;
export const notificationsRouter = router;
