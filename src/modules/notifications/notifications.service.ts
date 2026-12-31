import mongoose from 'mongoose';
import { EventEmitter } from 'events';
import { Notification } from './notification.model.js';
import { broadcast } from '../../sockets/socketServer.js';
import { AppError } from '../../shared/utils/appError.js';

// In-process real-time bus for Server-Sent Events (GET /api/v1/notifications/stream)
export const notificationStreamEmitter = new EventEmitter();
notificationStreamEmitter.setMaxListeners(200);
import {
  ALLOWED_NOTIFICATION_CATEGORIES,
  type INotificationItem,
  type CreateNotificationDTO,
  type NotificationCategory,
  type NotificationQuery,
  type NotificationRecipientType,
} from './notifications.interface.js';

let inMemoryNotifications: INotificationItem[] = [];

const ALLOWED_SET = new Set<string>(ALLOWED_NOTIFICATION_CATEGORIES);
const DEFAULT_OPS_RECIPIENTS: NotificationRecipientType[] = ['admin', 'staff', 'operations'];

function resolveAllowedCategory(
  category?: string,
  metadata?: Record<string, any>
): NotificationCategory | null {
  const candidates = [category, metadata?.notificationType, metadata?.category];
  for (const cand of candidates) {
    if (typeof cand === 'string') {
      const clean = cand.trim() as NotificationCategory;
      if (ALLOWED_SET.has(clean)) return clean;
    }
  }
  return null;
}

function resolveTargetCategories(raw?: string): NotificationCategory[] {
  if (!raw || String(raw).trim() === '' || String(raw).trim() === 'all') {
    return [...ALLOWED_NOTIFICATION_CATEGORIES];
  }
  const clean = String(raw).trim();
  if (clean === 'inquiry' || clean === 'inquiries') {
    return ['contact_inquiry', 'party_inquiry', 'booking_inquiry'];
  }
  if (ALLOWED_SET.has(clean)) {
    return [clean as NotificationCategory];
  }
  throw new AppError(
    `Invalid notification category '${clean}'. Allowed categories: order, contact_inquiry, party_inquiry, booking_inquiry, inquiry.`,
    400
  );
}

function buildCategoryMongoMatch(categories: NotificationCategory[]) {
  return {
    $or: [
      { category: { $in: categories } },
      { 'metadata.notificationType': { $in: categories } },
    ],
  };
}

function formatNotification(n: any) {
  const resolvedCategory = resolveAllowedCategory(n?.category, n?.metadata) || n?.category;
  const details = n?.metadata || {};
  return {
    ...n,
    id: n?._id ? n._id.toString() : n?.id,
    category: resolvedCategory,
    ...(resolvedCategory === 'order' ? { orderDetails: details } : {}),
    ...(resolvedCategory && resolvedCategory !== 'order' ? { inquiryDetails: details } : {}),
  };
}

