import mongoose from 'mongoose';
import { db } from '../../shared/config/db.js';
import { Order } from '../orders/order.model.js';
import { restaurantService } from '../restaurant/restaurant.service.js';
import { Invoice } from './invoice.model.js';
import { AppError } from '../../shared/utils/appError.js';
import { escapeRegex } from '../../shared/utils/index.js';
import { verifyOrderAccessToken } from '../../sockets/socketServer.js';

export interface InvoiceAccessContext {
  user?: { role?: string; phone?: string };
  guestId?: string;
  phone?: string;
  trackingToken?: string;
}

function normalizePhoneTail(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

async function authorizeInvoiceAccess(invoice: any, ctx?: InvoiceAccessContext): Promise<void> {
  if (!ctx) return;

  const role = String(ctx.user?.role || '').toUpperCase();
  if (['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role)) {
    return;
  }

  const orderNumber = String(invoice.orderNumber || '');
  if (ctx.trackingToken && orderNumber && verifyOrderAccessToken(orderNumber, ctx.trackingToken)) {
    return;
  }

  const suppliedPhone = normalizePhoneTail(ctx.phone || ctx.user?.phone);
  const invoicePhone = normalizePhoneTail(invoice.customerPhone);
  if (suppliedPhone && suppliedPhone.length >= 8 && invoicePhone && suppliedPhone === invoicePhone) {
    return;
  }

  if (ctx.guestId && orderNumber) {
    if (mongoose.connection.readyState === 1) {
      const linkedOrder = await Order.findOne({
        $or: [{ orderNumber }, ...(invoice.orderId && mongoose.Types.ObjectId.isValid(invoice.orderId) ? [{ _id: invoice.orderId }] : [])],
      })
        .select('guestId')
        .lean();
      if (linkedOrder && (linkedOrder as any).guestId === ctx.guestId) {
        return;
      }
    } else {
      const memOrder = db.getState().orders.find((o) => o.orderNumber === orderNumber || o.id === invoice.orderId);
      if (memOrder && memOrder.guestId === ctx.guestId) {
        return;
      }
    }
  }

  throw new AppError(
    'Invoice access requires verification. Provide your guest session, order tracking token, or matching customer phone.',
    403
  );
}

export const invoicesService = {
  async getInvoices(query: any) {
    const { search, page = '1', limit = '20' } = query;
    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));

    // 1. Direct MongoDB Atlas Query
    if (mongoose.connection.readyState === 1) {
      const filter: any = {};
      if (search && String(search).trim()) {
        const q = escapeRegex(String(search).trim());
        filter.$or = [
          { invoiceNumber: { $regex: q, $options: 'i' } },
          { orderNumber: { $regex: q, $options: 'i' } },
          { customerName: { $regex: q, $options: 'i' } },
          { customerPhone: { $regex: q, $options: 'i' } },
        ];
      }

      const [total, invoices] = await Promise.all([
        Invoice.countDocuments(filter),
        Invoice.find(filter)
          .sort({ issuedAt: -1, createdAt: -1 })
          .skip((pageNum - 1) * limitNum)
          .limit(limitNum)
          .lean(),
      ]);

      return {
        total,
        page: pageNum,
        totalPages: Math.ceil(total / limitNum) || 1,
        invoices,
      };
    }

    // 2. Offline Fallback to In-Memory Store (only when Mongo is disconnected)
    let invoices = [...db.getState().invoices];

    if (search) {
      const q = String(search).toLowerCase();
      invoices = invoices.filter(
        (i) =>
          i.invoiceNumber.toLowerCase().includes(q) ||
          i.orderNumber.toLowerCase().includes(q) ||
          i.customerName.toLowerCase().includes(q) ||
          i.customerPhone.includes(q)
      );
    }

    invoices.sort((a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime());

    const startIndex = (pageNum - 1) * limitNum;
    const paginated = invoices.slice(startIndex, startIndex + limitNum);

    return {
      total: invoices.length,
      page: pageNum,
      totalPages: Math.ceil(invoices.length / limitNum) || 1,
      invoices: paginated,
    };
  },

  async getInvoiceDetails(identifier: string, ctx?: InvoiceAccessContext) {
    const cleanId = String(identifier || '').trim();
    if (!cleanId) {
      throw new AppError('Invoice identifier is required.', 400);
    }

    const restaurantSettings = await restaurantService.getPublicProfile();
    const formatInvoice = (inv: any) => {
      if (!inv) return inv;
      const { __v: _v, _id, ...rest } = inv;
      return {
        ...rest,
        id: _id ? String(_id) : rest.id,
        items: Array.isArray(rest.items)
          ? rest.items.map(({ _id: _itemId, ...item }: any) => item)
          : [],
      };
    };

    // 1. Try MongoDB Atlas First (point lookup by ID or uppercase ref before regex fallback)
    if (mongoose.connection.readyState === 1) {
      const cleanUpper = cleanId.toUpperCase();
      const exactQueryOr: any[] = [
        { invoiceNumber: cleanUpper },
        { orderNumber: cleanUpper },
      ];
      if (mongoose.Types.ObjectId.isValid(cleanId)) {
        exactQueryOr.unshift({ _id: cleanId });
      }

      let dbInvoice = await Invoice.findOne({ $or: exactQueryOr }).lean();
      if (!dbInvoice) {
        const escaped = escapeRegex(cleanId);
        dbInvoice = await Invoice.findOne({
          $or: [
            { invoiceNumber: new RegExp(`^${escaped}$`, 'i') },
            { orderNumber: new RegExp(`^${escaped}$`, 'i') },
          ],
        }).lean();
      }

      if (!dbInvoice) {
        throw new AppError('Invoice not found.', 404);
      }
      await authorizeInvoiceAccess(dbInvoice, ctx);
      return {
        invoice: formatInvoice(dbInvoice),
        restaurant: restaurantSettings,
      };
    }

    // 2. Offline Fallback to Store
    const invoice = db
      .getState()
      .invoices.find(
        (i) =>
          i.id === cleanId ||
          i.invoiceNumber.toLowerCase() === cleanId.toLowerCase() ||
          i.orderNumber.toLowerCase() === cleanId.toLowerCase()
      );

    if (!invoice) {
      throw new AppError('Invoice not found.', 404);
    }

    await authorizeInvoiceAccess(invoice, ctx);

    return {
      invoice: formatInvoice(invoice),
      restaurant: restaurantSettings,
    };
  },
};

export default invoicesService;
