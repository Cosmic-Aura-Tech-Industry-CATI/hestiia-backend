import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import * as controller from './staff.controller.js';

const router = Router();
router.use(protect);

// -------------------------------------------------------------
// 1. Kitchen Display System (KDS) & Stations
// -------------------------------------------------------------

router.get(
  '/kitchen/orders',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF'),
  controller.getKitchenOrders
);

router.patch(
  '/kitchen/orders/:id/ready',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF'),
  controller.markOrderReady
);

router.patch(
  '/kitchen/orders/:id/preparing',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF'),
  controller.markOrderPreparing
);

router.patch(
  '/kitchen/orders/:id/status',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF'),
  controller.updateKitchenOrderStatus
);

router.get(
  '/kitchen/stats',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF'),
  controller.getKitchenStats
);

// -------------------------------------------------------------
// 2. Dining Room Tables Coordination
// -------------------------------------------------------------

router.get(
  '/tables',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getStaffTables
);

// -------------------------------------------------------------
// 3. Shift Attendance & Clock-In / Clock-Out
// -------------------------------------------------------------

router.post(
  '/shifts/clock-in',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF', 'DELIVERY'),
  controller.clockIn
);

router.post(
  '/shifts/clock-out',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF', 'DELIVERY'),
  controller.clockOut
);

router.post(
  '/shifts/:id/clock-out',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF', 'CHEF', 'DELIVERY'),
  controller.clockOut
);

router.get(
  '/shifts/active',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'),
  controller.getActiveShifts
);

router.get(
  '/shifts',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getShifts
);

// -------------------------------------------------------------
// 4. Staff Member Directory (Roster Management)
// -------------------------------------------------------------

router.get(
  '/members',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getStaffMembers
);

router.get(
  '/members/:id',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.getStaffMemberById
);

router.post(
  '/members',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.createStaffMember
);

router.patch(
  '/members/:id',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.updateStaffMember
);

router.delete(
  '/members/:id',
  restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'),
  controller.deleteStaffMember
);

// -------------------------------------------------------------
// 5. System Status
// -------------------------------------------------------------

router.get('/status', controller.getStatus);

export default router;
export const staffRouter = router;
