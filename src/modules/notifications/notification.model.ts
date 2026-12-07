import mongoose, { Schema, Model } from 'mongoose';
import type { INotificationDocument, NotificationRecipientType, NotificationChannel } from './notifications.interface.js';

export type { INotificationDocument } from './notifications.interface.js';
export interface INotificationModel extends Model<INotificationDocument> {}

const notificationSchema = new Schema<INotificationDocument>(
  {
    recipientType: {
      type: String,
      enum: ['customer', 'staff', 'admin', 'operations'],
      default: 'operations',
      required: true,
    },
    recipientId: {
      type: String,
      trim: true,
    },
    category: {
      type: String,
      enum: ['order', 'contact_inquiry', 'party_inquiry', 'booking_inquiry'],
      required: [true, 'Notification category is required'],
    },
    title: {
      type: String,
      required: [true, 'Notification title is required'],
      trim: true,
      maxlength: [250, 'Title cannot exceed 250 characters'],
    },
    message: {
      type: String,
      required: [true, 'Notification message is required'],
      trim: true,
      maxlength: [5000, 'Message cannot exceed 5000 characters'],
    },
    channel: {
      type: String,
      enum: ['in_app', 'email', 'sms', 'push'],
      default: 'in_app',
      required: true,
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: any) => {
        ret.id = ret._id ? ret._id.toString() : ret.id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

notificationSchema.index({ recipientId: 1, isRead: 1 });
notificationSchema.index({ recipientId: 1, createdAt: -1 });
notificationSchema.index({ recipientType: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ recipientType: 1, createdAt: -1 });
notificationSchema.index({ category: 1, createdAt: -1 });
notificationSchema.index({ recipientType: 1, category: 1, createdAt: -1 });
notificationSchema.index({ category: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ 'metadata.notificationType': 1, createdAt: -1 });

export const Notification =
  (mongoose.models.Notification as INotificationModel) ||
  mongoose.model<INotificationDocument, INotificationModel>('Notification', notificationSchema);

export default Notification;
