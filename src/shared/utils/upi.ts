import crypto from 'crypto';
import { paymentConfig } from '../../config/payment.js';
import { AppError } from './appError.js';

export interface BuildUpiUriInput {
  amountRupees: number;
  orderNumber: string;
  transactionReference: string;
  upiId?: string;
  payeeName?: string;
}

/**
 * Generates a unique, collision-resistant transaction reference for each UPI payment attempt.
 */
export function generateUniqueUpiTransactionRef(orderNumber: string): string {
  const cleanOrder = String(orderNumber || 'ORD')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(-10);
  const ts = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `HST${cleanOrder}${ts}${rand}`.slice(0, 35);
}

/**
 * Builds a compliant Direct UPI payment URI using URLSearchParams.
 * Format: upi://pay?pa=MERCHANT_UPI_ID&pn=PAYEE_NAME&am=AMOUNT&cu=INR&tn=ORDER_REFERENCE&tr=TXN_REF
 */
export function buildDirectUpiUri(input: BuildUpiUriInput): string {
  const upiId = (input.upiId ?? paymentConfig.upiId ?? '').trim();
  const payeeName = (input.payeeName ?? paymentConfig.payeeName ?? paymentConfig.merchantName ?? '').trim();

  if (!upiId) {
    throw new AppError('Merchant UPI ID is not configured. Please contact restaurant support.', 503);
  }
  if (!payeeName) {
    throw new AppError('Merchant payee name is not configured. Please contact restaurant support.', 503);
  }

  const numericAmount = Number(input.amountRupees);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new AppError('Payable order amount must be greater than zero.', 400);
  }

  const params = new URLSearchParams({
    pa: upiId,
    pn: payeeName,
    am: numericAmount.toFixed(2),
    cu: 'INR',
    tn: `Order ${input.orderNumber}`,
    tr: input.transactionReference,
  });

  return `upi://pay?${params.toString()}`;
}
