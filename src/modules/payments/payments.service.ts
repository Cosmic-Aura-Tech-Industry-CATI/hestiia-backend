import mongoose from 'mongoose';
import { db, Payment as PaymentModel, Order, Invoice } from '../../shared/config/db.js';
import type { Payment } from '../../shared/config/store.js';
import { AppError } from '../../shared/utils/appError.js';
import { escapeRegex } from '../../shared/utils/index.js';
import { buildDirectUpiUri, generateUniqueUpiTransactionRef } from '../../shared/utils/upi.js';
import { paymentConfig } from '../../config/payment.js';
import { eventBus, DOMAIN_EVENTS } from '../../events/eventBus.js';
import { logger } from '../../config/logger.js';
import { verifyOrderAccessToken } from '../../sockets/socketServer.js';

export function buildUpiQrUri(orderNumber: string, amountRupees: number, transactionReference?: string): string {
  return buildDirectUpiUri({
    orderNumber,
    amountRupees,
    transactionReference: transactionReference || orderNumber,
  });
}

async function findOrderDocForPayment(orderIdOrNumber: string): Promise<any | null> {
  const clean = String(orderIdOrNumber || '').trim();
  if (!clean) return null;

  if (mongoose.connection.readyState === 1) {
    try {
      const queryOr: any[] = [{ orderNumber: clean }];
      if (mongoose.Types.ObjectId.isValid(clean)) {
        queryOr.unshift({ _id: clean });
      }
      const order = await Order.findOne({ $or: queryOr }).lean();
      if (order) {
        return { ...order, id: order._id ? order._id.toString() : (order as any).id };
      }
    } catch (err: any) {
      logger.warn(`[Payment] Atlas order lookup failed: ${err?.message}`);
    }
  }

  return db.getState().orders.find((o) => o.id === clean || o.orderNumber === clean) || null;
}

async function findPaymentRecord(criteria: {
  paymentId?: string;
  orderId?: string;
  orderNumber?: string;
}): Promise<any | null> {
  const { paymentId, orderId, orderNumber } = criteria;

  if (mongoose.connection.readyState === 1) {
    const queryOr: any[] = [];
    if (paymentId) {
      if (mongoose.Types.ObjectId.isValid(paymentId)) {
        queryOr.push({ _id: paymentId });
      }
      queryOr.push({ paymentReference: paymentId });
    }
    if (orderId) {
      queryOr.push({ orderId });
      queryOr.push({ orderNumber: orderId });
    }
    if (orderNumber) {
      queryOr.push({ orderNumber });
    }

    if (queryOr.length > 0) {
      const dbPayment = await PaymentModel.findOne({ $or: queryOr }).lean();
      if (dbPayment) {
        return { ...dbPayment, id: dbPayment._id ? dbPayment._id.toString() : dbPayment.id };
      }
    }
  }

  return (
    db
      .getState()
      .payments.find(
        (p) =>
          (paymentId && (p.id === paymentId || p.paymentReference === paymentId)) ||
          (orderId && (p.orderId === orderId || p.orderNumber === orderId)) ||
          (orderNumber && p.orderNumber === orderNumber)
      ) || null
  );
}

function authorizeOrderForPayment(
  order: any,
  ctx?: { user?: any; guestId?: string; phone?: string; trackingToken?: string }
) {
  if (ctx?.user) return;
  if (ctx?.trackingToken && verifyOrderAccessToken(order.orderNumber, ctx.trackingToken)) return;
  if (ctx?.guestId && order.guestId && ctx.guestId === order.guestId) return;
  if (ctx?.phone && order.customerPhone) {
    const inputDigits = String(ctx.phone).replace(/\D/g, '');
    const orderDigits = String(order.customerPhone).replace(/\D/g, '');
    if (inputDigits.length >= 8 && orderDigits.endsWith(inputDigits.slice(-10))) return;
  }
  throw new AppError('Unauthorized: Valid customer phone, session, or tracking token is required for this order payment.', 403);
}

