import { ENV } from './env.js';

export const paymentConfig = {
  provider: 'DIRECT_UPI' as const,
  currency: 'INR',
  upiId: ENV.UPI_ID,
  payeeName: ENV.PAYEE_NAME,
  merchantName: ENV.UPI_MERCHANT_NAME,
};

export default paymentConfig;
