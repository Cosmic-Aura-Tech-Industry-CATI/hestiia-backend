import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { JWT_SECRET } from '../../../shared/config/utils.js';

// Extend Express Request interface with guestId
declare global {
  namespace Express {
    interface Request {
      guestId?: string;
    }
  }
}

export const GUEST_COOKIE_NAME = 'hestiia_guest_id';
const SIGNED_GUEST_ID_REGEX = /^(gst_[a-f0-9]{32})\.([a-f0-9]{16})$/i;
const COOKIE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function signRawGuestId(rawId: string): string {
  return crypto
    .createHmac('sha256', JWT_SECRET || 'dev_guest_hmac_secret')
    .update(`guest:${rawId.toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
}

export function generateGuestId(): string {
  const raw = 'gst_' + crypto.randomBytes(16).toString('hex');
  return `${raw}.${signRawGuestId(raw)}`;
}

export function isValidGuestId(id?: string): boolean {
  if (!id || typeof id !== 'string') return false;
  const match = SIGNED_GUEST_ID_REGEX.exec(id.trim());
  if (!match) return false;
  const [, raw, providedSig] = match;
  const expectedSig = signRawGuestId(raw);
  const a = Buffer.from(expectedSig.toLowerCase(), 'utf8');
  const b = Buffer.from(providedSig.toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function setGuestCookie(res: Response, guestId: string): void {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie(GUEST_COOKIE_NAME, guestId, {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    maxAge: COOKIE_MAX_AGE_MS,
    path: '/',
  });
}

/**
 * Guest Identity Middleware
 * Resolves or securely initializes anonymous guest session with HMAC-signed HttpOnly 30-day cookie
 */
export function guestIdentityMiddleware(req: Request, res: Response, next: NextFunction): void {
  let guestId: string | undefined = req.cookies?.[GUEST_COOKIE_NAME];

  // Fallback to explicit X-Guest-ID header only if HMAC signature verifies cleanly
  if (!guestId && req.headers['x-guest-id']) {
    const headerVal = req.headers['x-guest-id'];
    guestId = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  }

  if (!guestId || !isValidGuestId(guestId)) {
    guestId = generateGuestId();
    setGuestCookie(res, guestId);
  } else {
    guestId = guestId.trim().toLowerCase();
    setGuestCookie(res, guestId);
  }

  req.guestId = guestId;
  next();
}

export default guestIdentityMiddleware;
