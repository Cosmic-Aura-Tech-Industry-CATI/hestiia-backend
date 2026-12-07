import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { JWT_ACCESS_SECRET, JWT_SECRET } from '../shared/config/utils.js';

function isVerifiedOperatorRequest(req: any): boolean {
  let token: string | undefined;
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) token = match[1].trim();
  }
  if (!token) token = req.cookies?.accessToken || req.cookies?.admin_token;
  if (!token) return false;

  try {
    const decoded = jwt.verify(token, JWT_ACCESS_SECRET) as any;
    const role = String(decoded?.role || '').toUpperCase();
    return ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role);
  } catch {
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;
      const role = String(decoded?.role || '').toUpperCase();
      return ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role);
    } catch {
      return false;
    }
  }
}

export const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health',
  message: {
    success: false,
    message: 'Too many API requests from this IP. Please slow down and try again shortly.',
  },
});

export const publicMutationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isVerifiedOperatorRequest(req),
  message: {
    success: false,
    message: 'Too many submissions or verification requests. Please wait a few minutes before retrying.',
  },
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please wait 15 minutes before trying again.',
  },
});

export const publicUploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Upload limit exceeded. Please wait before submitting additional photos.',
  },
});
