import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const isProd = (process.env.NODE_ENV || 'development') === 'production';

if (isProd && !process.env.JWT_SECRET) {
  throw new Error('FATAL: JWT_SECRET environment variable must be explicitly configured in production.');
}

export const ENV = {
  PORT: parseInt(process.env.PORT || '5000', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  MONGODB_URI: process.env.MONGODB_URI || (isProd ? '' : 'mongodb://localhost:27017/hestiia_restaurant'),
  DB_POOL_MAX: Math.max(5, parseInt(process.env.DB_POOL_MAX || '50', 10) || 50),
  DB_POOL_MIN: Math.max(0, parseInt(process.env.DB_POOL_MIN || (isProd ? '10' : '2'), 10) || 0),
  JWT_SECRET: process.env.JWT_SECRET || (isProd ? '' : 'dev_only_hestiia_jwt_secret_change_in_env'),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || process.env.JWT_EXPIRE || '7d',
  APP_TIMEZONE: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  CLIENT_URL: process.env.CLIENT_URL || 'http://localhost:3000',
  ADMIN_URL: process.env.ADMIN_URL || 'http://localhost:3000',
  UPI_ID: (process.env.UPI_ID || 'Q144502002@ybl').trim(),
  PAYEE_NAME: (process.env.PAYEE_NAME || process.env.UPI_MERCHANT_NAME || 'Hestiia Restaurant').trim(),
  UPI_MERCHANT_NAME: (process.env.PAYEE_NAME || process.env.UPI_MERCHANT_NAME || 'Hestiia Restaurant').trim(),
  CLOUDINARY_URL: process.env.CLOUDINARY_URL || '',
  UPLOADS_DIR: path.resolve(process.cwd(), 'public', 'uploads'),
  CURRENCY: 'INR',
  CURRENCY_SYMBOL: '₹',
};

export default ENV;
