import { Document } from 'mongoose';

export type NotificationChannel = 'in_app' | 'email' | 'sms' | 'push';
export type NotificationRecipientType = 'customer' | 'staff' | 'admin' | 'operations';

export const ALLOWED_NOTIFICATION_CATEGORIES = [
  'order',
  'contact_inquiry',
  'party_inquiry',
  'booking_inquiry',
] as const;

export type NotificationCategory = (typeof ALLOWED_NOTIFICATION_CATEGORIES)[number];

export interface INotificationItem {
  id?: string;
  recipientType: NotificationRecipientType;
  recipientId?: string;
  category?: NotificationCategory;
  title: string;
  message: string;
  channel: NotificationChannel;
  isRead: boolean;
  readAt?: Date | string;
  metadata?: Record<string, any>;
  orderDetails?: Record<string, any>;
  inquiryDetails?: Record<string, any>;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface INotificationDocument extends Document, Omit<INotificationItem, 'id'> {
  id: string;
}

export interface CreateNotificationDTO {
  recipientType?: NotificationRecipientType;
  recipientId?: string;
  category?: NotificationCategory;
  title: string;
  message: string;
  channel?: NotificationChannel;
  metadata?: Record<string, any>;
}

export interface NotificationQuery {
  recipientId?: string;
  recipientType?: NotificationRecipientType;
  recipientTypes?: NotificationRecipientType[];
  category?: NotificationCategory | 'inquiry';
  isRead?: boolean | string;
  channel?: NotificationChannel;
  limit?: number;
  skip?: number;
}
