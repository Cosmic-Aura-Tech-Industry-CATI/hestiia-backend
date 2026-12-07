import mongoose from 'mongoose';
import { db, Order as OrderModel, Payment as PaymentModel, Customer as CustomerModel } from '../../../shared/config/db.js';
import { MenuItem } from '../../menu/menu.model.js';
import type { Order, Payment, Customer } from '../../../shared/config/store.js';

export interface DateFilterBoundaries {
  startDateIso: string;
  endDateIso: string;
}

export class AnalyticsRepository {
  /**
   * Fetch orders within date range (inclusive)
   */
  async getOrdersInRange(boundaries: DateFilterBoundaries): Promise<Order[]> {
    const { startDateIso, endDateIso } = boundaries;

    if (mongoose.connection.readyState === 1) {
      try {
        const orderModel = mongoose.models.Order;
        if (orderModel) {
          const start = new Date(startDateIso);
          const end = new Date(endDateIso.includes('T') ? endDateIso : `${endDateIso}T23:59:59.999Z`);
          return await orderModel
            .find({
              createdAt: { $gte: start, $lte: end },
            })
            .select(
              'orderNumber customerName customerPhone subtotal subtotalInPaise discountAmount discountInPaise grandTotal grandTotalInPaise taxAmount taxInPaise deliveryCharge deliveryInPaise paymentMethod paymentStatus orderStatus fulfillmentType items createdAt'
            )
            .lean();
        }
      } catch {
        // Fall back to local store
      }
    }

    const state = db.getState();
    return state.orders.filter(
      (o) => o.createdAt >= startDateIso && o.createdAt <= endDateIso
    );
  }

  /**
   * Fetch payments within date range (inclusive)
   */
  async getPaymentsInRange(boundaries: DateFilterBoundaries): Promise<Payment[]> {
    const { startDateIso, endDateIso } = boundaries;

    if (mongoose.connection.readyState === 1) {
      try {
        const paymentModel = mongoose.models.Payment;
        if (paymentModel) {
          const start = new Date(startDateIso);
          const end = new Date(endDateIso.includes('T') ? endDateIso : `${endDateIso}T23:59:59.999Z`);
          return await paymentModel
            .find({
              transactionDate: { $gte: start, $lte: end },
            })
            .select('paymentMethod paymentStatus amount amountInPaise refundAmount transactionDate')
            .lean();
        }
      } catch {
        // Fall back to local store
      }
    }

    const state = db.getState();
    return state.payments.filter(
      (p) => p.transactionDate >= startDateIso && p.transactionDate <= endDateIso
    );
  }

  /**
   * Fetch all registered customers
   */
  async getAllCustomers(): Promise<Customer[]> {
    if (mongoose.connection.readyState === 1) {
      try {
        const customerModel = mongoose.models.Customer;
        if (customerModel) {
          return await customerModel
            .find()
            .select('name phone email totalSpent totalOrders lastOrderDate createdAt')
            .lean();
        }
      } catch {
        // Fall back to local store
      }
    }

    return db.getState().customers || [];
  }

  /**
   * Compute lifetime order count per customer phone across entire order history
   */
  async getLifetimeCustomerOrderCounts(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();

    if (mongoose.connection.readyState === 1) {
      try {
        const orderModel = mongoose.models.Order;
        if (orderModel) {
          const results = await orderModel.aggregate([
            { $match: { orderStatus: { $ne: 'cancelled' } } },
            { $group: { _id: '$customerPhone', count: { $sum: 1 } } },
          ]);
          results.forEach((r: any) => {
            if (r._id) counts.set(String(r._id), r.count);
          });
          return counts;
        }
      } catch {
        // Fall back to local store
      }
    }

    const allOrders = db.getState().orders || [];
    allOrders.forEach((o) => {
      if (o.orderStatus !== 'cancelled' && o.customerPhone) {
        counts.set(o.customerPhone, (counts.get(o.customerPhone) || 0) + 1);
      }
    });

    return counts;
  }

