import { eventBus, DOMAIN_EVENTS } from './eventBus.js';
import { ordersService } from '../modules/orders/orders.service.js';
import { paymentsService } from '../modules/payments/payments.service.js';
import { loyaltyService } from '../modules/loyalty/loyalty.service.js';
import { notificationsService } from '../modules/notifications/notifications.service.js';
import { broadcast } from '../sockets/socketServer.js';
import { logger } from '../config/logger.js';

let initialized = false;

function sanitizeSocketOrder(order: any, forCustomerRoom = false) {
  if (!order) return order;
  const id = order._id ? String(order._id) : order.id || '';
  const sanitizedHistory = Array.isArray(order.statusHistory)
    ? order.statusHistory.map((sh: any) => ({
        status: sh?.status,
        timestamp: sh?.timestamp,
        note: sh?.note || '',
        ...(forCustomerRoom ? {} : { actor: sh?.actor || 'System' }),
      }))
    : [];

  return {
    id,
    orderNumber: order.orderNumber,
    invoiceNumber: order.invoiceNumber,
    customerName: order.customerName,
    ...(forCustomerRoom ? {} : { customerPhone: order.customerPhone, customerEmail: order.customerEmail }),
    deliveryAddress: order.deliveryAddress,
    fulfillmentType: order.fulfillmentType,
    items: Array.isArray(order.items) ? order.items : [],
    subtotal: order.subtotal,
    subtotalInPaise: order.subtotalInPaise,
    taxAmount: order.taxAmount,
    taxInPaise: order.taxInPaise,
    deliveryCharge: order.deliveryCharge,
    deliveryInPaise: order.deliveryInPaise,
    discountAmount: order.discountAmount,
    discountInPaise: order.discountInPaise,
    grandTotal: order.grandTotal,
    grandTotalInPaise: order.grandTotalInPaise,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    orderStatus: order.orderStatus,
    ...(order.deliveryPersonnel ? { deliveryPersonnel: order.deliveryPersonnel } : {}),
    ...(order.cancellationReason ? { cancellationReason: order.cancellationReason } : {}),
    ...(order.cancelledAt ? { cancelledAt: order.cancelledAt } : {}),
    notes: order.notes || '',
    statusHistory: sanitizedHistory,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

function sanitizeSocketPayment(payment: any, forCustomerRoom = false) {
  if (!payment) return payment;
  const id = payment._id ? String(payment._id) : payment.id || '';
  return {
    id,
    paymentReference: payment.paymentReference,
    orderId: payment.orderId,
    orderNumber: payment.orderNumber,
    amount: payment.amount,
    amountInPaise: payment.amountInPaise,
    paymentMethod: payment.paymentMethod,
    paymentStatus: payment.paymentStatus,
    transactionDate: payment.transactionDate,
    ...(payment.upiSubmittedAt ? { upiSubmittedAt: payment.upiSubmittedAt } : {}),
    ...(payment.upiVerifiedAt ? { upiVerifiedAt: payment.upiVerifiedAt } : {}),
    ...(payment.refundAmount !== undefined ? { refundAmount: payment.refundAmount } : {}),
    ...(payment.refundReference ? { refundReference: payment.refundReference } : {}),
    ...(payment.refundReason ? { refundReason: payment.refundReason } : {}),
    ...(payment.refundedAt ? { refundedAt: payment.refundedAt } : {}),
    ...(forCustomerRoom ? {} : { upiUtr: payment.upiUtr }),
  };
}

export function registerOrderAndPaymentEventHandlers() {
  if (initialized) return;
  initialized = true;

  logger.info('[DomainEvents] Registering Order and Payment domain event subscribers');

  // 1. Payment Paid Event -> Advance Order state & Sync Dashboards / KDS
  eventBus.on(DOMAIN_EVENTS.PAYMENT_PAID, async (payload) => {
    try {
      const order = await ordersService.handlePaymentPaidEvent(payload);
      const orderNumber = payload?.payment?.orderNumber || (order ? order.orderNumber : undefined);
      const customerPayment = sanitizeSocketPayment(payload?.payment, true);
      const opsPayment = sanitizeSocketPayment(payload?.payment, false);
      const opsOrder = sanitizeSocketOrder(order, false);

      if (orderNumber) {
        broadcast(`room:order:${orderNumber}`, 'order:payment:paid', {
          orderNumber,
          payment: customerPayment,
          orderStatus: order ? order.orderStatus : undefined,
        });
      }

      broadcast('room:admin:orders', 'order:payment:paid', {
        orderNumber,
        payment: opsPayment,
        order: opsOrder,
      });

      broadcast('room:admin:payments', 'payment:received', {
        payment: opsPayment,
      });

      // Notify kitchen display system (KDS) of newly confirmed order ready for prep
      if (order && order.orderStatus === 'confirmed') {
        broadcast('room:kds:kitchen', 'kds:order:new', {
          order: opsOrder,
          timestamp: new Date().toISOString(),
        });
      }

      // Award Customer Loyalty Club Points on paid orders
      if (order && order.customerPhone && order.grandTotal) {
        loyaltyService
          .awardPointsForOrder(order.orderNumber, order.customerPhone, order.grandTotal)
          .catch(() => {});
      }
    } catch (err: any) {
      logger.error(`[DomainEvents Error - PAYMENT_PAID] ${err?.message}`);
    }
  });

  // 2. Payment Failed Event -> Notify Customer & Admin
  eventBus.on(DOMAIN_EVENTS.PAYMENT_FAILED, (payload) => {
    const orderNumber = payload?.payment?.orderNumber || payload?.orderNumber;
    if (orderNumber) {
      broadcast(`room:order:${orderNumber}`, 'order:payment:failed', {
        payment: sanitizeSocketPayment(payload?.payment, true),
        reason: payload?.reason,
      });
    }
    broadcast('room:admin:orders', 'order:payment:failed', {
      payment: sanitizeSocketPayment(payload?.payment, false),
      actor: payload?.actor,
      reason: payload?.reason,
    });
  });

  // 3. Order Created Event -> Broadcast to Admin/Customer & Create Full-Detail Notification
  eventBus.on(DOMAIN_EVENTS.ORDER_CREATED, (payload) => {
    const orderNumber = payload?.order?.orderNumber;
    if (orderNumber) {
      broadcast(`room:order:${orderNumber}`, 'order:created', sanitizeSocketOrder(payload.order, true));
    }
    broadcast('room:admin:orders', 'order:created', sanitizeSocketOrder(payload.order, false));
    if (payload?.order) {
      notificationsService.notifyOrderCreated(payload.order).catch((err: any) => {
        logger.warn(`[DomainEvents] Failed to create order notification for ${orderNumber}: ${err?.message}`);
      });
    }
  });

  // 4. Order Status Changed Event -> Synchronize KDS, Admin, Customer
  eventBus.on(DOMAIN_EVENTS.ORDER_STATUS_CHANGED, (payload) => {
    const orderNumber = payload?.order?.orderNumber;
    if (orderNumber) {
      broadcast(`room:order:${orderNumber}`, 'order:status:updated', {
        order: sanitizeSocketOrder(payload.order, true),
        status: payload.newStatus,
      });
    }
    const opsPayload = {
      order: sanitizeSocketOrder(payload.order, false),
      previousStatus: payload.previousStatus,
      newStatus: payload.newStatus,
      actor: payload.actor,
    };
    broadcast('room:admin:orders', 'order:status:updated', opsPayload);
    broadcast('room:kds:kitchen', 'kds:order:status:updated', opsPayload);
  });

  // 5. Order Cancelled Event -> Auto-refund if paid & alert Kitchen
  eventBus.on(DOMAIN_EVENTS.ORDER_CANCELLED, async (payload) => {
    try {
      const { order, actor, reason } = payload;
      const orderNumber = order?.orderNumber;

      // Auto-trigger refund if already paid
      if (order?.paymentStatus === 'paid') {
        logger.info(`[DomainEvents] Auto-initiating refund for cancelled paid order ${orderNumber}`);
        await paymentsService.processRefund(
          {
            orderId: order.id,
            refundAmount: order.grandTotal,
            reason: `Order cancelled by ${actor}: ${reason}`,
          },
          actor
        );
      }

      // Reverse customer loyalty points earned on this cancelled order
      if (order?.customerPhone && orderNumber) {
        loyaltyService
          .reversePointsForOrder(orderNumber, order.customerPhone, order.grandTotal)
          .catch((err: any) => {
            logger.warn(`[DomainEvents] Loyalty points reversal failed for ${orderNumber}: ${err?.message}`);
          });
      }

      if (orderNumber) {
        broadcast(`room:order:${orderNumber}`, 'order:cancelled', {
          order: sanitizeSocketOrder(order, true),
          reason,
        });
      }
      broadcast('room:admin:orders', 'order:cancelled', {
        order: sanitizeSocketOrder(order, false),
        reason,
        actor,
      });
      broadcast('room:kds:kitchen', 'kds:order:cancelled', { orderNumber, reason });
    } catch (err: any) {
      logger.error(`[DomainEvents Error - ORDER_CANCELLED] ${err?.message}`);
    }
  });

  // 6. Manual UPI Submitted -> Notify Admin / Cashier Dashboard
  eventBus.on(DOMAIN_EVENTS.PAYMENT_UPI_SUBMITTED, (payload) => {
    broadcast('room:admin:payments', 'payment:upi:pending', {
      payment: sanitizeSocketPayment(payload?.payment, false),
      upiUtr: payload?.upiUtr,
    });
    broadcast('room:admin:orders', 'order:upi:pending', {
      orderNumber: payload?.payment?.orderNumber,
      upiUtr: payload?.upiUtr,
    });
  });

  // 7. Payment Refunded -> Notify Customer & Admin
  eventBus.on(DOMAIN_EVENTS.PAYMENT_REFUNDED, (payload) => {
    const orderNumber = payload?.payment?.orderNumber;
    if (orderNumber) {
      broadcast(`room:order:${orderNumber}`, 'order:payment:refunded', {
        payment: sanitizeSocketPayment(payload?.payment, true),
        reason: payload?.reason,
      });
    }
    const opsRefundPayload = {
      payment: sanitizeSocketPayment(payload?.payment, false),
      actor: payload?.actor,
      reason: payload?.reason,
    };
    broadcast('room:admin:payments', 'payment:refunded', opsRefundPayload);
    broadcast('room:admin:orders', 'order:payment:refunded', opsRefundPayload);
  });
}

// Auto-register on import
registerOrderAndPaymentEventHandlers();
