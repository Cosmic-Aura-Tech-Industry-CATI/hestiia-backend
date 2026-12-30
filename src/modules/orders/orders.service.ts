import mongoose from 'mongoose';
import { Order, type IOrderDocument } from './order.model.js';
import { Counter } from './counter.model.js';
import { Invoice as InvoiceModel } from '../invoices/invoice.model.js';
import { Payment as PaymentModel } from '../payments/payment.model.js';
import { MenuItem } from '../menu/menu.model.js';
import { customersService } from '../customers/customers.service.js';
import { restaurantService } from '../restaurant/restaurant.service.js';
import { taxService } from '../tax/tax.service.js';
import { buildUpiQrUri } from '../payments/payments.service.js';
import { generateUniqueUpiTransactionRef } from '../../shared/utils/upi.js';
import { db } from '../../shared/config/db.js';
import type { Invoice, Payment } from '../../shared/config/store.js';
import { AppError } from '../../shared/utils/appError.js';
import { DeliveryAssignment } from '../delivery/delivery.model.js';
import { escapeRegex } from '../../shared/utils/index.js';
import {
  isValidCoordinates,
  calculateRoadDistanceKm,
  calculateDeliveryFeeByDistance,
  geocodeAddress,
} from '../../shared/utils/distance.js';
import { emailService } from '../../shared/services/email.service.js';
import { paymentConfig } from '../../config/payment.js';
import { logger } from '../../config/logger.js';
import { eventBus, DOMAIN_EVENTS } from '../../events/eventBus.js';
import { generateOrderAccessToken, verifyOrderAccessToken } from '../../sockets/socketServer.js';
import type { IOrderItem } from './orders.interface.js';

const VALID_STATUSES = ['pending', 'confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery', 'completed', 'cancelled'] as const;
const VALID_PAYMENTS = ['pending', 'authorized', 'paid', 'failed', 'refunded', 'awaiting_verification'] as const;

export interface OrderAccessContext {
  user?: { id?: string; _id?: string; role?: string; email?: string; phone?: string };
  guestId?: string;
  phone?: string;
  trackingToken?: string;
}