export const paymentsService = {
  async getPayments(query: any) {
    const { search, paymentStatus, paymentMethod, page = '1', limit = '20' } = query;
    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));

    if (mongoose.connection.readyState === 1) {
      const filter: any = {};
      if (search && String(search).trim()) {
        const q = escapeRegex(String(search).trim());
        filter.$or = [
          { paymentReference: { $regex: q, $options: 'i' } },
          { orderNumber: { $regex: q, $options: 'i' } },
          { upiUtr: { $regex: q, $options: 'i' } },
        ];
      }
      if (paymentStatus && paymentStatus !== 'all') {
        filter.paymentStatus = paymentStatus;
      }
      if (paymentMethod && paymentMethod !== 'all') {
        filter.paymentMethod = paymentMethod;
      }

      const [total, payments] = await Promise.all([
        PaymentModel.countDocuments(filter),
        PaymentModel.find(filter)
          .sort({ transactionDate: -1, createdAt: -1 })
          .skip((pageNum - 1) * limitNum)
          .limit(limitNum)
          .lean(),
      ]);

      return {
        total,
        page: pageNum,
        totalPages: Math.ceil(total / limitNum) || 1,
        payments: payments.map((p: any) => ({ ...p, id: p._id ? p._id.toString() : p.id })),
      };
    }

    // Offline fallback
    let payments = [...db.getState().payments];

    if (search) {
      const q = String(search).toLowerCase();
      payments = payments.filter(
        (p) =>
          p.paymentReference.toLowerCase().includes(q) ||
          p.orderNumber.toLowerCase().includes(q) ||
          (p.upiUtr && p.upiUtr.toLowerCase().includes(q))
      );
    }

    if (paymentStatus && paymentStatus !== 'all') {
      payments = payments.filter((p) => p.paymentStatus === paymentStatus);
    }

    if (paymentMethod && paymentMethod !== 'all') {
      payments = payments.filter((p) => p.paymentMethod === paymentMethod);
    }

    payments.sort((a, b) => new Date(b.transactionDate).getTime() - new Date(a.transactionDate).getTime());

    const startIndex = (pageNum - 1) * limitNum;
    const paginated = payments.slice(startIndex, startIndex + limitNum);

    return {
      total: payments.length,
      page: pageNum,
      totalPages: Math.ceil(payments.length / limitNum) || 1,
      payments: paginated,
    };
  },

  /**
   * Generate UPI QR Payment details & deep-link URI for an order (Razorpay removed; QR only)
   */
  async generateQrPayment(
    payload: { orderId: string; phone?: string; trackingToken?: string },
    authCtx?: { user?: any; guestId?: string }
  ) {
    const { orderId, phone, trackingToken } = payload;
    if (!orderId) {
      throw new AppError('orderId or orderNumber is required to generate UPI QR.', 400);
    }

    const order = await findOrderDocForPayment(orderId);
    if (!order) {
      throw new AppError('Order not found for QR payment initialization.', 404);
    }

    authorizeOrderForPayment(order, {
      user: authCtx?.user,
      guestId: authCtx?.guestId,
      phone,
      trackingToken,
    });

    if (order.paymentStatus === 'paid') {
      throw new AppError('This order has already been paid in full.', 400);
    }

    if (order.orderStatus === 'cancelled') {
      throw new AppError('Cannot initiate QR payment for a cancelled order.', 400);
    }

    const amountInPaise = order.grandTotalInPaise || Math.round(order.grandTotal * 100);
    const transactionReference = generateUniqueUpiTransactionRef(order.orderNumber);
    const qrUri = buildDirectUpiUri({
      amountRupees: order.grandTotal,
      orderNumber: order.orderNumber,
      transactionReference,
    });
    const paymentReference = `PAY_${order.orderNumber}`;

    if (mongoose.connection.readyState === 1) {
      const updatedDoc = await PaymentModel.findOneAndUpdate(
        {
          $or: [{ orderId: order.id }, { orderNumber: order.orderNumber }],
          paymentStatus: { $nin: ['paid', 'refunded'] },
        },
        {
          $set: {
            paymentReference,
            orderId: order.id,
            orderNumber: order.orderNumber,
            amount: order.grandTotal,
            amountInPaise,
            paymentMethod: 'upi',
            provider: 'DIRECT_UPI',
            upiId: paymentConfig.upiId,
            transactionReference,
            paymentStatus: 'pending',
            qrUri,
            transactionDate: new Date(),
          },
        },
        { upsert: true, new: true }
      );
      if (!updatedDoc) {
        throw new AppError('This order has already been paid or cannot initiate UPI payment.', 400);
      }
    }

    db.updateState((s) => {
      let payment = s.payments.find((p) => p.orderId === order.id || p.orderNumber === order.orderNumber);
      if (payment) {
        if (payment.paymentStatus === 'paid') {
          throw new AppError('This order has already been paid in full.', 400);
        }
        payment.paymentMethod = 'upi';
        payment.provider = 'DIRECT_UPI';
        payment.upiId = paymentConfig.upiId;
        payment.transactionReference = transactionReference;
        payment.paymentStatus = 'pending';
        payment.qrUri = qrUri;
        payment.amount = order.grandTotal;
        payment.amountInPaise = amountInPaise;
      } else {
        s.payments.unshift({
          id: 'pay_' + Date.now(),
          paymentReference,
          transactionReference,
          orderId: order.id,
          orderNumber: order.orderNumber,
          amount: order.grandTotal,
          amountInPaise,
          paymentMethod: 'upi',
          provider: 'DIRECT_UPI',
          upiId: paymentConfig.upiId,
          paymentStatus: 'pending',
          transactionDate: new Date().toISOString(),
          qrUri,
        });
      }
    });

    const result = {
      provider: 'DIRECT_UPI' as const,
      upiId: paymentConfig.upiId,
      payeeName: paymentConfig.payeeName,
      merchantName: paymentConfig.merchantName,
      amount: order.grandTotal,
      amountInPaise,
      currency: 'INR',
      orderId: order.id,
      orderNumber: order.orderNumber,
      transactionReference,
      paymentReference,
      paymentStatus: 'pending' as const,
      upiUri: qrUri,
      upiLink: qrUri,
      qrUri,
      qrString: qrUri,
      qrUrl: qrUri,
    };

    eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_INTENT_CREATED, {
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount: order.grandTotal,
      provider: 'DIRECT_UPI',
    });

    return result;
  },

  /**
   * Fetch live payment & order status for an order (verifies customer/admin authorization)
   */
  async getOrderPaymentStatus(
    orderIdOrNumber: string,
    authCtx?: { user?: any; guestId?: string; phone?: string; trackingToken?: string }
  ) {
    const order = await findOrderDocForPayment(orderIdOrNumber);
    if (!order) {
      throw new AppError('Order not found.', 404);
    }

    authorizeOrderForPayment(order, authCtx);

    const payment = await findPaymentRecord({ orderId: order.id, orderNumber: order.orderNumber });
    const effectivePaymentStatus = payment?.paymentStatus || order.paymentStatus || 'pending';

    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentStatus: effectivePaymentStatus,
      paymentMethod: payment?.paymentMethod || order.paymentMethod || 'upi',
      provider: payment?.provider || 'DIRECT_UPI',
      amount: order.grandTotal,
      currency: 'INR',
      transactionReference: payment?.transactionReference || payment?.paymentReference || null,
      upiUri:
        effectivePaymentStatus !== 'paid' && order.orderStatus !== 'cancelled'
          ? payment?.qrUri || null
          : null,
      verifiedAt: payment?.verifiedAt || payment?.upiVerifiedAt || null,
      paymentNotes: payment?.paymentNotes || null,
      updatedAt: payment?.updatedAt || order.updatedAt,
    };
  },

  /**
   * Customer submits UPI Transaction Reference (UTR) after scanning merchant QR
   */
  async submitManualUpiReference(
    payload: {
      orderId?: string;
      orderNumber?: string;
      upiUtr: string;
      phone?: string;
      trackingToken?: string;
    },
    authCtx?: { user?: any; guestId?: string }
  ) {
    const { orderId, orderNumber, upiUtr, phone, trackingToken } = payload;
    const lookupKey = orderNumber || orderId || '';
    const cleanUtr = String(upiUtr || '').trim();

    if (!lookupKey) {
      throw new AppError('orderId or orderNumber is required.', 400);
    }

    if (!/^[a-zA-Z0-9]{8,25}$/.test(cleanUtr)) {
      throw new AppError('A valid 8-25 character alphanumeric UPI Transaction Reference / UTR number is required.', 400);
    }

    const order = await findOrderDocForPayment(lookupKey);
    if (!order) {
      throw new AppError('Order not found for UPI submission.', 404);
    }

    authorizeOrderForPayment(order, {
      user: authCtx?.user,
      guestId: authCtx?.guestId,
      phone,
      trackingToken,
    });

    if (order.paymentStatus === 'paid') {
      throw new AppError('This order has already been paid.', 400);
    }
    if (order.orderStatus === 'cancelled') {
      throw new AppError('Cannot submit payment for a cancelled order.', 400);
    }

    // Prevent duplicate UTR reuse across MongoDB and in-memory state
    if (mongoose.connection.readyState === 1) {
      const duplicateMongo = await PaymentModel.findOne({
        upiUtr: cleanUtr,
        orderNumber: { $ne: order.orderNumber },
        paymentStatus: { $in: ['paid', 'awaiting_verification'] },
      }).lean();
      if (duplicateMongo) {
        throw new AppError('This UPI UTR reference has already been claimed by another transaction.', 409);
      }
    } else {
      const duplicateMem = db
        .getState()
        .payments.find(
          (p) =>
            p.upiUtr === cleanUtr &&
            p.orderNumber !== order.orderNumber &&
            (p.paymentStatus === 'paid' || p.paymentStatus === 'awaiting_verification')
        );
      if (duplicateMem) {
        throw new AppError('This UPI UTR reference has already been claimed by another transaction.', 409);
      }
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    let updatedPayment: any = null;

    if (mongoose.connection.readyState === 1) {
      const dbPayment = await PaymentModel.findOneAndUpdate(
        {
          $or: [{ orderId: order.id }, { orderNumber: order.orderNumber }],
        },
        {
          $set: {
            paymentReference: `PAY_${order.orderNumber}`,
            orderId: order.id,
            orderNumber: order.orderNumber,
            amount: order.grandTotal,
            amountInPaise: order.grandTotalInPaise || Math.round(order.grandTotal * 100),
            paymentMethod: 'upi',
            paymentStatus: 'awaiting_verification',
            upiUtr: cleanUtr,
            upiSubmittedAt: nowDate,
          },
        },
        { upsert: true, new: true }
      ).lean();

      if (dbPayment) {
        updatedPayment = { ...dbPayment, id: dbPayment._id ? dbPayment._id.toString() : dbPayment.id };
      }

      await Order.findByIdAndUpdate(order._id || order.id, {
        $set: { paymentMethod: 'upi', paymentStatus: 'awaiting_verification' },
        $push: {
          statusHistory: {
            status: order.orderStatus || 'pending',
            timestamp: nowDate,
            actor: 'Customer',
            note: `Submitted UPI QR UTR: ${cleanUtr}. Awaiting cashier/admin verification.`,
          },
        },
      });
    }

    db.updateState((s) => {
      let memPayment = s.payments.find((p) => p.orderId === order.id || p.orderNumber === order.orderNumber);
      if (memPayment) {
        memPayment.paymentMethod = 'upi';
        memPayment.paymentStatus = 'awaiting_verification';
        memPayment.upiUtr = cleanUtr;
        memPayment.upiSubmittedAt = nowIso;
        if (!updatedPayment) updatedPayment = { ...memPayment };
      } else {
        const createdMem: Payment = {
          id: updatedPayment?.id || 'pay_' + Date.now(),
          paymentReference: `PAY_${order.orderNumber}`,
          orderId: order.id,
          orderNumber: order.orderNumber,
          amount: order.grandTotal,
          amountInPaise: order.grandTotalInPaise || Math.round(order.grandTotal * 100),
          paymentMethod: 'upi',
          paymentStatus: 'awaiting_verification',
          transactionDate: nowIso,
          upiUtr: cleanUtr,
          upiSubmittedAt: nowIso,
        };
        s.payments.unshift(createdMem);
        if (!updatedPayment) updatedPayment = { ...createdMem };
      }

      const memOrder = s.orders.find((o) => o.id === order.id || o.orderNumber === order.orderNumber);
      if (memOrder) {
        memOrder.paymentMethod = 'upi';
        memOrder.paymentStatus = 'awaiting_verification';
        memOrder.statusHistory.push({
          status: memOrder.orderStatus,
          timestamp: nowIso,
          actor: 'Customer',
          note: `Submitted UPI QR UTR: ${cleanUtr}. Awaiting cashier/admin verification.`,
        });
      }
    });

    if (!updatedPayment) {
      throw new AppError('Payment record not found for UPI submission.', 404);
    }

    db.logAudit('UPI_UTR_SUBMITTED', 'Customer', `Order ${order.orderNumber} submitted UPI UTR ${cleanUtr}`);

    eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_UPI_SUBMITTED, {
      payment: updatedPayment,
      upiUtr: cleanUtr,
    });

    const {
      idempotencyKey: _ik,
      upiVerifiedBy: _uv,
      collectedBy: _cb,
      __v: _v,
      _id,
      ...safePayment
    } = updatedPayment || {};
    return {
      ...safePayment,
      id: _id ? String(_id) : safePayment?.id,
    };
  },

  /**
   * Admin verifies (approves or rejects) manual UPI QR UTR payment
   */
  async verifyManualUpi(
    payload: {
      paymentId?: string;
      orderId?: string;
      orderNumber?: string;
      approved?: boolean;
      status?: 'paid' | 'failed';
      reason?: string;
      bankTransactionRef?: string;
      upiUtr?: string;
      paymentNotes?: string;
    },
    actor = 'Admin'
  ) {
    const { paymentId, orderId, orderNumber, reason, bankTransactionRef, upiUtr, paymentNotes } = payload;
    const approved =
      typeof payload.approved === 'boolean'
        ? payload.approved
        : payload.status === 'paid'
        ? true
        : payload.status === 'failed'
        ? false
        : undefined;

    if (typeof approved !== 'boolean') {
      throw new AppError("Boolean field 'approved' (or status 'paid'/'failed') is required.", 400);
    }

    const existingPayment = await findPaymentRecord({ paymentId, orderId, orderNumber });
    if (!existingPayment) {
      throw new AppError('Payment record not found.', 404);
    }

    if (existingPayment.paymentStatus === 'paid') {
      throw new AppError('This UPI payment is already verified and paid.', 400);
    }
    if (existingPayment.paymentStatus === 'refunded') {
      throw new AppError('Cannot verify a refunded payment.', 400);
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const newStatus = approved ? 'paid' : 'failed';
    const cleanBankRef = typeof bankTransactionRef === 'string' && bankTransactionRef.trim() ? bankTransactionRef.trim() : undefined;
    const cleanUtr = typeof upiUtr === 'string' && upiUtr.trim() ? upiUtr.trim() : cleanBankRef;
    const cleanNotes =
      typeof paymentNotes === 'string' && paymentNotes.trim()
        ? paymentNotes.trim()
        : !approved && reason
        ? String(reason).trim()
        : undefined;

    const updateSet: Record<string, any> = {
      paymentStatus: newStatus,
      upiVerifiedAt: nowDate,
      upiVerifiedBy: actor,
      verifiedAt: nowDate,
      verifiedBy: actor,
    };
    if (cleanBankRef) updateSet.bankTransactionRef = cleanBankRef;
    if (cleanUtr && !existingPayment.upiUtr) updateSet.upiUtr = cleanUtr;
    if (cleanNotes) updateSet.paymentNotes = cleanNotes;

    let resultPayment: any = {
      ...existingPayment,
      ...updateSet,
      upiVerifiedAt: nowIso,
      verifiedAt: nowIso,
    };

    if (mongoose.connection.readyState === 1) {
      const dbUpdated = await PaymentModel.findOneAndUpdate(
        {
          _id: existingPayment._id || existingPayment.id,
          paymentStatus: { $nin: ['paid', 'refunded'] },
        },
        { $set: updateSet },
        { new: true }
      ).lean();

      if (!dbUpdated) {
        throw new AppError('Payment has already been verified or cannot be modified.', 409);
      }

      resultPayment = { ...dbUpdated, id: dbUpdated._id ? dbUpdated._id.toString() : dbUpdated.id };

      if (approved) {
        await Order.findOneAndUpdate(
          { orderNumber: existingPayment.orderNumber, paymentStatus: { $ne: 'paid' } },
          {
            $set: {
              paymentStatus: 'paid',
              orderStatus: 'confirmed',
            },
            $push: {
              statusHistory: {
                status: 'confirmed',
                timestamp: nowDate,
                actor: `Admin Verification (${actor})`,
                note: cleanBankRef
                  ? `Direct UPI payment verified against bank ref ${cleanBankRef}.`
                  : 'Direct UPI payment verified against merchant bank records.',
              },
            },
          }
        );
      } else {
        await Order.findOneAndUpdate(
          { orderNumber: existingPayment.orderNumber },
          {
            $set: { paymentStatus: 'failed' },
            $push: {
              statusHistory: {
                status: 'pending',
                timestamp: nowDate,
                actor,
                note: `UPI verification rejected: ${reason || cleanNotes || 'Transaction not reflected in bank account'}.`,
              },
            },
          }
        );
      }

      await Invoice.findOneAndUpdate(
        { orderNumber: existingPayment.orderNumber },
        { $set: { paymentStatus: newStatus } }
      );
    }

    db.updateState((s) => {
      const memPay = s.payments.find(
        (p) => p.id === existingPayment.id || p.orderNumber === existingPayment.orderNumber
      );
      if (memPay) {
        memPay.paymentStatus = newStatus;
        memPay.upiVerifiedAt = nowIso;
        memPay.upiVerifiedBy = actor;
        memPay.verifiedAt = nowIso;
        memPay.verifiedBy = actor;
        if (cleanBankRef) memPay.bankTransactionRef = cleanBankRef;
        if (cleanUtr && !memPay.upiUtr) memPay.upiUtr = cleanUtr;
        if (cleanNotes) memPay.paymentNotes = cleanNotes;
      }

      const memOrder = s.orders.find((o) => o.orderNumber === existingPayment.orderNumber);
      if (memOrder) {
        if (approved) {
          memOrder.paymentStatus = 'paid';
          if (memOrder.orderStatus === 'pending') {
            memOrder.orderStatus = 'confirmed';
          }
          memOrder.statusHistory.push({
            status: memOrder.orderStatus,
            timestamp: nowIso,
            actor: `Admin Verification (${actor})`,
            note: cleanBankRef
              ? `Direct UPI payment verified against bank ref ${cleanBankRef}.`
              : 'Direct UPI payment verified against merchant bank records.',
          });
        } else {
          memOrder.paymentStatus = 'failed';
          memOrder.statusHistory.push({
            status: memOrder.orderStatus,
            timestamp: nowIso,
            actor,
            note: `UPI verification rejected: ${reason || cleanNotes || 'Transaction not reflected in bank account'}.`,
          });
        }
      }

      const memInv = s.invoices.find((i) => i.orderNumber === existingPayment.orderNumber);
      if (memInv) {
        memInv.paymentStatus = newStatus;
      }
    });

    if (approved) {
      db.logAudit('UPI_VERIFIED_SUCCESS', actor, `UPI payment verified for order ${resultPayment.orderNumber}`);
      eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_PAID, {
        payment: resultPayment,
        actor: `Admin Verification (${actor})`,
      });
    } else {
      db.logAudit('UPI_VERIFIED_REJECTED', actor, `UPI payment rejected for order ${resultPayment.orderNumber}`);
      eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_FAILED, {
        payment: resultPayment,
        actor: `Admin Verification (${actor})`,
        reason,
      });
    }

    return resultPayment;
  },

  /**
   * Process refund (Admin only; strictly validates amount against paid total)
   */
  async processRefund(
    payload: { paymentId?: string; orderId?: string; refundAmount?: number; reason?: string },
    actor = 'Admin'
  ) {
    const { paymentId, orderId, refundAmount, reason } = payload;
    const existingPayment = await findPaymentRecord({ paymentId, orderId });
    if (!existingPayment) {
      return null;
    }

    if (existingPayment.paymentStatus !== 'paid') {
      throw new AppError('Only paid transactions are eligible for refund.', 400);
    }

    const effectiveRefundAmount = refundAmount !== undefined ? Number(refundAmount) : existingPayment.amount;
    if (!Number.isFinite(effectiveRefundAmount) || effectiveRefundAmount <= 0) {
      throw new AppError('Refund amount must be greater than zero.', 400);
    }
    if (effectiveRefundAmount > existingPayment.amount) {
      throw new AppError(
        `Refund amount (₹${effectiveRefundAmount}) cannot exceed paid amount (₹${existingPayment.amount}).`,
        400
      );
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const refundRef = `RFD_${Date.now()}`;
    const refundReasonText = reason || 'Order cancelled';

    let refundedPayment: any = {
      ...existingPayment,
      paymentStatus: 'refunded',
      refundReference: refundRef,
      refundAmount: effectiveRefundAmount,
      refundReason: refundReasonText,
      refundedAt: nowIso,
    };

    if (mongoose.connection.readyState === 1) {
      const dbUpdated = await PaymentModel.findOneAndUpdate(
        { _id: existingPayment._id || existingPayment.id },
        {
          $set: {
            paymentStatus: 'refunded',
            refundReference: refundRef,
            refundAmount: effectiveRefundAmount,
            refundReason: refundReasonText,
            refundedAt: nowDate,
          },
        },
        { new: true }
      ).lean();

      if (dbUpdated) {
        refundedPayment = { ...dbUpdated, id: dbUpdated._id ? dbUpdated._id.toString() : dbUpdated.id };
      }

      await Promise.all([
        Order.findOneAndUpdate(
          { orderNumber: existingPayment.orderNumber },
          { $set: { paymentStatus: 'refunded' } }
        ),
        Invoice.findOneAndUpdate(
          { orderNumber: existingPayment.orderNumber },
          { $set: { paymentStatus: 'refunded' } }
        ),
      ]);
    }

    db.updateState((s) => {
      const memPay = s.payments.find(
        (p) => p.id === existingPayment.id || p.orderNumber === existingPayment.orderNumber
      );
      if (memPay) {
        memPay.paymentStatus = 'refunded';
        memPay.refundReference = refundRef;
        memPay.refundAmount = effectiveRefundAmount;
        memPay.refundReason = refundReasonText;
        memPay.refundedAt = nowIso;
      }

      const memOrder = s.orders.find((o) => o.orderNumber === existingPayment.orderNumber);
      if (memOrder) memOrder.paymentStatus = 'refunded';

      const memInv = s.invoices.find((i) => i.orderNumber === existingPayment.orderNumber);
      if (memInv) memInv.paymentStatus = 'refunded';
    });

    db.logAudit(
      'PAYMENT_REFUNDED',
      actor,
      `Refund of ₹${effectiveRefundAmount} processed for order ${refundedPayment.orderNumber}`
    );

    eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_REFUNDED, {
      payment: refundedPayment,
      actor,
      reason: refundReasonText,
    });

    return refundedPayment;
  },

  /**
   * Record payment collection (counter cash / QR desk confirmation) directly in MongoDB + store
   */
  async recordCollection(
    payload: { paymentId?: string; orderNumber?: string; collectedBy?: string },
    actor = 'Admin'
  ) {
    const { paymentId, orderNumber, collectedBy } = payload;
    const existingPayment = await findPaymentRecord({ paymentId, orderNumber });
    if (!existingPayment) {
      throw new AppError('Payment record not found.', 404);
    }
    if (existingPayment.paymentStatus === 'paid') {
      throw new AppError('Payment has already been marked as paid.', 400);
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const collector = collectedBy || actor;
    let updatedPayment: any = {
      ...existingPayment,
      paymentStatus: 'paid',
      collectedBy: collector,
      transactionDate: nowIso,
    };

    if (mongoose.connection.readyState === 1) {
      const dbUpdated = await PaymentModel.findOneAndUpdate(
        { _id: existingPayment._id || existingPayment.id },
        {
          $set: {
            paymentStatus: 'paid',
            collectedBy: collector,
            transactionDate: nowDate,
          },
        },
        { new: true }
      ).lean();

      if (dbUpdated) {
        updatedPayment = { ...dbUpdated, id: dbUpdated._id ? dbUpdated._id.toString() : dbUpdated.id };
      }

      await Invoice.findOneAndUpdate(
        { orderNumber: existingPayment.orderNumber },
        { $set: { paymentStatus: 'paid' } }
      );
    }

    db.updateState((s) => {
      const memPay = s.payments.find(
        (p) => p.id === existingPayment.id || p.orderNumber === existingPayment.orderNumber
      );
      if (memPay) {
        memPay.paymentStatus = 'paid';
        memPay.collectedBy = collector;
        memPay.transactionDate = nowIso;
      }

      const memInv = s.invoices.find((i) => i.orderNumber === existingPayment.orderNumber);
      if (memInv) memInv.paymentStatus = 'paid';
    });

    db.logAudit('PAYMENT_COLLECTED', actor, `Payment for order ${updatedPayment.orderNumber} marked as collected`);

    eventBus.emitEvent(DOMAIN_EVENTS.PAYMENT_PAID, {
      payment: updatedPayment,
      actor: collector,
    });

    return updatedPayment;
  },

  async getReconciliationReport() {
    if (mongoose.connection.readyState === 1) {
      const [orderSummary, paymentGroups, discrepancyFacet] = await Promise.all([
        Order.aggregate([
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              totalOrderValue: { $sum: { $ifNull: ['$grandTotal', 0] } },
            },
          },
        ]),
        PaymentModel.aggregate([
          {
            $group: {
              _id: { status: '$paymentStatus', method: '$paymentMethod' },
              count: { $sum: 1 },
              amount: { $sum: { $ifNull: ['$amount', 0] } },
              refundAmount: { $sum: { $ifNull: ['$refundAmount', '$amount'] } },
            },
          },
        ]),
        Order.aggregate([
          {
            $lookup: {
              from: PaymentModel.collection.name,
              localField: 'orderNumber',
              foreignField: 'orderNumber',
              as: 'payDocs',
            },
          },
          { $addFields: { payDoc: { $arrayElemAt: ['$payDocs', 0] } } },
          {
            $match: {
              $or: [
                { payDoc: null },
                { paymentStatus: 'paid', 'payDoc.paymentStatus': { $ne: 'paid' } },
                {
                  $expr: {
                    $gt: [
                      { $abs: { $subtract: [{ $ifNull: ['$grandTotal', 0] }, { $ifNull: ['$payDoc.amount', 0] }] } },
                      0.01,
                    ],
                  },
                },
              ],
            },
          },
          { $sort: { createdAt: -1 } },
          {
            $facet: {
              totalCount: [{ $count: 'count' }],
              items: [
                { $limit: 500 },
                {
                  $project: {
                    _id: 0,
                    orderNumber: 1,
                    orderAmount: '$grandTotal',
                    orderPaymentStatus: '$paymentStatus',
                    paymentAmount: '$payDoc.amount',
                    paymentStatus: '$payDoc.paymentStatus',
                    hasPayment: { $ne: [{ $ifNull: ['$payDoc', null] }, null] },
                  },
                },
              ],
            },
          },
        ]),
      ]);

      let totalPaidAmount = 0;
      let upiVerifiedCount = 0;
      let upiVerifiedAmount = 0;
      let codCollectedCount = 0;
      let codCollectedAmount = 0;
      let pendingUpiVerificationCount = 0;
      let refundedCount = 0;
      let totalRefundedAmount = 0;

      for (const grp of paymentGroups) {
        const status = grp?._id?.status;
        const method = grp?._id?.method;
        const count = grp?.count || 0;
        const amount = grp?.amount || 0;
        if (status === 'paid') {
          totalPaidAmount += amount;
          if (method === 'upi' || method === 'qr') {
            upiVerifiedCount += count;
            upiVerifiedAmount += amount;
          } else if (method === 'cod') {
            codCollectedCount += count;
            codCollectedAmount += amount;
          }
        } else if (status === 'awaiting_verification') {
          pendingUpiVerificationCount += count;
        } else if (status === 'refunded') {
          refundedCount += count;
          totalRefundedAmount += grp?.refundAmount || 0;
        }
      }

      const rawItems = discrepancyFacet?.[0]?.items || [];
      const discrepancies = rawItems.map((row: any) => {
        if (!row.hasPayment) {
          return {
            orderNumber: row.orderNumber,
            issue: 'Missing payment record',
            orderAmount: row.orderAmount,
          };
        }
        if (row.orderPaymentStatus === 'paid' && row.paymentStatus !== 'paid') {
          return {
            orderNumber: row.orderNumber,
            issue: `Status mismatch: Order is '${row.orderPaymentStatus}' but Payment is '${row.paymentStatus}'`,
            orderAmount: row.orderAmount,
            paymentAmount: row.paymentAmount,
          };
        }
        return {
          orderNumber: row.orderNumber,
          issue: `Amount discrepancy: Order ₹${row.orderAmount} != Payment ₹${row.paymentAmount}`,
          orderAmount: row.orderAmount,
          paymentAmount: row.paymentAmount,
        };
      });

      const discrepancyCount = discrepancyFacet?.[0]?.totalCount?.[0]?.count ?? discrepancies.length;

      return {
        totalOrders: orderSummary?.[0]?.totalOrders || 0,
        totalOrderValue: orderSummary?.[0]?.totalOrderValue || 0,
        totalPaidAmount,
        upiVerifiedCount,
        upiVerifiedAmount,
        codCollectedCount,
        codCollectedAmount,
        pendingUpiVerificationCount,
        refundedCount,
        totalRefundedAmount,
        discrepancyCount,
        discrepancies,
        generatedAt: new Date().toISOString(),
      };
    }

    const state = db.getState();
    const orders = state.orders;
    const payments = state.payments;

    const totalOrders = orders.length;
    const totalOrderValue = orders.reduce((sum, o) => sum + (o.grandTotal || 0), 0);

    const paidPayments = payments.filter((p) => p.paymentStatus === 'paid');
    const totalPaidAmount = paidPayments.reduce((sum, p) => sum + (p.amount || 0), 0);

    const upiVerified = paidPayments.filter((p) => p.paymentMethod === 'upi' || p.paymentMethod === 'qr');
    const codCollected = paidPayments.filter((p) => p.paymentMethod === 'cod');

    const pendingUpi = payments.filter((p) => p.paymentStatus === 'awaiting_verification');
    const refundedPayments = payments.filter((p) => p.paymentStatus === 'refunded');
    const totalRefundedAmount = refundedPayments.reduce((sum, p) => sum + (p.refundAmount || p.amount || 0), 0);

    const paymentByOrderMap = new Map<string, any>();
    for (const p of payments) {
      if (p.orderId) paymentByOrderMap.set(String(p.orderId), p);
      if (p.orderNumber) paymentByOrderMap.set(p.orderNumber, p);
    }

    const discrepancies: any[] = [];
    for (const order of orders) {
      const payment = paymentByOrderMap.get(String(order.id)) || paymentByOrderMap.get(order.orderNumber);
      if (!payment) {
        discrepancies.push({
          orderNumber: order.orderNumber,
          issue: 'Missing payment record',
          orderAmount: order.grandTotal,
        });
      } else if (order.paymentStatus === 'paid' && payment.paymentStatus !== 'paid') {
        discrepancies.push({
          orderNumber: order.orderNumber,
          issue: `Status mismatch: Order is '${order.paymentStatus}' but Payment is '${payment.paymentStatus}'`,
          orderAmount: order.grandTotal,
          paymentAmount: payment.amount,
        });
      } else if (Math.abs((order.grandTotal || 0) - (payment.amount || 0)) > 0.01) {
        discrepancies.push({
          orderNumber: order.orderNumber,
          issue: `Amount discrepancy: Order ₹${order.grandTotal} != Payment ₹${payment.amount}`,
          orderAmount: order.grandTotal,
          paymentAmount: payment.amount,
        });
      }
    }

    return {
      totalOrders,
      totalOrderValue,
      totalPaidAmount,
      upiVerifiedCount: upiVerified.length,
      upiVerifiedAmount: upiVerified.reduce((sum, p) => sum + (p.amount || 0), 0),
      codCollectedCount: codCollected.length,
      codCollectedAmount: codCollected.reduce((sum, p) => sum + (p.amount || 0), 0),
      pendingUpiVerificationCount: pendingUpi.length,
      refundedCount: refundedPayments.length,
      totalRefundedAmount,
      discrepancyCount: discrepancies.length,
      discrepancies,
      generatedAt: new Date().toISOString(),
    };
  },
};