  /**
   * Aggregate per-customer lifetime history server-side instead of fetching every historical order
   */
  async getLifetimeCustomerStats(): Promise<
    Map<
      string,
      { firstOrderDate: string; totalLifetimeOrders: number; totalLifetimeSpendPaise: number; name: string }
    >
  > {
    const history = new Map<
      string,
      { firstOrderDate: string; totalLifetimeOrders: number; totalLifetimeSpendPaise: number; name: string }
    >();

    if (mongoose.connection.readyState === 1) {
      try {
        const rows = await OrderModel.aggregate([
          {
            $match: {
              orderStatus: { $ne: 'cancelled' },
              customerPhone: { $exists: true, $ne: '' },
            },
          },
          {
            $group: {
              _id: { $trim: { input: '$customerPhone' } },
              firstOrderDate: { $min: '$createdAt' },
              totalLifetimeOrders: { $sum: 1 },
              totalLifetimeSpendPaise: {
                $sum: {
                  $ifNull: [
                    '$grandTotalInPaise',
                    { $round: [{ $multiply: [{ $ifNull: ['$grandTotal', 0] }, 100] }, 0] },
                  ],
                },
              },
              name: { $first: '$customerName' },
            },
          },
        ]);

        for (const r of rows) {
          if (!r?._id) continue;
          const firstIso = r.firstOrderDate
            ? new Date(r.firstOrderDate).toISOString()
            : new Date().toISOString();
          history.set(String(r._id), {
            firstOrderDate: firstIso,
            totalLifetimeOrders: r.totalLifetimeOrders || 0,
            totalLifetimeSpendPaise: r.totalLifetimeSpendPaise || 0,
            name: r.name || 'Customer',
          });
        }
        return history;
      } catch {
        // Fall back to local store
      }
    }

    const allOrders = (db.getState().orders || []).filter((o) => o.orderStatus !== 'cancelled');
    for (const o of allOrders) {
      if (!o.customerPhone) continue;
      const phone = o.customerPhone.trim();
      const grandPaise = o.grandTotalInPaise ?? Math.round((o.grandTotal || 0) * 100);
      const createdIso = o.createdAt ? new Date(o.createdAt).toISOString() : new Date().toISOString();
      const existing = history.get(phone);
      if (!existing) {
        history.set(phone, {
          firstOrderDate: createdIso,
          totalLifetimeOrders: 1,
          totalLifetimeSpendPaise: grandPaise,
          name: o.customerName || 'Customer',
        });
      } else {
        existing.totalLifetimeOrders += 1;
        existing.totalLifetimeSpendPaise += grandPaise;
        if (createdIso < existing.firstOrderDate) existing.firstOrderDate = createdIso;
        if (o.customerName && existing.name === 'Customer') existing.name = o.customerName;
      }
    }
    return history;
  }

  /**
   * Fetch all non-cancelled orders for lifetime customer history
   */
  async getAllNonCancelledOrders(): Promise<any[]> {
    if (mongoose.connection.readyState === 1) {
      try {
        return await OrderModel.find({ orderStatus: { $ne: 'cancelled' } })
          .select('customerPhone customerName grandTotal grandTotalInPaise createdAt orderStatus')
          .lean();
      } catch {
        // Fall back to local store
      }
    }
    return (db.getState().orders || []).filter((o) => o.orderStatus !== 'cancelled');
  }

  /**
   * Fetch menu items from MongoDB Atlas with in-memory fallback
   */
  async getAllMenuItems(): Promise<any[]> {
    if (mongoose.connection.readyState === 1) {
      try {
        const items = await MenuItem.find().select('name slug category price').lean();
        return items.map((d: any) => ({
          id: d._id ? d._id.toString() : d.id,
          name: d.name,
          slug: d.slug,
          category: d.category || 'Uncategorized',
          price: d.price || 0,
        }));
      } catch {
        // Fall back to local store
      }
    }
    return db.getState().dishes || [];
  }
}

export const analyticsRepository = new AnalyticsRepository();
