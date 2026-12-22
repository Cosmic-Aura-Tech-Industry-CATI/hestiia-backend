import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import {
  JWT_ACCESS_SECRET,
  JWT_SECRET,
  JWT_ACCESS_EXPIRES_IN,
  JWT_REFRESH_EXPIRES_IN,
  COOKIE_SECURE,
  COOKIE_SAME_SITE,
} from '../config/utils.js';
import { db } from '../config/store.js';
import { AppError } from '../utils/appError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { userRepository } from '../../modules/users/user.repository.js';
import { UserRole, UserStatus } from '../../modules/users/user.interface.js';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  username?: string;
  role: UserRole;
  status: UserStatus;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

// Short-TTL in-memory auth user cache (15s) to cut MongoDB round-trips on burst dashboard API calls.
// Automatically invalidated on logout, password reset, or role/status updates.
interface CachedAuthEntry {
  user: AuthenticatedUser;
  tokenVersion: number;
  expiresAt: number;
}
const AUTH_CACHE_TTL_MS = 15_000;
const AUTH_CACHE_MAX_SIZE = 1000;
const authUserCache = new Map<string, CachedAuthEntry>();

export function invalidateAuthUserCache(userId?: string): void {
  if (!userId) {
    authUserCache.clear();
    return;
  }
  authUserCache.delete(String(userId));
}

/**
 * Extract JWT token from Authorization header or signed/unsigned cookies
 */
export const extractToken = (req: Request): string | undefined => {
  if (req.headers.authorization) {
    const match = req.headers.authorization.match(/^Bearer\s+(.+)$/i);
    if (match) {
      return match[1].trim();
    }
  }
  if (req.cookies?.accessToken) {
    return req.cookies.accessToken;
  }
  if (req.cookies?.admin_token) {
    return req.cookies.admin_token;
  }
  return undefined;
};

/**
 * Centralized Authentication Middleware
 * Validates JWT, verifies tokenVersion, loads user, rejects inactive accounts.
 */
export const requireAuth = catchAsync(
  async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    // If request was already authenticated by parent router, skip redundant verification
    if (req.user) {
      return next();
    }

    const token = extractToken(req);

    if (!token) {
      return next(new AppError('Authentication required. Please provide a valid authorization token.', 401));
    }

    let decoded: { id: string; role: string; email?: string; username?: string; tokenVersion?: number };
    try {
      decoded = jwt.verify(token, JWT_ACCESS_SECRET) as any;
    } catch {
      // Fail-closed in production: only allow generic JWT_SECRET fallback outside production
      if (process.env.NODE_ENV === 'production') {
        return next(new AppError('Your session has expired. Please sign in again.', 401));
      }
      try {
        decoded = jwt.verify(token, JWT_SECRET) as any;
      } catch {
        return next(new AppError('Your session has expired. Please sign in again.', 401));
      }
    }

    // 1. Check short-TTL in-memory cache first for fast authenticated API responses
    let dbUser: any = null;
    let matchedUser: AuthenticatedUser | undefined;
    let currentTokenVersion = 0;

    const cacheKey = decoded.id ? String(decoded.id) : '';
    const cached = cacheKey ? authUserCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      matchedUser = cached.user;
      currentTokenVersion = cached.tokenVersion;
    } else if (mongoose.connection.readyState === 1 && decoded.id) {
      try {
        dbUser = await userRepository.findAuthLeanById(decoded.id);
        if (!dbUser && decoded.email) {
          dbUser = await userRepository.findAuthLeanByEmail(decoded.email);
        }
      } catch {
        dbUser = null;
      }
    }

    // Populate matchedUser from DB or local store if not served from cache
    if (!matchedUser && dbUser) {
      matchedUser = {
        id: String(dbUser._id),
        name: dbUser.name,
        email: dbUser.email,
        username: dbUser.username,
        role: dbUser.role,
        status: dbUser.status,
      };
      currentTokenVersion = dbUser.tokenVersion || 0;
      if (authUserCache.size >= AUTH_CACHE_MAX_SIZE) {
        const oldestKey = authUserCache.keys().next().value;
        if (oldestKey) authUserCache.delete(oldestKey);
      }
      authUserCache.set(String(dbUser._id), {
        user: matchedUser,
        tokenVersion: currentTokenVersion,
        expiresAt: Date.now() + AUTH_CACHE_TTL_MS,
      });
    } else if (!matchedUser) {
      const storeUser = db.getState().users.find(
        (u) =>
          u.id === decoded.id ||
          (decoded.email && u.email.toLowerCase() === decoded.email.toLowerCase()) ||
          (decoded.username && u.username.toLowerCase() === decoded.username.toLowerCase())
      );
      if (storeUser) {
        const rawRole = (storeUser.role || '').toUpperCase();
        const mappedRole: UserRole = rawRole === 'STAFF' ? 'STAFF' : 'ADMIN';
        matchedUser = {
          id: storeUser.id,
          name: storeUser.name,
          email: storeUser.email,
          username: storeUser.username,
          role: mappedRole,
          status: storeUser.active ? 'ACTIVE' : 'INACTIVE',
        };
        currentTokenVersion = storeUser.tokenVersion || 0;
      }
    }

    if (!matchedUser) {
      return next(new AppError('Account not found or has been removed.', 401));
    }

    // 2. Reject inactive accounts
    if (matchedUser.status === 'INACTIVE') {
      return next(new AppError('Your account has been deactivated. Please contact the Superadmin.', 401));
    }

    // 3. Reject revoked or unversioned legacy tokens (password change or logout increments tokenVersion)
    if ((decoded.tokenVersion ?? 0) !== currentTokenVersion) {
      return next(new AppError('Session has been revoked or invalidated. Please sign in again.', 401));
    }

    req.user = matchedUser;
    next();
  }
);

