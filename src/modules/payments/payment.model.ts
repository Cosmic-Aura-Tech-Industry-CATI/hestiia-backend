import mongoose, { Schema, Model } from 'mongoose';

export interface IPaymentDocument extends mongoose.Document {
  id: string;
  paymentReference: string;
  orderId: string;
  orderNumber: string;
  amount: number;
  amountInPaise?: number;
  paymentMethod: 'upi' | 'qr' | 'cod';
  provider?: 'DIRECT_UPI' | 'CASH';
  paymentStatus: 'pending' | 'authorized' | 'paid' | 'failed' | 'refunded' | 'awaiting_verification';
  transactionReference?: string;
  upiId?: string;
  transactionDate: Date;
  qrUri?: string;
  upiUtr?: string;
  bankTransactionRef?: string;
  upiSubmittedAt?: Date;
  upiVerifiedAt?: Date;
  upiVerifiedBy?: string;
  verifiedAt?: Date;
  verifiedBy?: string;
  paymentNotes?: string;
  refundReference?: string;
  refundAmount?: number;
  refundReason?: string;
  refundedAt?: Date;
  collectedBy?: string;
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IPaymentModel extends Model<IPaymentDocument> {}

const paymentSchema = new Schema<IPaymentDocument>(
  {
    paymentReference: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    orderId: {
      type: String,
      required: true,
      index: true,
    },
    orderNumber: {
      type: String,
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    amountInPaise: {
      type: Number,
    },
    paymentMethod: {
      type: String,
      enum: ['upi', 'qr', 'cod'],
      required: true,
      default: 'upi',
    },
    provider: {
      type: String,
      enum: ['DIRECT_UPI', 'CASH'],
      default: 'DIRECT_UPI',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'authorized', 'paid', 'failed', 'refunded', 'awaiting_verification'],
      required: true,
      default: 'pending',
    },
    transactionReference: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
    },
    upiId: {
      type: String,
      trim: true,
    },
    transactionDate: {
      type: Date,
      default: Date.now,
    },
    qrUri: {
      type: String,
    },
    upiUtr: {
      type: String,
      sparse: true,
      trim: true,
    },
    bankTransactionRef: {
      type: String,
      sparse: true,
      trim: true,
    },
    upiSubmittedAt: {
      type: Date,
    },
    upiVerifiedAt: {
      type: Date,
    },
    upiVerifiedBy: {
      type: String,
    },
    verifiedAt: {
      type: Date,
    },
    verifiedBy: {
      type: String,
    },
    paymentNotes: {
      type: String,
      trim: true,
    },
    refundReference: {
      type: String,
    },
    refundAmount: {
      type: Number,
    },
    refundReason: {
      type: String,
    },
    refundedAt: {
      type: Date,
    },
    collectedBy: {
      type: String,
    },
    idempotencyKey: {
      type: String,
      sparse: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// High-performance compound indexes for payment lookups, gateway verification, and ledger reconciliation
paymentSchema.index({ orderNumber: 1, paymentStatus: 1 });
paymentSchema.index({ paymentStatus: 1, transactionDate: -1 });
paymentSchema.index({ paymentMethod: 1, transactionDate: -1 });
paymentSchema.index({ transactionDate: -1, createdAt: -1 });
paymentSchema.index({ createdAt: -1 });

export type Payment = IPaymentDocument;
export const Payment =
  (mongoose.models.Payment as IPaymentModel) ||
  mongoose.model<IPaymentDocument, IPaymentModel>('Payment', paymentSchema);

export default Payment;