function normalizePhoneTail(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function authorizeOrderAccess(orderDoc: any, ctx?: OrderAccessContext): void {
  if (!ctx) return;

  const role = String(ctx.user?.role || '').toUpperCase();
  if (['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role)) {
    return;
  }

  const orderNumber = String(orderDoc?.orderNumber || '');
  if (ctx.trackingToken && orderNumber && verifyOrderAccessToken(orderNumber, ctx.trackingToken)) {
    return;
  }

  if (ctx.guestId && orderDoc?.guestId && ctx.guestId === orderDoc.guestId) {
    return;
  }

  const suppliedPhone = normalizePhoneTail(ctx.phone || ctx.user?.phone);
  const orderPhone = normalizePhoneTail(orderDoc?.customerPhone);
  if (suppliedPhone && suppliedPhone.length >= 8 && orderPhone && suppliedPhone === orderPhone) {
    return;
  }

  throw new AppError(
    'Order verification required. Provide your guest session, order tracking token, or matching customer phone number.',
    403
  );
}

function sanitizePaymentForClient(p: any, includeInternal = false) {
  if (!p) return null;
  const { _id, __v: _v, idempotencyKey: _ik, upiVerifiedBy, collectedBy, ...rest } = p;
  return {
    ...rest,
    id: _id ? String(_id) : rest.id,
    ...(includeInternal && upiVerifiedBy !== undefined ? { upiVerifiedBy } : {}),
    ...(includeInternal && collectedBy !== undefined ? { collectedBy } : {}),
  };
}

function sanitizeInvoiceForClient(inv: any) {
  if (!inv) return null;
  const { _id, __v: _v, ...rest } = inv;
  return {
    ...rest,
    id: _id ? String(_id) : rest.id,
    items: Array.isArray(rest.items)
      ? rest.items.map(({ _id: _itemId, ...item }: any) => item)
      : [],
  };
}

export const ordersService = {
  /**
   * Format order document for clean API response
   */
  formatOrder(doc: any, includeStaffMeta = true) {
    const id = doc?._id ? doc._id.toString() : (doc?.id || '');
    return {
      id,
      orderNumber: doc?.orderNumber || '',
      customerName: doc?.customerName || '',
      customerPhone: doc?.customerPhone || '',
      customerEmail: doc?.customerEmail || undefined,
      deliveryAddress: doc?.deliveryAddress || '',
      fulfillmentType: doc?.fulfillmentType || 'delivery',
      items: (doc?.items || []).map((item: any) => ({
        dishId: item?.dishId ? item.dishId.toString() : '',
        name: item?.name || '',
        price: item?.price ?? 0,
        quantity: item?.quantity ?? 1,
        total: item?.total ?? 0,
        totalInPaise: item?.totalInPaise,
        image: item?.image || '/uploads/menu/default-dish.webp',
      })),
      subtotal: doc?.subtotal ?? 0,
      subtotalInPaise: doc?.subtotalInPaise,
      taxAmount: doc?.taxAmount ?? 0,
      taxInPaise: doc?.taxInPaise,
      deliveryCharge: doc?.deliveryCharge ?? 0,
      deliveryInPaise: doc?.deliveryInPaise,
      discountAmount: doc?.discountAmount ?? 0,
      discountInPaise: doc?.discountInPaise,
      grandTotal: doc?.grandTotal ?? 0,
      grandTotalInPaise: doc?.grandTotalInPaise,
      paymentMethod: doc?.paymentMethod || 'cod',
      paymentStatus: doc?.paymentStatus || 'pending',
      orderStatus: doc?.orderStatus || 'pending',
      ...(doc?.cancellationReason ? { cancellationReason: doc.cancellationReason } : {}),
      ...(doc?.cancelledAt
        ? {
            cancelledAt: !isNaN(new Date(doc.cancelledAt).getTime())
              ? new Date(doc.cancelledAt).toISOString()
              : String(doc.cancelledAt),
          }
        : {}),
      ...(includeStaffMeta && doc?.cancelledBy ? { cancelledBy: doc.cancelledBy } : {}),
      notes: doc?.notes || '',
      statusHistory: (doc?.statusHistory || []).map((sh: any) => ({
        status: sh?.status || '',
        timestamp: sh?.timestamp || new Date(),
        ...(includeStaffMeta ? { actor: sh?.actor || 'System' } : {}),
        note: sh?.note || '',
      })),
      invoiceNumber: doc?.invoiceNumber || '',
      createdAt: doc?.createdAt || new Date(),
      updatedAt: doc?.updatedAt || new Date(),
    };
  },

  /**
   * Helper to lookup order document by MongoDB ObjectId or orderNumber
   */
  async findOrderDoc(idOrNumber: string, lean = false) {
    if (mongoose.Types.ObjectId.isValid(idOrNumber)) {
      const q = Order.findById(idOrNumber);
      const byId = lean ? await q.lean() : await q;
      if (byId) return byId;
    }
    const clean = idOrNumber.trim();
    const q = Order.findOne({
      $or: [
        { orderNumber: clean },
        { invoiceNumber: clean },
      ],
    });
    return lean ? q.lean() : q;
  },

  /**
   * Shared idempotent replay response builder for duplicate checkout retries (ownership verified)
   */
  async buildIdempotentReplayResponse(orderDoc: any, ctx?: OrderAccessContext) {
    authorizeOrderAccess(orderDoc, ctx);
    const state = db.getState();
    const isStaff = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(ctx?.user?.role || '').toUpperCase()
    );
    const formattedExisting = this.formatOrder(orderDoc, isStaff);
    let mongoInvoice: any = null;
    let mongoPayment: any = null;

    if (mongoose.connection.readyState === 1) {
      [mongoInvoice, mongoPayment] = await Promise.all([
        InvoiceModel.findOne({
          $or: [{ orderId: formattedExisting.id }, { orderNumber: formattedExisting.orderNumber }],
        }).lean(),
        PaymentModel.findOne({
          $or: [{ orderId: formattedExisting.id }, { orderNumber: formattedExisting.orderNumber }],
        }).lean(),
      ]);
    }

    const replayQr =
      formattedExisting.paymentMethod === 'upi'
        ? {
            provider: 'upi_qr',
            upiId: paymentConfig.upiId,
            merchantName: paymentConfig.merchantName,
            amount: formattedExisting.grandTotal,
            amountInPaise: formattedExisting.grandTotalInPaise,
            currency: 'INR',
            orderNumber: formattedExisting.orderNumber,
            qrUri: buildUpiQrUri(formattedExisting.orderNumber, formattedExisting.grandTotal),
          }
        : undefined;

    const rawInvoice = mongoInvoice || state.invoices.find((i) => i.orderId === formattedExisting.id) || null;
    const rawPayment = mongoPayment || state.payments.find((p) => p.orderId === formattedExisting.id) || null;

    return {
      order: formattedExisting,
      invoice: sanitizeInvoiceForClient(rawInvoice),
      payment: sanitizePaymentForClient(rawPayment, isStaff),
      qrPayment: replayQr,
      trackingToken: generateOrderAccessToken(formattedExisting.orderNumber),
      isIdempotentReplay: true,
    };
  },

  /**
   * 1. Place New Order (Direct MongoDB Atlas insertion with real-time dish price verification)
   */
  async createOrder(data: any, ctx?: OrderAccessContext) {
    const {
      customerName,
      customerPhone,
      customerEmail,
      deliveryAddress,
      deliveryLocation,
      customerLat,
      customerLng,
      fulfillmentType = 'delivery',
      items,
      paymentMethod = 'upi',
      notes,
      idempotencyKey,
    } = data;

    if (!customerName || !customerPhone || !items || !Array.isArray(items) || items.length === 0) {
      throw new AppError('Customer name, phone number, and at least one dining item are required.', 400);
    }

    const normalizedFulfillment = ['dine-in', 'pickup', 'delivery'].includes(String(fulfillmentType).toLowerCase())
      ? (String(fulfillmentType).toLowerCase() as 'dine-in' | 'pickup' | 'delivery')
      : 'delivery';

    if (normalizedFulfillment === 'delivery' && (!deliveryAddress || !String(deliveryAddress).trim())) {
      throw new AppError('Delivery address is required for home delivery orders.', 400);
    }

    const rawMethod = String(paymentMethod || 'upi').trim().toLowerCase();
    if (rawMethod === 'online' || rawMethod === 'razorpay') {
      throw new AppError(
        'Online gateway payments have been removed. Please use UPI QR payment or Cash on Delivery (COD).',
        400
      );
    }
    const normalizedPaymentMethod: 'upi' | 'cod' =
      rawMethod === 'qr' || rawMethod === 'upi_qr' || rawMethod === 'upi'
        ? 'upi'
        : rawMethod === 'cod'
        ? 'cod'
        : (() => {
            throw new AppError("Invalid payment method. Supported methods are 'upi' (QR) or 'cod'.", 400);
          })();

    const state = db.getState();

    // 1. Idempotency Check: Prevent duplicate orders on network retries (verify caller owns replayed order)
    const normalizedIdempotencyKey = idempotencyKey ? String(idempotencyKey).trim() : undefined;
    const replayCtx: OrderAccessContext = {
      user: ctx?.user,
      guestId: ctx?.guestId,
      phone: ctx?.phone || customerPhone,
      trackingToken: ctx?.trackingToken,
    };
    if (normalizedIdempotencyKey) {
      if (mongoose.connection.readyState === 1) {
        try {
          const mongoExisting = await Order.findOne({ idempotencyKey: normalizedIdempotencyKey }).lean();
          if (mongoExisting) {
            return this.buildIdempotentReplayResponse(mongoExisting, replayCtx);
          }
        } catch {}
      } else {
        const existingOrder = state.orders.find((o) => o.idempotencyKey === normalizedIdempotencyKey);
        if (existingOrder) {
          return this.buildIdempotentReplayResponse(existingOrder, replayCtx);
        }
      }
    }

    const [liveSettings, taxConfig] = await Promise.all([
      restaurantService.getInfo(),
      taxService.getConfig(),
    ]);

    if (!liveSettings.orderAcceptanceEnabled) {
      throw new AppError('We are currently not accepting new online orders. Please call our front desk directly.', 403);
    }

    const closureCheck = restaurantService.isClosedForScheduledDate(liveSettings);
    if (closureCheck.closed) {
      throw new AppError(closureCheck.message, 403);
    }

    // 2. Strict Menu Verification & Integer Paise Snapshot
    const verifiedItems: IOrderItem[] = [];
    let calculatedSubtotalPaise = 0;
    let taxableItemsSubtotalPaise = 0;

    // High-performance batch dish lookup: resolves entire order tray in a single MongoDB query
    const rawItemIds = items.map((i: any) => String(i.dishId || i.id || '').trim()).filter(Boolean);
    const validObjectIds = rawItemIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const nonObjectIds = rawItemIds.filter((id) => !mongoose.Types.ObjectId.isValid(id));

    let dishesFromDb: any[] = [];
    if (mongoose.connection.readyState === 1 && rawItemIds.length > 0) {
      try {
        dishesFromDb = await MenuItem.find({
          $or: [
            ...(validObjectIds.length > 0 ? [{ _id: { $in: validObjectIds } }] : []),
            ...(nonObjectIds.length > 0
              ? [
                  { slug: { $in: nonObjectIds } },
                  { name: { $in: nonObjectIds.map((n) => new RegExp(`^${escapeRegex(n)}$`, 'i')) } },
                ]
              : []),
          ],
        })
          .select('name slug price fullPrice halfPrice isMrp available image')
          .lean();
      } catch (err: any) {
        logger.warn(`[Orders] Batch dish query failed, falling back to per-item lookup: ${err?.message}`);
      }
    }

    const dishMap = new Map<string, any>();
    for (const d of dishesFromDb) {
      if (d._id) dishMap.set(d._id.toString(), d);
      if (d.slug) dishMap.set(d.slug.toLowerCase(), d);
      if (d.name) dishMap.set(d.name.toLowerCase(), d);
    }

    for (const requestedItem of items) {
      const itemId = String(requestedItem.dishId || requestedItem.id || '').trim();
      if (!itemId) {
        throw new AppError('Invalid dish ID in order items.', 400);
      }

      let dish = dishMap.get(itemId) || dishMap.get(itemId.toLowerCase());

      if (!dish && mongoose.connection.readyState !== 1) {
        dish = (state.dishes || []).find((d: any) => d.id === itemId || d.name.toLowerCase() === itemId.toLowerCase());
      }

      if (!dish) {
        throw new AppError(`Dish with identifier '${itemId}' not found in active restaurant menu.`, 400);
      }
      if (!dish.available) {
        throw new AppError(`'${dish.name}' is currently sold out and unavailable. Please update your tray.`, 400);
      }

      const rawQty = requestedItem.quantity !== undefined ? Number(requestedItem.quantity) : 1;
      if (!Number.isFinite(rawQty) || rawQty < 1 || rawQty > 99) {
        throw new AppError(`Invalid quantity for '${dish.name}'. Quantity must be between 1 and 99.`, 400);
      }
      const qty = Math.floor(rawQty);
      const requestedPortion =
        requestedItem.portion === 'half'
          ? 'half'
          : requestedItem.portion === 'full'
            ? 'full'
            : requestedItem.portion === 'base'
              ? 'base'
              : undefined;
      let resolvedUnitPrice = dish.price ?? dish.fullPrice ?? dish.halfPrice ?? 0;
      let resolvedItemName = dish.name;

      if (
        (requestedPortion === 'half' ||
          (!requestedPortion && Number(requestedItem.price) === Number(dish.halfPrice))) &&
        typeof dish.halfPrice === 'number' &&
        dish.halfPrice >= 0
      ) {
        resolvedUnitPrice = dish.halfPrice;
        resolvedItemName = `${dish.name} (Half Plate)`;
      } else if (
        requestedPortion === 'full' ||
        (!requestedPortion &&
          typeof dish.fullPrice === 'number' &&
          dish.fullPrice >= 0 &&
          Number(requestedItem.price) === Number(dish.fullPrice) &&
          dish.fullPrice !== dish.price)
      ) {
        resolvedUnitPrice =
          typeof dish.fullPrice === 'number' && dish.fullPrice >= 0
            ? dish.fullPrice
            : dish.price ?? dish.halfPrice ?? 0;
        if (
          (typeof dish.halfPrice === 'number' && dish.halfPrice >= 0) ||
          (typeof dish.price === 'number' && dish.price !== resolvedUnitPrice)
        ) {
          resolvedItemName = `${dish.name} (Full Plate)`;
        }
      }

      const priceInPaise = Math.round(resolvedUnitPrice * 100);
      const itemTotalPaise = priceInPaise * qty;
      calculatedSubtotalPaise += itemTotalPaise;
      if (!dish.isMrp) {
        taxableItemsSubtotalPaise += itemTotalPaise;
      }

      verifiedItems.push({
        dishId: dish._id ? dish._id.toString() : dish.id,
        name: resolvedItemName,
        price: resolvedUnitPrice,
        priceInPaise,
        quantity: qty,
        total: itemTotalPaise / 100,
        totalInPaise: itemTotalPaise,
        image: dish.image || '/uploads/menu/default-dish.webp',
      });
    }

    const calculatedSubtotal = calculatedSubtotalPaise / 100;
    const minOrderVal = Number(liveSettings.minOrderValue ?? 0);

    if (normalizedFulfillment === 'delivery' && calculatedSubtotal < minOrderVal) {
      throw new AppError(
        `Minimum order value for home delivery is ₹${minOrderVal}. Your current subtotal is ₹${calculatedSubtotal}.`,
        400
      );
    }

    // 3. Integer Arithmetic for Financial Integrity (paise)
    const taxRatePercent = Number(taxConfig?.totalTaxPercent ?? liveSettings.taxRatePercent ?? 5);
    const resolvedLat = deliveryLocation?.lat ?? customerLat;
    const resolvedLng = deliveryLocation?.lng ?? customerLng;
    let deliveryInPaise = 0;
    let computedDistanceKm: number | undefined;
    if (normalizedFulfillment === 'delivery') {
      const freeRadiusKm = Math.max(0, Number(liveSettings.freeDeliveryRadiusKm ?? 2));
      const extraKmCharge = Math.max(0, Number(liveSettings.extraKmDeliveryCharge ?? 10));
      const roadMultiplier = Number(liveSettings.roadDistanceMultiplier ?? 1.25);
      let effectiveLat = resolvedLat;
      let effectiveLng = resolvedLng;

      if (!isValidCoordinates(effectiveLat, effectiveLng)) {
        const pinMatch = String(deliveryAddress || '').match(/\b(\d{6})\b/);
        const geo = await geocodeAddress(deliveryAddress, pinMatch?.[1]);
        if (geo) {
          effectiveLat = geo.lat;
          effectiveLng = geo.lng;
        }
      }

      if (isValidCoordinates(effectiveLat, effectiveLng)) {
        computedDistanceKm = calculateRoadDistanceKm(
          Number(effectiveLat),
          Number(effectiveLng),
          undefined,
          undefined,
          roadMultiplier
        );
        const feeResult = calculateDeliveryFeeByDistance(computedDistanceKm, freeRadiusKm, extraKmCharge);
        deliveryInPaise = Math.round(feeResult.deliveryFee * 100);
      } else {
        deliveryInPaise = Math.round((Number(liveSettings.deliveryFee) || 0) * 100);
      }
    }
    const deliveryCharge = deliveryInPaise / 100;

    const discountInPaise = 0;
    const discountAmount = 0;

    const taxableSubtotalPaise = Math.max(0, taxableItemsSubtotalPaise - discountInPaise);
    const taxInPaise = Math.round((taxableSubtotalPaise * taxRatePercent) / 100);
    const taxAmount = taxInPaise / 100;

    const grandTotalPaise = Math.max(0, calculatedSubtotalPaise - discountInPaise + taxInPaise + deliveryInPaise);
    const grandTotal = grandTotalPaise / 100;

    const isMongoConnected = mongoose.connection.readyState === 1;

    // Auto-generate unique order number atomically via MongoDB Counter collection (or in-memory fallback)
    const currentYear = new Date().getFullYear();
    const shortYear = String(currentYear).slice(-2);
    const sequence = isMongoConnected
      ? await Counter.getNextSequence(`order_number_hst_${shortYear}`, 1)
      : 1 + (db.getState().orders.length || 0);
    const paddedSequence = String(sequence).padStart(3, '0');
    const orderNumber = `HST-${shortYear}-${paddedSequence}`;
    const invoiceNumber = `HST-INV-${paddedSequence}`;
    const now = new Date();
    const initialPaymentStatus = 'pending' as const;
    const guestId = ctx?.guestId || (data.guestId ? String(data.guestId) : undefined);

    const transactionReference =
      normalizedPaymentMethod === 'upi' ? generateUniqueUpiTransactionRef(orderNumber) : undefined;
    const qrUri =
      normalizedPaymentMethod === 'upi'
        ? buildUpiQrUri(orderNumber, grandTotal, transactionReference)
        : undefined;
    const qrPayment =
      normalizedPaymentMethod === 'upi' && qrUri
        ? {
            provider: 'DIRECT_UPI',
            upiId: paymentConfig.upiId,
            payeeName: paymentConfig.payeeName,
            merchantName: paymentConfig.merchantName,
            amount: grandTotal,
            amountInPaise: grandTotalPaise,
            currency: 'INR',
            orderNumber,
            transactionReference,
            upiUri: qrUri,
            qrUri,
            qrString: qrUri,
          }
        : undefined;

    const orderPayload = {
      orderNumber,
      idempotencyKey: normalizedIdempotencyKey,
      guestId,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      customerEmail: customerEmail ? customerEmail.trim().toLowerCase() : undefined,
      deliveryAddress: deliveryAddress
        ? deliveryAddress.trim()
        : normalizedFulfillment === 'dine-in'
        ? 'Dine-In Table'
        : 'Pickup Counter',
      fulfillmentType: normalizedFulfillment,
      items: verifiedItems,
      subtotal: calculatedSubtotal,
      subtotalInPaise: calculatedSubtotalPaise,
      taxAmount,
      taxInPaise,
      deliveryCharge,
      deliveryInPaise,
      discountAmount,
      discountInPaise,
      grandTotal,
      grandTotalInPaise: grandTotalPaise,
      paymentMethod: normalizedPaymentMethod,
      paymentStatus: initialPaymentStatus,
      orderStatus: 'pending' as const,
      notes: notes ? String(notes).trim() : '',
      statusHistory: [
        {
          status: 'pending',
          timestamp: now,
          actor: 'Customer Order Portal',
          note: `Order placed via ${normalizedFulfillment.toUpperCase()} with payment method ${normalizedPaymentMethod.toUpperCase()}`,
        },
      ],
      invoiceNumber,
    };

    // 1. Persist directly in MongoDB Atlas (or construct in-memory record if DB is disconnected)
    let formattedOrder: any;
    if (isMongoConnected) {
      let createdOrder: any;
      try {
        createdOrder = await Order.create(orderPayload);
      } catch (err: any) {
        if (err?.code === 11000 && normalizedIdempotencyKey) {
          const racedExisting = await Order.findOne({ idempotencyKey: normalizedIdempotencyKey }).lean();
          if (racedExisting) {
            return this.buildIdempotentReplayResponse(racedExisting, replayCtx);
          }
        }
        throw err;
      }
      formattedOrder = this.formatOrder((createdOrder as any).toJSON());
    } else {
      formattedOrder = this.formatOrder({
        id: 'ord_' + Date.now(),
        ...orderPayload,
        statusHistory: orderPayload.statusHistory.map((sh) => ({
          ...sh,
          timestamp: sh.timestamp.toISOString(),
        })),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
    }

    const trackingToken = generateOrderAccessToken(orderNumber);

    // 2. Synchronize customer profile directly in MongoDB Atlas Customer collection
    customersService
      .recordOrderForCustomer({
        name: formattedOrder.customerName,
        phone: formattedOrder.customerPhone,
        email: formattedOrder.customerEmail,
        address: formattedOrder.deliveryAddress,
        orderTotal: grandTotal,
      })
      .catch(() => {});

    // 3. Persist Invoice and Payment records directly in MongoDB Atlas
    if (isMongoConnected) {
      await Promise.allSettled([
        InvoiceModel.create({
          invoiceNumber,
          orderId: formattedOrder.id,
          orderNumber,
          customerName: formattedOrder.customerName,
          customerPhone: formattedOrder.customerPhone,
          customerAddress: formattedOrder.deliveryAddress,
          items: verifiedItems,
          subtotal: calculatedSubtotal,
          taxAmount,
          deliveryCharge,
          discountAmount,
          grandTotal,
          paymentMethod: formattedOrder.paymentMethod,
          paymentStatus: initialPaymentStatus,
          issuedAt: now,
        }),
        PaymentModel.create({
          paymentReference: `PAY_${orderNumber}`,
          transactionReference,
          orderId: formattedOrder.id,
          orderNumber,
          amount: grandTotal,
          amountInPaise: grandTotalPaise,
          paymentMethod: formattedOrder.paymentMethod,
          provider: normalizedPaymentMethod === 'upi' ? 'DIRECT_UPI' : 'CASH',
          upiId: normalizedPaymentMethod === 'upi' ? paymentConfig.upiId : undefined,
          paymentStatus: initialPaymentStatus,
          transactionDate: now,
          idempotencyKey: normalizedIdempotencyKey,
          qrUri,
        }),
      ]);
    }

    // 4. Keep in-memory store synchronized for legacy modules
    const newInvoice: Invoice = {
      id: 'inv_' + Date.now(),
      invoiceNumber,
      orderId: formattedOrder.id,
      orderNumber,
      customerName: formattedOrder.customerName,
      customerPhone: formattedOrder.customerPhone,
      customerAddress: formattedOrder.deliveryAddress,
      items: verifiedItems,
      subtotal: calculatedSubtotal,
      taxAmount,
      deliveryCharge,
      discountAmount,
      grandTotal,
      paymentMethod: formattedOrder.paymentMethod,
      paymentStatus: initialPaymentStatus,
      issuedAt: now.toISOString(),
    };

    const newPayment: Payment = {
      id: 'pay_' + Date.now(),
      paymentReference: `PAY_${orderNumber}`,
      transactionReference,
      orderId: formattedOrder.id,
      orderNumber,
      amount: grandTotal,
      amountInPaise: grandTotalPaise,
      paymentMethod: formattedOrder.paymentMethod,
      provider: normalizedPaymentMethod === 'upi' ? 'DIRECT_UPI' : 'CASH',
      upiId: normalizedPaymentMethod === 'upi' ? paymentConfig.upiId : undefined,
      paymentStatus: initialPaymentStatus,
      transactionDate: now.toISOString(),
      idempotencyKey: normalizedIdempotencyKey,
      qrUri,
    };

    db.updateState((s) => {
      s.orders.unshift({ ...formattedOrder, guestId } as any);
      s.invoices.unshift(newInvoice);
      s.payments.unshift(newPayment);
    });

    db.logAudit('ORDER_PLACED', 'Customer', `Order ${orderNumber} placed for ₹${grandTotal} by ${customerName}`);

    // 5. Send confirmation email to customer ONLY for food orders when customerEmail is present
    if (formattedOrder.customerEmail) {
      emailService
        .sendOrderConfirmationEmail({
          to: formattedOrder.customerEmail,
          customerName: formattedOrder.customerName,
          orderNumber: formattedOrder.orderNumber,
          invoiceNumber: formattedOrder.invoiceNumber,
          fulfillmentType: formattedOrder.fulfillmentType,
          paymentMethod: formattedOrder.paymentMethod,
          paymentStatus: formattedOrder.paymentStatus,
          items: formattedOrder.items.map((item: any) => ({
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            total: item.total,
          })),
          subtotal: formattedOrder.subtotal,
          taxAmount: formattedOrder.taxAmount,
          deliveryCharge: formattedOrder.deliveryCharge,
          discountAmount: formattedOrder.discountAmount,
          grandTotal: formattedOrder.grandTotal,
          deliveryAddress: formattedOrder.deliveryAddress,
          upiUri: qrUri,
        })
        .catch((err: any) => logger.warn(`[Orders] Customer confirmation email failed: ${err?.message}`));
    }

    // Emit domain event for order creation
    eventBus.emitEvent(DOMAIN_EVENTS.ORDER_CREATED, {
      order: formattedOrder,
      invoice: newInvoice,
      payment: newPayment,
    });

    return { order: formattedOrder, invoice: newInvoice, payment: newPayment, qrPayment, trackingToken };
  },

  /**
   * 2. Get Admin Orders (Optimized lean query with filtering, search & pagination)
   */
  async getAdminOrders(query: any) {
    const {
      search,
      orderStatus,
      paymentStatus,
      fulfillmentType,
      startDate,
      endDate,
      page = '1',
      limit = '20',
    } = query;

    const filter: any = {};

    if (search && String(search).trim()) {
      const q = escapeRegex(String(search).trim());
      filter.$or = [
        { orderNumber: { $regex: q, $options: 'i' } },
        { customerName: { $regex: q, $options: 'i' } },
        { customerPhone: { $regex: q, $options: 'i' } },
        { invoiceNumber: { $regex: q, $options: 'i' } },
      ];
    }

    if (orderStatus && orderStatus !== 'all') {
      const statuses = String(orderStatus)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (statuses.length > 1) {
        filter.orderStatus = { $in: statuses };
      } else if (statuses.length === 1) {
        filter.orderStatus = statuses[0];
      }
    }

    if (paymentStatus && paymentStatus !== 'all') {
      filter.paymentStatus = paymentStatus;
    }

    if (fulfillmentType && fulfillmentType !== 'all') {
      filter.fulfillmentType = fulfillmentType;
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        const start = new Date(String(startDate));
        if (!isNaN(start.getTime())) filter.createdAt.$gte = start;
      }
      if (endDate) {
        const end = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999Z`);
        if (!isNaN(end.getTime())) filter.createdAt.$lte = end;
      }
      if (Object.keys(filter.createdAt).length === 0) delete filter.createdAt;
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const [total, orders] = await Promise.all([
      Object.keys(filter).length === 0
        ? Order.estimatedDocumentCount()
        : Order.countDocuments(filter),
      Order.find(filter)
        .select('-guestId -idempotencyKey -__v')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    return {
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      orders: orders.map((o) => this.formatOrder(o)),
    };
  },

  /**
   * 3. Get Single Order Details (with payment & invoice synchronization)
   */
  async getOrderDetails(id: string, ctx?: OrderAccessContext) {
    const orderDoc = await this.findOrderDoc(id, true);
    if (!orderDoc) {
      throw new AppError('Order not found.', 404);
    }

    authorizeOrderAccess(orderDoc, ctx);

    const isStaff = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(ctx?.user?.role || '').toUpperCase()
    );
    const formattedOrder = this.formatOrder(orderDoc, isStaff);
    const state = db.getState();

    let payment: any = null;
    let invoice: any = null;
    let queriedMongo = false;

    if (mongoose.connection.readyState === 1) {
      try {
        const [atlasPayment, atlasInvoice] = await Promise.all([
          PaymentModel.findOne({
            $or: [{ orderId: formattedOrder.id }, { orderNumber: formattedOrder.orderNumber }],
          }).lean(),
          InvoiceModel.findOne({
            $or: [{ orderId: formattedOrder.id }, { orderNumber: formattedOrder.orderNumber }],
          }).lean(),
        ]);
        payment = atlasPayment;
        invoice = atlasInvoice;
        queriedMongo = true;
      } catch {}
    }

    if (!queriedMongo) {
      payment = state.payments.find((p) => p.orderId === formattedOrder.id || p.orderNumber === formattedOrder.orderNumber) || null;
      invoice = state.invoices.find((i) => i.orderId === formattedOrder.id || i.orderNumber === formattedOrder.orderNumber) || null;
    }

    return {
      order: formattedOrder,
      payment: sanitizePaymentForClient(payment, isStaff),
      invoice: sanitizeInvoiceForClient(invoice),
    };
  },

  /**
   * 4. Update Order Status
   */
  async updateOrderStatus(orderId: string, status: string, note?: string, actor = 'Staff') {
    if (!status || !VALID_STATUSES.includes(status as any)) {
      throw new AppError(`Invalid order status. Allowed values: ${VALID_STATUSES.join(', ')}`, 400);
    }

    const orderDoc = await this.findOrderDoc(orderId);
    if (!orderDoc) {
      throw new AppError('Order not found.', 404);
    }
    if (orderDoc.orderStatus === 'cancelled') {
      throw new AppError('Cannot update status of an already cancelled order.', 400);
    }
    if (orderDoc.orderStatus === 'completed') {
      throw new AppError('Cannot update status of an already completed order.', 400);
    }

    // Strict lifecycle guard: block skipping straight from pending to out_for_delivery
    const allowedTransitions: Record<string, string[]> = {
      pending: ['confirmed', 'cancelled'],
      confirmed: ['preparing', 'ready_for_pickup', 'out_for_delivery', 'cancelled'],
      preparing: ['ready_for_pickup', 'out_for_delivery', 'cancelled'],
      ready_for_pickup: ['out_for_delivery', 'completed', 'cancelled'],
      out_for_delivery: ['completed', 'cancelled'],
    };
    const allowedNext = allowedTransitions[orderDoc.orderStatus] || [];
    if (status !== orderDoc.orderStatus && !allowedNext.includes(status)) {
      throw new AppError(
        `Invalid transition from "${orderDoc.orderStatus}" to "${status}". Confirm the order first.`,
        400
      );
    }

    // Require an assigned delivery rider before dispatching a delivery order
    if (orderDoc.fulfillmentType === 'delivery' && status === 'out_for_delivery') {
      let assignment: any = null;
      if (mongoose.connection.readyState === 1) {
        assignment = await DeliveryAssignment.findOne({ orderNumber: orderDoc.orderNumber }).lean();
      }
      if (!assignment?.riderName?.trim() || !assignment?.riderPhone?.trim()) {
        throw new AppError('Please assign a delivery rider before dispatching this order.', 400);
      }
    }

    const now = new Date();
    const newStatusEntry = {
      status,
      timestamp: now,
      actor,
      note: note ? String(note).trim() : `Status changed to ${status.toUpperCase()}`,
    };

    const updated = await Order.findByIdAndUpdate(
      orderDoc._id,
      {
        $set: { orderStatus: status },
        $push: { statusHistory: newStatusEntry },
      },
      { new: true }
    ).lean();

    if (!updated) {
      throw new AppError('Order update failed.', 500);
    }

    const formatted = this.formatOrder(updated);

    // Sync in-memory store
    db.updateState((s) => {
      const target = s.orders.find((o) => o.id === formatted.id || o.orderNumber === formatted.orderNumber);
      if (target) {
        target.orderStatus = status as any;
        target.updatedAt = now.toISOString();
        target.statusHistory.push(newStatusEntry as any);
      }
    });

    db.logAudit('ORDER_STATUS_CHANGED', actor, `Order ${formatted.orderNumber} status changed to ${status}`);

    eventBus.emitEvent(DOMAIN_EVENTS.ORDER_STATUS_CHANGED, {
      order: updated,
      previousStatus: orderDoc.orderStatus,
      newStatus: status,
      actor,
    });

    return formatted;
  },

  async handlePaymentPaidEvent(payload: { payment: Payment; actor?: string; gatewayTxn?: string }) {
    const { payment, actor = 'Payment Gateway' } = payload;
    const orderDoc = await this.findOrderDoc(payment.orderId || payment.orderNumber);
    if (!orderDoc) return null;

    const now = new Date();
    const previousStatus = orderDoc.orderStatus;
    const nextStatus = orderDoc.orderStatus === 'pending' ? 'confirmed' : orderDoc.orderStatus;
    const updated = await Order.findByIdAndUpdate(
      orderDoc._id,
      {
        $set: {
          paymentStatus: 'paid',
          orderStatus: nextStatus,
          updatedAt: now,
        },
        $push: {
          statusHistory: {
            status: nextStatus,
            timestamp: now,
            actor,
            note: `Payment of ₹${payment.amount} verified and captured. Order confirmed and sent to kitchen.`,
          },
        },
      },
      { new: true }
    ).lean();
    if (!updated) return null;

    const formatted = this.formatOrder(updated);
    db.updateState((s) => {
      const target = s.orders.find((o) => o.id === formatted.id || o.orderNumber === formatted.orderNumber);
      if (target) {
        target.paymentStatus = 'paid';
        target.orderStatus = nextStatus as any;
        target.updatedAt = now.toISOString();
        target.statusHistory.push({
          status: nextStatus,
          timestamp: now.toISOString(),
          actor,
          note: `Payment of ₹${payment.amount} verified and captured. Order confirmed and sent to kitchen.`,
        });
        const invoice = s.invoices.find((i) => i.orderId === target.id);
        if (invoice) invoice.paymentStatus = 'paid';
      }
    });
    eventBus.emitEvent(DOMAIN_EVENTS.ORDER_STATUS_CHANGED, {
      order: updated,
      previousStatus,
      newStatus: nextStatus,
      actor,
    });
    return formatted;
  },

  /**
   * Cancel an order while preserving MongoDB and legacy in-memory state
   */
  async cancelOrder(orderId: string, reason: string, actor = 'Customer', isCustomer = true, ctx?: OrderAccessContext) {
    const orderDoc = await this.findOrderDoc(orderId);
    if (!orderDoc) {
      throw new AppError('Order not found.', 404);
    }
    if (isCustomer) {
      authorizeOrderAccess(orderDoc, ctx);
    }
    if (orderDoc.orderStatus === 'cancelled') {
      throw new AppError('This order is already cancelled.', 400);
    }
    if (orderDoc.orderStatus === 'completed') {
      throw new AppError('Delivered or completed orders cannot be cancelled.', 400);
    }
    if (isCustomer && ['preparing', 'ready_for_pickup', 'out_for_delivery'].includes(orderDoc.orderStatus)) {
      throw new AppError(
        'Cancellation unavailable. Kitchen has already started preparing your food. Please contact front desk.',
        400
      );
    }

    const now = new Date();
    const cancellationEntry = {
      status: 'cancelled',
      timestamp: now,
      actor,
      note: `Order cancelled. Reason: ${reason}`,
    };
    const updated = await Order.findByIdAndUpdate(
      orderDoc._id,
      {
        $set: {
          orderStatus: 'cancelled',
          cancellationReason: reason,
          cancelledAt: now,
          cancelledBy: actor,
        },
        $push: { statusHistory: cancellationEntry },
      },
      { new: true }
    ).lean();
    if (!updated) {
      throw new AppError('Order cancellation failed.', 500);
    }

    const formatted = this.formatOrder(updated);
    db.updateState((s) => {
      const target = s.orders.find((o) => o.id === formatted.id || o.orderNumber === formatted.orderNumber);
      if (target) {
        target.orderStatus = 'cancelled';
        target.cancellationReason = reason;
        target.cancelledAt = now.toISOString();
        target.cancelledBy = actor;
        target.updatedAt = now.toISOString();
        target.statusHistory.push(cancellationEntry as any);
      }
    });
    db.logAudit('ORDER_CANCELLED', actor, `Order ${formatted.orderNumber} cancelled. Reason: ${reason}`);
    eventBus.emitEvent(DOMAIN_EVENTS.ORDER_CANCELLED, {
      order: updated,
      actor,
      reason,
    });
    return formatted;
  },

  /**
   * 5. Update Order Payment Status
   */
  async updateOrderPayment(orderId: string, paymentStatus: string, collectedBy?: string, actor = 'Staff') {
    if (!paymentStatus || !VALID_PAYMENTS.includes(paymentStatus as any)) {
      throw new AppError(`Invalid payment status. Allowed values: ${VALID_PAYMENTS.join(', ')}`, 400);
    }

    const orderDoc = await this.findOrderDoc(orderId);
    if (!orderDoc) {
      throw new AppError('Order not found.', 404);
    }

    const previousPaymentStatus = orderDoc.paymentStatus;
    const updated = await Order.findByIdAndUpdate(
      orderDoc._id,
      {
        $set: { paymentStatus },
      },
      { new: true }
    ).lean();

    if (!updated) {
      throw new AppError('Order payment update failed.', 500);
    }

    const formatted = this.formatOrder(updated);

    let updatedPaymentDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      const paymentUpdateFields: Record<string, any> = { paymentStatus };
      if (collectedBy) paymentUpdateFields.collectedBy = collectedBy;

      const [mongoPay] = await Promise.all([
        PaymentModel.findOneAndUpdate(
          { $or: [{ orderId: formatted.id }, { orderNumber: formatted.orderNumber }] },
          { $set: paymentUpdateFields },
          { new: true }
        ).lean(),
        InvoiceModel.findOneAndUpdate(
          { $or: [{ orderId: formatted.id }, { orderNumber: formatted.orderNumber }] },
          { $set: { paymentStatus } }
        ),
      ]);
      if (mongoPay) {
        updatedPaymentDoc = { ...mongoPay, id: mongoPay._id ? mongoPay._id.toString() : (mongoPay as any).id };
      }
    }

    // Sync in-memory state
    db.updateState((s) => {
      const target = s.orders.find((o) => o.id === formatted.id || o.orderNumber === formatted.orderNumber);
      if (target) {
        target.paymentStatus = paymentStatus as any;
        target.updatedAt = new Date().toISOString();

        const payment = s.payments.find((p) => p.orderId === target.id || p.orderNumber === target.orderNumber);
        if (payment) {
          payment.paymentStatus = paymentStatus as any;
          if (collectedBy) payment.collectedBy = collectedBy;
        }
        const invoice = s.invoices.find((i) => i.orderId === target.id || i.orderNumber === target.orderNumber);
        if (invoice) {
          invoice.paymentStatus = paymentStatus as any;
        }
      }
    });

    if (previousPaymentStatus !== 'paid' && paymentStatus === 'paid' && updatedPaymentDoc) {
      eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_PAID, {
        payment: updatedPaymentDoc,
        actor,
      });
    }

    db.logAudit('PAYMENT_STATUS_CHANGED', actor, `Order ${formatted.orderNumber} payment marked as ${paymentStatus}`);
    return formatted;
  },

  /**
   * 6. Track Order (Public customer lookup by order number)
   */
  async trackOrder(orderNumber: string, ctx?: OrderAccessContext) {
    const orderDoc = await this.findOrderDoc(orderNumber, true);
    if (!orderDoc) {
      throw new AppError(`No order found matching '${orderNumber}'.`, 404);
    }
    authorizeOrderAccess(orderDoc, ctx);
    const isStaff = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(ctx?.user?.role || '').toUpperCase()
    );
    return this.formatOrder(orderDoc, isStaff);
  },
};
