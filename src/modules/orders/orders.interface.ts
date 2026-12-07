import { Document, Types } from 'mongoose';

export type OrderStatus = 'pending' | 'confirmed' | 'preparing' | 'ready_for_pickup' | 'out_for_delivery' | 'completed' | 'cancelled';
export type PaymentStatus = 'pending' | 'authorized' | 'paid' | 'failed' | 'refunded' | 'awaiting_verification';
export type FulfillmentType = 'dine-in' | 'pickup' | 'delivery';
export type PaymentMethod = 'upi' | 'qr' | 'cod';

export interface IOrderItem {
  dishId: string;
  name: string;
  price: number;
  priceInPaise?: number;
  quantity: number;
  total: number;
  totalInPaise?: number;
  image?: string;
}

export interface IOrderStatusHistory {
  status: string;
  timestamp: Date | string;
  actor: string;
  note?: string;
}

export interface IOrder {
  _id?: Types.ObjectId;
  id?: string;
  orderNumber: string;
  idempotencyKey?: string;
  guestId?: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  deliveryAddress: string;
  fulfillmentType: FulfillmentType;
  items: IOrderItem[];
  subtotal: number;
  subtotalInPaise?: number;
  taxAmount: number;
  taxInPaise?: number;
  deliveryCharge: number;
  deliveryInPaise?: number;
  discountAmount: number;
  discountInPaise?: number;
  grandTotal: number;
  grandTotalInPaise?: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  cancellationReason?: string;
  cancelledAt?: Date | string;
  cancelledBy?: string;
  notes?: string;
  statusHistory: IOrderStatusHistory[];
  invoiceNumber: string;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface IOrderDocument extends Document {
  orderNumber: string;
  idempotencyKey?: string;
  guestId?: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  deliveryAddress: string;
  fulfillmentType: FulfillmentType;
  items: IOrderItem[];
  subtotal: number;
  subtotalInPaise?: number;
  taxAmount: number;
  taxInPaise?: number;
  deliveryCharge: number;
  deliveryInPaise?: number;
  discountAmount: number;
  discountInPaise?: number;
  grandTotal: number;
  grandTotalInPaise?: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  cancellationReason?: string;
  cancelledAt?: Date | string;
  cancelledBy?: string;
  notes?: string;
  statusHistory: IOrderStatusHistory[];
  invoiceNumber: string;
  createdAt: Date;
  updatedAt: Date;
}
