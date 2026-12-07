import { ENV } from './env.js';

export const paymentConfig = {
  provider: 'upi_qr' as const,
  currency: 'INR',
  upiId: ENV.UPI_ID,
  merchantName: ENV.UPI_MERCHANT_NAME,
};

export default paymentConfig;
