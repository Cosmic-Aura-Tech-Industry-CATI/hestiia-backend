import mongoose from 'mongoose';
import { ENV } from './env.js';
import { db } from '../shared/config/store.js';

export async function connectDatabase(): Promise<boolean> {
  if (!ENV.MONGODB_URI) {
    console.log('[Database] Operating on resilient persistent local database.');
    return false;
  }

  if (mongoose.connection.readyState === 1) {
    return true;
  }

  const isProd = ENV.NODE_ENV === 'production';
  const maxAttempts = isProd ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await mongoose.connect(ENV.MONGODB_URI, {
        serverSelectionTimeoutMS: isProd ? 10000 : 4000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 45000,
        maxPoolSize: ENV.DB_POOL_MAX,
        minPoolSize: Math.min(ENV.DB_POOL_MIN, ENV.DB_POOL_MAX),
        maxIdleTimeMS: 30000,
        retryWrites: true,
        w: 'majority',
        autoIndex: !isProd,
      });
      console.log('[Database] Successfully connected to MongoDB Atlas / Server:', mongoose.connection.host);
      return true;
    } catch (err: any) {
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      if (isProd) {
        throw new Error(`[Database] FATAL: MongoDB Atlas connection failed in production: ${err?.message || err}`);
      }
      console.warn(`[Database] MongoDB connection bypassed (${err?.message || 'Host unreachable'}). Operating on persistent store.`);
      return false;
    }
  }
  return false;
}

export { db };
export default connectDatabase;
