import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export type AsyncRequestHandler = (req: Request, res: Response, next: NextFunction) => Promise<any> | any;

export const catchAsync = (fn: AsyncRequestHandler) => {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function escapeRegex(text: string): string {
  return String(text || '').replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

export function generateId(prefix = 'id'): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Masks an email address for safe UI display (e.g. "sw***h@gmail.com").
 * Shared across auth and OTP services to avoid duplicate logic.
 */
export function maskEmail(email: string): string {
  if (!email || !email.includes('@')) return email || '';
  const [name, domain] = email.split('@');
  if (name.length <= 2) {
    return `${name[0]}*@${domain}`;
  }
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(1, name.length - 3))}${name.slice(-1)}@${domain}`;
}

/**
 * Normalizes legacy and new role aliases into canonical DB roles.
 * - 'OWNER', 'ADMIN', 'SUPERADMIN' -> 'ADMIN' (displayed as Owner)
 * - 'MANAGER', 'STAFF'             -> 'STAFF' (displayed as Manager)
 */
export function normalizeRole(role?: string): 'ADMIN' | 'STAFF' {
  const upper = String(role || '').toUpperCase().trim();
  if (upper === 'STAFF' || upper === 'MANAGER') {
    return 'STAFF';
  }
  return 'ADMIN';
}

/**
 * Returns the user-facing role label ('Owner' | 'Manager').
 */
export function getRoleDisplayLabel(role?: string): 'Owner' | 'Manager' {
  return normalizeRole(role) === 'STAFF' ? 'Manager' : 'Owner';
}
