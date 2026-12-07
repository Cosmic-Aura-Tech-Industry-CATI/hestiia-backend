import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import hpp from 'hpp';
import path from 'path';

import { ENV } from './config/env.js';
import { corsConfig } from './config/cors.js';
import { authLimiter, globalApiLimiter, publicMutationLimiter } from './middleware/rateLimiter.middleware.js';
import { errorHandler } from './middleware/error.middleware.js';
import { AppError, NotFoundError } from './shared/errors/index.js';
import mainRouter from './routes/index.js';
import './events/orderEvents.js';

export const app = express();

// Trust first proxy (Nginx/Render/Cloudflare) so req.ip and rate limiters resolve client IP accurately
app.set('trust proxy', 1);

// 1. Security & Core Middlewares
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-origin' } }));
app.use(corsConfig);
app.use(compression());
app.use(
  express.json({
    limit: '10mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use(hpp());

// 2. Global API Rate Limiting & Sensitive Route Limiters
app.use('/api/v1', globalApiLimiter);

app.use(
  [
    '/api/v1/orders',
    '/api/v1/bookings',
    '/api/v1/party',
    '/api/v1/contact',
    '/api/v1/reviews',
    '/api/v1/invoices',
    '/api/v1/delivery',
    '/api/v1/loyalty',
    '/api/v1/payments',
    '/api/v1/conversations',
    '/api/v1/cart',
    '/api/v1/wishlist',
    '/api/v1/offers',
    '/api/v1/pricing',
    '/api/v1/gallery/my-uploads',
  ],
  publicMutationLimiter
);

app.use(
  [
    '/api/v1/admin/auth/login',
    '/api/v1/admin/auth/verify-otp',
    '/api/v1/admin/auth/resend-otp',
    '/api/v1/admin/auth/refresh',
    '/api/v1/staff/auth/login',
    '/api/v1/staff/auth/verify-otp',
    '/api/v1/staff/auth/resend-otp',
    '/api/v1/staff/auth/refresh',
    '/api/v1/auth/forgot-password',
    '/api/v1/auth/reset-password',
    '/api/v1/auth/create-superadmin',
  ],
  authLimiter
);

// 3. Static Assets (allow cross-origin embedding for public menu/gallery images only)
const staticImageHeaders = (_res: Response) => {
  _res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
};
app.use('/uploads', express.static(ENV.UPLOADS_DIR, { setHeaders: staticImageHeaders }));
app.use('/menu', express.static(path.resolve(process.cwd(), 'public', 'uploads', 'menu'), { setHeaders: staticImageHeaders }));

// 4. API Root
app.get('/', (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: 'Hestiia Restaurant API is running',
    version: 'v1.0',
    system: 'Hestiia Modular Monolith API',
    health: '/api/v1/health',
    timestamp: new Date().toISOString(),
  });
});

// 5. System Healthcheck (v1 only)
app.get('/api/v1/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'healthy',
    version: 'v1.0',
    system: 'Hestiia Modular Monolith API',
    timestamp: new Date().toISOString(),
  });
});

// 6. Mount Unified Routes
app.use(mainRouter);

// 7. Centralized 404 Handler for all Unmatched Endpoints & Methods
app.use((req: Request, _res: Response, next: NextFunction) => {
  next(new NotFoundError(`Cannot find ${req.method} ${req.originalUrl} on this server.`));
});

// 8. Global Centralized Error Handler
app.use(errorHandler);

export default app;