/**
 * Optional Authentication Middleware
 * Attaches req.user when a valid Bearer/cookie JWT is present; leaves req.user undefined for guests.
 */
export const optionalAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  const token = extractToken(req);
  if (!token) {
    return next();
  }
  requireAuth(req, res, (err?: any) => {
    // On invalid/expired optional token, proceed as unauthenticated guest rather than failing public routes
    if (err) {
      req.user = undefined;
    }
    next();
  });
};

/**
 * Role Authorization Middleware
 * Usage: requireRole('ADMIN'), requireRole('ADMIN', 'STAFF')
 *
 * Rules:
 * - Two effective internal roles: ADMIN and STAFF.
 * - ADMIN tier: 'ADMIN', 'SUPERADMIN', and 'MANAGER' are treated identically as the Admin tier
 *   with full administrative, financial, configuration, and governance permissions across all routes.
 * - STAFF tier: 'STAFF' can ONLY handle Kitchen, Staff & Dining Floor Operations.
 *   Staff is strictly forbidden (HTTP 403) from administrative governance routes (tax, reports, analytics,
 *   settings, users, audit, payment reconciliation/refunds, offer/menu management).
 * - Never trusts roles from request body or query parameters.
 */
export const requireRole = (...allowedRoles: Array<UserRole | string>) => {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401));
    }

    const userRole = (req.user.role || '').toUpperCase();
    const isAdmin = userRole === 'ADMIN' || userRole === 'SUPERADMIN' || userRole === 'MANAGER';

    // 1. ADMIN tier (admin, manager, superadmin are identical) has full access to all protected operations
    if (isAdmin) {
      return next();
    }

    // Normalize allowed roles
    const normalizedAllowed = allowedRoles.map((r) => r.toUpperCase());

    // 2. STAFF role is strictly restricted to Kitchen, Staff & Dining Floor Operations
    if (userRole === 'STAFF') {
      const isStaffOperation =
        normalizedAllowed.includes('STAFF') ||
        normalizedAllowed.includes('CHEF') ||
        normalizedAllowed.includes('DELIVERY');

      if (isStaffOperation) {
        return next();
      }
    }

    // 3. Reject unauthorized access with 403 Forbidden
    return next(
      new AppError(
        `Forbidden: Role '${req.user.role}' does not have sufficient permissions to execute this operation. Staff members may only access Kitchen, Staff & Dining Floor Operations.`,
        403
      )
    );
  };
};

function parseDurationMs(spec: string, fallbackMs: number): number {
  const match = String(spec || '').trim().match(/^(\d+)\s*([smhd])$/i);
  if (!match) return fallbackMs;
  const val = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  if (unit === 's') return val * 1000;
  if (unit === 'm') return val * 60 * 1000;
  if (unit === 'h') return val * 60 * 60 * 1000;
  if (unit === 'd') return val * 24 * 60 * 60 * 1000;
  return fallbackMs;
}

/**
 * Sets secure HttpOnly cookies for web dashboard clients
 */
export const setAuthCookies = (res: Response, accessToken: string, refreshToken?: string): void => {
  const isProduction = COOKIE_SECURE;
  const sameSite = COOKIE_SAME_SITE;
  const accessMaxAge = parseDurationMs(JWT_ACCESS_EXPIRES_IN, 15 * 60 * 1000);
  const refreshMaxAge = parseDurationMs(JWT_REFRESH_EXPIRES_IN, 7 * 24 * 60 * 60 * 1000);

  res.cookie('accessToken', accessToken, {
    httpOnly: true,
    secure: isProduction,
    sameSite,
    path: '/',
    maxAge: accessMaxAge,
  });

  res.cookie('admin_token', accessToken, {
    httpOnly: true,
    secure: isProduction,
    sameSite,
    path: '/',
    maxAge: accessMaxAge,
  });

  if (refreshToken) {
    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite,
      path: '/',
      maxAge: refreshMaxAge,
    });
  }
};

/**
 * Clears authentication cookies upon logout
 */
export const clearAuthCookies = (res: Response): void => {
  const isProduction = COOKIE_SECURE;
  const sameSite = COOKIE_SAME_SITE;

  res.clearCookie('accessToken', { httpOnly: true, secure: isProduction, sameSite, path: '/' });
  res.clearCookie('admin_token', { httpOnly: true, secure: isProduction, sameSite, path: '/' });
  res.clearCookie('refreshToken', { httpOnly: true, secure: isProduction, sameSite, path: '/' });
};

// Aliases for backward compatibility across modules
export const protect = requireAuth;
export const authenticateAdmin = requireAuth;
export const restrictTo = requireRole;
