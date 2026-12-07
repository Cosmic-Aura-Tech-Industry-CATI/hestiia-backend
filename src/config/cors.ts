import cors from 'cors';
import { ENV } from './env.js';
import { AppError } from '../shared/utils/appError.js';

const allowedOrigins = [
  ENV.CLIENT_URL,
  ENV.ADMIN_URL,
  'http://localhost:3000',
  'http://localhost:3001',
].filter(Boolean);

function isDevLocalOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

export const corsConfig = cors({
  origin: (origin, callback) => {
    // Allow non-browser agents (Postman, curl, server-to-server) where origin is undefined
    if (!origin) return callback(null, true);

    if (allowedOrigins.includes(origin) || (ENV.NODE_ENV !== 'production' && isDevLocalOrigin(origin))) {
      return callback(null, true);
    }
    return callback(new AppError('Origin not permitted by CORS policy.', 403));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'X-Guest-ID', 'X-Tracking-Token'],
  exposedHeaders: ['X-Guest-ID'],
});

export default corsConfig;