export const notificationsService = {
  /**
   * Dispatches complete customer food order details to Admin & Staff notification feeds
   */
  async notifyOrderCreated(order: any) {
    const orderId = order?.id || (order?._id ? String(order._id) : '');
    const orderNumber = String(order?.orderNumber || '').trim();
    const invoiceNumber = String(order?.invoiceNumber || '').trim();
    const customerName = String(order?.customerName || 'Guest Customer').trim();
    const customerPhone = String(order?.customerPhone || '').trim();
    const customerEmail = order?.customerEmail ? String(order.customerEmail).trim() : '';
    const fulfillmentType = String(order?.fulfillmentType || 'delivery').trim();
    const deliveryAddress = String(order?.deliveryAddress || '').trim();
    const paymentMethod = String(order?.paymentMethod || 'cod').trim();
    const paymentStatus = String(order?.paymentStatus || 'pending').trim();
    const orderStatus = String(order?.orderStatus || 'pending').trim();
    const notes = String(order?.notes || '').trim();

    const items = Array.isArray(order?.items)
      ? order.items.map((item: any) => ({
          dishId: item?.dishId ? String(item.dishId) : '',
          name: String(item?.name || 'Item'),
          price: Number(item?.price ?? 0),
          priceInPaise: item?.priceInPaise,
          quantity: Number(item?.quantity ?? 1),
          total: Number(item?.total ?? 0),
          totalInPaise: item?.totalInPaise,
          image: item?.image || '/uploads/menu/default-dish.webp',
        }))
      : [];

    const subtotal = Number(order?.subtotal ?? 0);
    const discountAmount = Number(order?.discountAmount ?? 0);
    const taxAmount = Number(order?.taxAmount ?? 0);
    const deliveryCharge = Number(order?.deliveryCharge ?? 0);
    const grandTotal = Number(order?.grandTotal ?? 0);

    const itemLines = items.map((i: any) => `${i.name} x${i.quantity} (₹${i.total})`).join(', ');
    const message = [
      `Customer: ${customerName}${customerPhone ? ` (${customerPhone})` : ''}${customerEmail ? ` | Email: ${customerEmail}` : ''}`,
      `Fulfillment: ${fulfillmentType.toUpperCase()}${deliveryAddress ? ` | Address: ${deliveryAddress}` : ''}`,
      `Items (${items.length}): ${itemLines || 'N/A'}`,
      `Totals: Subtotal ₹${subtotal}, Discount ₹${discountAmount}, Tax ₹${taxAmount}, Delivery ₹${deliveryCharge}, Grand Total ₹${grandTotal}`,
      `Payment: ${paymentMethod.toUpperCase()} (${paymentStatus}) | Status: ${orderStatus}${invoiceNumber ? ` | Invoice: ${invoiceNumber}` : ''}`,
      notes ? `Customer Notes: ${notes}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

    broadcast('room:kds:kitchen', 'order:new', order);
    broadcast('room:admin:overview', 'order:new', order);

    await this.createNotification({
      recipientType: 'operations',
      category: 'order',
      title: `New Order #${orderNumber || 'NEW'} (${fulfillmentType.toUpperCase()}) — ₹${grandTotal}`,
      message,
      channel: 'in_app',
      metadata: {
        notificationType: 'order',
        source: 'customer',
        orderId,
        orderNumber,
        invoiceNumber,
        customerName,
        customerPhone,
        customerEmail: customerEmail || undefined,
        fulfillmentType,
        deliveryAddress,
        paymentMethod,
        paymentStatus,
        orderStatus,
        items,
        subtotal,
        subtotalInPaise: order?.subtotalInPaise,
        discountAmount,
        discountInPaise: order?.discountInPaise,
        taxAmount,
        taxInPaise: order?.taxInPaise,
        deliveryCharge,
        deliveryInPaise: order?.deliveryInPaise,
        grandTotal,
        grandTotalInPaise: order?.grandTotalInPaise,
        notes,
        statusHistory: order?.statusHistory || [],
        createdAt: order?.createdAt || new Date().toISOString(),
      },
    });
  },

  /**
   * Dispatches complete Contact Us inquiry details to Admin & Staff notification feeds
   */
  async notifyContactInquiryCreated(inquiry: any) {
    const inquiryId = inquiry?.id || (inquiry?._id ? String(inquiry._id) : '');
    const customerName = String(inquiry?.name || inquiry?.customerName || 'Guest Customer').trim();
    const email = String(inquiry?.email || '').trim();
    const phone = String(inquiry?.phone || '').trim();
    const subject = String(inquiry?.subject || 'general').trim();
    const inquiryMessage = String(inquiry?.message || '').trim();
    const status = String(inquiry?.status || 'new').trim();
    const createdAt = inquiry?.createdAt || new Date().toISOString();

    const message = [
      `Customer: ${customerName}${phone ? ` (${phone})` : ''}${email ? ` | Email: ${email}` : ''}`,
      `Inquiry Type: Contact (${subject})`,
      `Message: ${inquiryMessage}`,
      `Status: ${status}`,
    ]
      .filter(Boolean)
      .join(' | ');

    broadcast(['room:admin:overview', 'room:staff:notifications'], 'contact:new', inquiry);

    await this.createNotification({
      recipientType: 'operations',
      category: 'contact_inquiry',
      title: `Customer Inquiry: ${subject} — ${customerName}`,
      message,
      channel: 'in_app',
      metadata: {
        notificationType: 'contact_inquiry',
        source: 'customer',
        inquiryId,
        customerName,
        name: customerName,
        phone,
        email,
        subject,
        message: inquiryMessage,
        status,
        createdAt,
      },
    });
  },

  /**
   * Dispatches complete Party / Banquet inquiry details to Admin & Staff notification feeds
   */
  async notifyPartyInquiryCreated(inquiry: any) {
    const inquiryId = inquiry?.id || (inquiry?._id ? String(inquiry._id) : '');
    const customerName = String(inquiry?.customerName || 'Guest Customer').trim();
    const phone = String(inquiry?.phone || '').trim();
    const email = inquiry?.email ? String(inquiry.email).trim() : '';
    const eventType = String(inquiry?.eventType || 'other').trim();
    const preferredDate = String(inquiry?.preferredDate || '').trim();
    const guestCount = Number(inquiry?.guestCount ?? 10);
    const budgetRange = inquiry?.budgetRange ? String(inquiry.budgetRange).trim() : '';
    const specialRequirements = inquiry?.specialRequirements ? String(inquiry.specialRequirements).trim() : '';
    const status = String(inquiry?.status || 'new').trim();
    const createdAt = inquiry?.createdAt || new Date().toISOString();

    const message = [
      `Customer: ${customerName}${phone ? ` (${phone})` : ''}${email ? ` | Email: ${email}` : ''}`,
      `Event: ${eventType.toUpperCase()} | Date: ${preferredDate} | Guests: ${guestCount}`,
      budgetRange ? `Budget: ${budgetRange}` : '',
      specialRequirements ? `Requirements: ${specialRequirements}` : '',
      `Status: ${status}`,
    ]
      .filter(Boolean)
      .join(' | ');

    broadcast(['room:admin:overview', 'room:admin:bookings', 'room:staff:notifications'], 'party:new', inquiry);

    await this.createNotification({
      recipientType: 'operations',
      category: 'party_inquiry',
      title: `Party Inquiry (${eventType.toUpperCase()}) — ${customerName} (${guestCount} guests)`,
      message,
      channel: 'in_app',
      metadata: {
        notificationType: 'party_inquiry',
        source: 'customer',
        inquiryId,
        customerName,
        phone,
        email: email || undefined,
        eventType,
        preferredDate,
        guestCount,
        budgetRange: budgetRange || undefined,
        specialRequirements: specialRequirements || undefined,
        status,
        createdAt,
      },
    });
  },

  /**
   * Dispatches complete Table Reservation inquiry details to Admin & Staff notification feeds
   */
  async notifyBookingCreated(booking: any) {
    const bookingId = booking?.id || (booking?._id ? String(booking._id) : '');
    const bookingRef = String(booking?.bookingRef || '').trim();
    const customerName = String(booking?.customerName || 'Guest Customer').trim();
    const phone = String(booking?.phone || '').trim();
    const email = booking?.email ? String(booking.email).trim() : '';
    const date = String(booking?.date || '').trim();
    const time = String(booking?.time || '').trim();
    const guests = String(booking?.guests || '2 Guests').trim();
    const occasion = String(booking?.occasion || 'Dining').trim();
    const specialRequests = String(booking?.specialRequests || '').trim();
    const status = String(booking?.status || 'new').trim();
    const createdAt = booking?.createdAt || new Date().toISOString();

    const message = [
      `Customer: ${customerName}${phone ? ` (${phone})` : ''}${email ? ` | Email: ${email}` : ''}`,
      `Ref: #${bookingRef || 'NEW'} | Date: ${date} at ${time} | Guests: ${guests} | Occasion: ${occasion}`,
      specialRequests ? `Special Requests: ${specialRequests}` : '',
      `Status: ${status}`,
    ]
      .filter(Boolean)
      .join(' | ');

    broadcast('room:admin:bookings', 'booking:new', booking);

    await this.createNotification({
      recipientType: 'operations',
      category: 'booking_inquiry',
      title: `Table Booking #${bookingRef || 'NEW'} — ${customerName} (${guests})`,
      message,
      channel: 'in_app',
      metadata: {
        notificationType: 'booking_inquiry',
        source: 'customer',
        bookingId,
        bookingRef,
        customerName,
        phone,
        email: email || undefined,
        date,
        time,
        guests,
        occasion,
        specialRequests: specialRequests || undefined,
        status,
        confirmationMethod: booking?.confirmationMethod || 'on-screen',
        createdAt,
      },
    });
  },

  /**
   * Store and broadcast a notification (strictly restricted to customer order and inquiry categories)
   */
  async createNotification(dto: CreateNotificationDTO): Promise<INotificationItem> {
    if (dto.recipientType === 'customer') {
      throw new AppError('Notifications are strictly restricted to customer orders and inquiries for Owner/Manager.', 400);
    }

    const category = resolveAllowedCategory(dto.category, dto.metadata);
    if (!category) {
      throw new AppError(
        'Invalid notification type. Only customer orders (order) and customer inquiries (contact_inquiry, party_inquiry, booking_inquiry) are permitted.',
        400
      );
    }

    const recipientType: NotificationRecipientType =
      dto.recipientType === 'admin' || dto.recipientType === 'staff' ? dto.recipientType : 'operations';

    const item: INotificationItem = {
      recipientType,
      recipientId: dto.recipientId,
      category,
      title: String(dto.title || '').trim(),
      message: String(dto.message || '').trim(),
      channel: dto.channel || 'in_app',
      isRead: false,
      metadata: {
        ...(dto.metadata || {}),
        notificationType: category,
      },
    };

    if (!item.title || !item.message) {
      throw new AppError('Notification title and message are required.', 400);
    }

    let created: any = null;
    if (mongoose.connection.readyState === 1) {
      try {
        const doc = await Notification.create(item);
        created = formatNotification(doc.toJSON());
      } catch (err: any) {
        console.warn(`[NotificationsService] Mongo create error: ${err?.message}`);
      }
    }

    if (!created) {
      const id = 'notif_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      created = formatNotification({ ...item, id, createdAt: new Date(), updatedAt: new Date() });
      inMemoryNotifications.unshift(created);
    }

    // Broadcast live notification event strictly to permitted operational rooms (Socket.IO + SSE)
    notificationStreamEmitter.emit('notification:new', created);
    if (recipientType === 'admin') {
      broadcast('room:admin:overview', 'notification:new', created);
    } else if (recipientType === 'staff') {
      broadcast(['room:admin:orders', 'room:staff:notifications'], 'notification:new', created);
    } else {
      broadcast(
        ['room:admin:overview', 'room:admin:orders', 'room:staff:notifications'],
        'notification:new',
        created
      );
    }

    return created;
  },

  /**
   * Query notifications (strictly filtered to customer order and inquiry categories)
   */
  async getNotifications(query: NotificationQuery = {}) {
    const { recipientId, recipientType, recipientTypes, isRead, category } = query;
    const limitNum = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const skipNum = Math.max(0, Number(query.skip) || 0);
    const targetCategories = resolveTargetCategories(category);
    const allowedRecipients =
      Array.isArray(recipientTypes) && recipientTypes.length > 0
        ? recipientTypes
        : recipientType
        ? [recipientType]
        : DEFAULT_OPS_RECIPIENTS;

    if (mongoose.connection.readyState === 1) {
      try {
        const baseMatch: any = {
          recipientType: { $in: allowedRecipients },
        };
        if (recipientId) baseMatch.recipientId = recipientId;
        if (isRead !== undefined) baseMatch.isRead = String(isRead) === 'true';

        const filter = {
          $and: [baseMatch, buildCategoryMongoMatch(targetCategories)],
        };

        const unreadMatch = {
          $and: [
            { ...baseMatch, isRead: false },
            buildCategoryMongoMatch(targetCategories),
          ],
        };

        const [notifications, total, unreadCount] = await Promise.all([
          Notification.find(filter)
            .select('-__v')
            .sort({ createdAt: -1 })
            .skip(skipNum)
            .limit(limitNum)
            .lean(),
          Notification.countDocuments(filter),
          isRead !== undefined && String(isRead) === 'false'
            ? Promise.resolve(-1)
            : Notification.countDocuments(unreadMatch),
        ]);

        return {
          notifications: notifications.map(formatNotification),
          total,
          unreadCount: unreadCount === -1 ? total : unreadCount,
        };
      } catch {}
    }

    // In-memory fallback
    const filtered = inMemoryNotifications.filter((n) => {
      if (!allowedRecipients.includes(n.recipientType)) return false;
      const itemCategory = resolveAllowedCategory(n.category, n.metadata);
      if (!itemCategory || !targetCategories.includes(itemCategory)) return false;
      if (recipientId && n.recipientId !== recipientId) return false;
      if (isRead !== undefined && n.isRead !== (String(isRead) === 'true')) return false;
      return true;
    });

    const unreadCount = filtered.filter((n) => !n.isRead).length;

    return {
      notifications: filtered.slice(skipNum, skipNum + limitNum).map(formatNotification),
      total: filtered.length,
      unreadCount,
    };
  },

  /**
   * Mark a single order/inquiry notification as read (enforces role recipient scope)
   */
  async markAsRead(
    id: string,
    allowedRecipientTypes: NotificationRecipientType[] = DEFAULT_OPS_RECIPIENTS
  ): Promise<INotificationItem> {
    if (!id) throw new AppError('Notification ID is required', 400);

    let updated: any = null;
    if (mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(id)) {
      try {
        const filter = {
          $and: [
            { _id: id, recipientType: { $in: allowedRecipientTypes } },
            buildCategoryMongoMatch([...ALLOWED_NOTIFICATION_CATEGORIES]),
          ],
        };
        updated = await Notification.findOneAndUpdate(
          filter,
          { $set: { isRead: true, readAt: new Date() } },
          { new: true }
        ).lean();
        if (updated) {
          return formatNotification(updated);
        }
      } catch {}
    }

    if (mongoose.connection.readyState === 1) {
      throw new AppError('Notification not found or access denied', 404);
    }

    const found = inMemoryNotifications.find((n) => n.id === id);
    const cat = found ? resolveAllowedCategory(found.category, found.metadata) : null;
    if (!found || !cat || !allowedRecipientTypes.includes(found.recipientType)) {
      throw new AppError('Notification not found or access denied', 404);
    }
    found.isRead = true;
    found.readAt = new Date();
    return formatNotification(found);
  },

  /**
   * Mark all unread order/inquiry notifications as read within caller recipient scope
   */
  async markAllAsRead(
    recipientId?: string,
    allowedRecipientTypes: NotificationRecipientType[] = DEFAULT_OPS_RECIPIENTS
  ): Promise<{ modifiedCount: number }> {
    let modifiedCount = 0;

    if (mongoose.connection.readyState === 1) {
      try {
        const baseMatch: any = {
          isRead: false,
          recipientType: { $in: allowedRecipientTypes },
        };
        if (recipientId) baseMatch.recipientId = recipientId;

        const filter = {
          $and: [baseMatch, buildCategoryMongoMatch([...ALLOWED_NOTIFICATION_CATEGORIES])],
        };
        const res = await Notification.updateMany(filter, { $set: { isRead: true, readAt: new Date() } });
        modifiedCount = res.modifiedCount;
      } catch {}
    } else {
      for (const n of inMemoryNotifications) {
        const cat = resolveAllowedCategory(n.category, n.metadata);
        if (
          !n.isRead &&
          cat &&
          allowedRecipientTypes.includes(n.recipientType) &&
          (!recipientId || n.recipientId === recipientId)
        ) {
          n.isRead = true;
          n.readAt = new Date();
          modifiedCount++;
        }
      }
    }

    return { modifiedCount };
  },

  async deleteNotification(id: string, allowedRecipientTypes: NotificationRecipientType[] = DEFAULT_OPS_RECIPIENTS) {
    if (mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(id)) {
      const deleted = await Notification.findOneAndDelete({
        _id: id,
        recipientType: { $in: allowedRecipientTypes },
      }).lean();
      if (!deleted) {
        throw new AppError('Notification not found.', 404);
      }
      return { id };
    }
    const idx = inMemoryNotifications.findIndex(
      (n) => n.id === id && allowedRecipientTypes.includes(n.recipientType)
    );
    if (idx === -1) {
      throw new AppError('Notification not found.', 404);
    }
    inMemoryNotifications.splice(idx, 1);
    return { id };
  },

  async clearReadNotifications(allowedRecipientTypes: NotificationRecipientType[] = DEFAULT_OPS_RECIPIENTS) {
    let deletedCount = 0;
    if (mongoose.connection.readyState === 1) {
      const res = await Notification.deleteMany({
        isRead: true,
        recipientType: { $in: allowedRecipientTypes },
      });
      deletedCount = res.deletedCount || 0;
    } else {
      const before = inMemoryNotifications.length;
      inMemoryNotifications = inMemoryNotifications.filter(
        (n) => !(n.isRead && allowedRecipientTypes.includes(n.recipientType))
      );
      deletedCount = before - inMemoryNotifications.length;
    }
    return { deletedCount };
  },

  async getStatus() {
    return {
      module: 'notifications',
      status: 'operational',
      allowedCategories: [...ALLOWED_NOTIFICATION_CATEGORIES],
      timestamp: new Date().toISOString(),
    };
  },
};

export default notificationsService;
