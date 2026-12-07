import { Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { AuthenticatedRequest } from '../../shared/middlewares/auth.middleware.js';
import { auditService } from './audit.service.js';

export const getAuditLogs = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const result = await auditService.getAuditLogs(req.query);
  res.status(200).json({ success: true, ...result });
});

export const getAuditStats = catchAsync(async (_req: AuthenticatedRequest, res: Response) => {
  const stats = await auditService.getAuditStats();
  res.status(200).json({ success: true, stats });
});

export const clearOldLogs = catchAsync(async (req: AuthenticatedRequest, res: Response) => {
  const rawDays = req.body?.daysToKeep ?? req.query?.daysToKeep ?? 90;
  const days = Math.floor(Number(rawDays));
  const result = await auditService.clearOldLogs(days);
  res.status(200).json({
    ...result,
    message: `Audit logs older than ${days} days purged successfully.`,
  });
});
