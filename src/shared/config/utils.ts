import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

export const PORT = parseInt(process.env.PORT || '5000', 10);
export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/hestiia_restaurant';

const isProd = process.env.NODE_ENV === 'production';

if (isProd && (!process.env.JWT_SECRET || !process.env.ADMIN_SETUP_SECRET)) {
  throw new Error('FATAL: JWT_SECRET and ADMIN_SETUP_SECRET environment variables must be explicitly configured in production.');
}

// JWT Configuration
export const JWT_SECRET = process.env.JWT_SECRET || (isProd ? '' : 'dev_only_hestiia_jwt_secret_change_in_env');
export const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || process.env.JWT_EXPIRE || '7d';
export const JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || JWT_SECRET;
// 2h default access token avoids frequent 15m refresh clashes across tabs/devices
export const JWT_ACCESS_EXPIRES_IN = process.env.JWT_ACCESS_EXPIRES_IN || '2h';
export const JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || `${JWT_SECRET}_refresh_key`;
export const JWT_REFRESH_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || '7d';

// Security & Password Hashing (10 rounds is industry standard & ~4x faster than 12 on shared cloud CPUs)
export const BCRYPT_SALT_ROUNDS = parseInt(process.env.BCRYPT_SALT_ROUNDS || '10', 10);

// Cookie Settings
export const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true' || isProd;
export const COOKIE_SAME_SITE = (process.env.COOKIE_SAME_SITE as 'lax' | 'strict' | 'none') || 'lax';

// Superadmin Bootstrap & Setup Secret (No insecure fallback in production)
export const INITIAL_SUPERADMIN_NAME = process.env.INITIAL_SUPERADMIN_NAME || 'Hestiia Superadmin';
export const INITIAL_SUPERADMIN_EMAIL = process.env.INITIAL_SUPERADMIN_EMAIL || '';
export const INITIAL_SUPERADMIN_PASSWORD = process.env.INITIAL_SUPERADMIN_PASSWORD || '';
export const ADMIN_SETUP_SECRET = process.env.ADMIN_SETUP_SECRET || '';

// Application Settings
export const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Kolkata';
export const NODE_ENV = process.env.NODE_ENV || 'development';
export const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';
export const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:3000';

// Upload Paths
export const UPLOADS_DIR = path.resolve(process.cwd(), 'public', 'uploads');
export const QUARANTINE_UPLOADS_DIR = path.resolve(process.cwd(), 'private', 'quarantine_uploads');
export const MENU_DIR = path.resolve(process.cwd(), 'public', 'uploads', 'menu');

// Cloudinary
export const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || '';
export const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || '';
export const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || '';
export const CLOUDINARY_URL = process.env.CLOUDINARY_URL || '';

// Resend Email Dispatch
export const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
export const EMAIL_FROM = process.env.EMAIL_FROM || process.env.RESEND_FROM || 'Hestiia Restaurant <onboarding@resend.dev>';

// Financial Currency
export const CURRENCY = 'INR';
export const CURRENCY_SYMBOL = '₹';
