import mongoose from 'mongoose';
import { db } from '../../shared/config/db.js';
import { cache } from '../../config/redis.js';
import { Customer } from '../customers/customer.model.js';
import { MenuItem } from '../menu/menu.model.js';
import { Order } from '../orders/order.model.js';
import { PartyInquiry } from '../party/party.model.js';
import { Booking } from '../bookings/booking.model.js';
import { Contact } from '../contact/contact.model.js';
import { Conversation } from '../conversations/conversation.model.js';
import {
  ANALYTICS_TIMEZONE,
  getIstDateParts,
  getIstDayBounds,
} from '../analytics/utils/date-filter.util.js';
import type {
  DashboardOverviewResponse,
  SalesTrendPoint,
  PopularItem,
} from './dashboard.interface.js';

export const dashboardService = {
  /**
   * Consolidated Executive Overview Metrics for Management Dashboard
   */
  async getOverview(): Promise<DashboardOverviewResponse> {
    const state = db.getState();
    const istNow = getIstDateParts(new Date());
    const today = `${istNow.year}-${String(istNow.month + 1).padStart(2, '0')}-${String(istNow.day).padStart(2, '0')}`;

    // 1. Direct MongoDB Atlas Aggregation (with 15s short-TTL cache)
    if (mongoose.connection.readyState === 1) {
      try {
        const cachedOverview = await cache.get('dashboard_overview_v1');
        if (cachedOverview) {
          return cachedOverview as unknown as DashboardOverviewResponse;
        }

        const startOfToday = getIstDayBounds(istNow.year, istNow.month, istNow.day).start;
        const salesTrendStart = getIstDayBounds(istNow.year, istNow.month, istNow.day - 6).start;
        const popularCutoff = getIstDayBounds(istNow.year, istNow.month, istNow.day - 30).start;

        const [
          orderFacetResult,
          recentOrdersDocs,
          recentBookingsDocs,
          totalCustomersCount,
          totalDishesCount,
          unavailableDishesCount,
          pendingPartiesCount,
          pendingBookingsCount,
          pendingContactCount,
          unreadChatCount,
          popularItemsAggregation,
        ] = await Promise.all([
          Order.aggregate([
            {
              $facet: {
                totals: [
                  {
                    $group: {
                      _id: null,
                      totalOrders: { $sum: 1 },
                      totalVerifiedRevenue: {
                        $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$grandTotal', 0] },
                      },
                    },
                  },
                ],
                todayStats: [
                  { $match: { createdAt: { $gte: startOfToday } } },
                  {
                    $group: {
                      _id: null,
                      count: { $sum: 1 },
                      revenue: {
                        $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$grandTotal', 0] },
                      },
                    },
                  },
                ],
                statusCounts: [
                  {
                    $group: {
                      _id: '$orderStatus',
                      count: { $sum: 1 },
                    },
                  },
                ],
                salesTrend7d: [
                  { $match: { createdAt: { $gte: salesTrendStart } } },
                  {
                    $group: {
                      _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ANALYTICS_TIMEZONE } },
                      orders: { $sum: 1 },
                      revenue: {
                        $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$grandTotal', 0] },
                      },
                    },
                  },
                ],
              },
            },
          ]),
          Order.find().select('-guestId -idempotencyKey -__v -statusHistory').sort({ createdAt: -1 }).limit(5).lean(),
          Booking.find().select('-__v').sort({ createdAt: -1 }).limit(4).lean(),
          Customer.estimatedDocumentCount().catch(() => state.customers.length),
          MenuItem.estimatedDocumentCount().catch(() => state.dishes.length),
          MenuItem.countDocuments({ available: false }).catch(() => 0),
          PartyInquiry.countDocuments({ status: { $in: ['new', 'contacted'] } }).catch(() => 0),
          Booking.countDocuments({ status: { $in: ['new', 'contacted'] } }).catch(() => 0),
          Contact.countDocuments({ status: 'new' }).catch(() => 0),
          Conversation.countDocuments({ senderRole: 'customer', isRead: false }).catch(() => 0),
          // Top 5 popular items over last 30 days (excluding cancelled orders)
          Order.aggregate([
            { $match: { orderStatus: { $ne: 'cancelled' }, createdAt: { $gte: popularCutoff } } },
            { $unwind: '$items' },
            {
              $group: {
                _id: '$items.name',
                orderCount: { $sum: '$items.quantity' },
                totalRevenue: {
                  $sum: { $multiply: [{ $ifNull: ['$items.price', 0] }, '$items.quantity'] },
                },
              },
            },
            { $sort: { orderCount: -1 } },
            { $limit: 5 },
            {
              $project: {
                _id: 0,
                name: '$_id',
                orderCount: 1,
                totalRevenue: 1,
              },
            },
          ]).catch(() => []),
        ]);

        const facet = (orderFacetResult as any[])?.[0] || {};
        const todayOrdersCount = facet.todayStats?.[0]?.count || 0;
        const todayRevenue = facet.todayStats?.[0]?.revenue || 0;
        const totalVerifiedRevenue = facet.totals?.[0]?.totalVerifiedRevenue || 0;

        // Map status aggregation counts
        const statusMap: Record<string, number> = {};
        (facet.statusCounts || []).forEach((s: any) => {
          if (s._id) statusMap[s._id] = s.count;
        });

        const pendingOrdersCount = statusMap['pending'] || 0;
        const activeOrdersCount =
          (statusMap['confirmed'] || 0) +
          (statusMap['preparing'] || 0) +
          (statusMap['ready_for_pickup'] || 0) +
          (statusMap['out_for_delivery'] || 0);
        const completedOrdersCount = statusMap['completed'] || 0;

        const statusDistribution = [
          { name: 'Pending', count: statusMap['pending'] || pendingOrdersCount, color: '#F59E0B' },
          { name: 'Confirmed', count: statusMap['confirmed'] || 0, color: '#3B82F6' },
          { name: 'Preparing', count: statusMap['preparing'] || 0, color: '#8B5CF6' },
          {
            name: 'Out for Delivery',
            count: (statusMap['ready_for_pickup'] || 0) + (statusMap['out_for_delivery'] || 0),
            color: '#EC4899',
          },
          { name: 'Completed', count: statusMap['completed'] || completedOrdersCount, color: '#10B981' },
          { name: 'Cancelled', count: statusMap['cancelled'] || 0, color: '#EF4444' },
        ];

        // 7-day sales trend computed from the same Order.$facet
        const trendMap: Record<string, { date: string; revenue: number; orders: number }> = {};
        for (let i = 6; i >= 0; i--) {
          const { start } = getIstDayBounds(istNow.year, istNow.month, istNow.day - i);
          const dayParts = getIstDateParts(start);
          const dateStr = `${dayParts.year}-${String(dayParts.month + 1).padStart(2, '0')}-${String(dayParts.day).padStart(2, '0')}`;
          const displayStr = start.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            timeZone: ANALYTICS_TIMEZONE,
          });
          trendMap[dateStr] = { date: displayStr, revenue: 0, orders: 0 };
        }
        (facet.salesTrend7d || []).forEach((s: any) => {
          if (trendMap[s._id]) {
            trendMap[s._id].orders = s.orders || 0;
            trendMap[s._id].revenue = s.revenue || 0;
          }
        });
        const salesTrend = Object.values(trendMap);

        const overviewPayload: DashboardOverviewResponse = {
          metrics: {
            todayOrdersCount,
            pendingOrdersCount,
            activeOrdersCount,
            completedOrdersCount,
            todayRevenue,
            totalVerifiedRevenue,
            totalCustomers: totalCustomersCount,
            totalDishesCount,
            unavailableDishesCount,
            pendingBookingsCount,
            pendingPartiesCount,
            pendingContactInquiriesCount: pendingContactCount,
            unreadChatMessagesCount: unreadChatCount,
          },
          salesTrend,
          statusDistribution,
          popularItems: popularItemsAggregation as PopularItem[],
          recentOrders: (recentOrdersDocs || []).map((doc: any) => ({
            ...doc,
            id: doc?._id ? String(doc._id) : doc?.id,
          })),
          recentBookings: (recentBookingsDocs || []).map((doc: any) => ({
            ...doc,
            id: doc?._id ? String(doc._id) : doc?.id,
          })),
        };

        await cache.set('dashboard_overview_v1', overviewPayload, 15).catch(() => {});
        return overviewPayload;
      } catch (err: any) {
        console.warn(
          `[Dashboard] Atlas aggregation failed, falling back to local store: ${err?.message}`
        );
      }
    }

    // 2. Resilient Fallback to Local Store
    const todayOrders = state.orders.filter((o) => o.createdAt.startsWith(today));
    const pendingOrders = state.orders.filter((o) => o.orderStatus === 'pending');
    const activeOrders = state.orders.filter((o) =>
      ['confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery'].includes(o.orderStatus)
    );
    const completedOrders = state.orders.filter((o) => o.orderStatus === 'completed');

    const todayRevenue = todayOrders
      .filter((o) => o.paymentStatus === 'paid')
      .reduce((acc, o) => acc + o.grandTotal, 0);

    const totalVerifiedRevenue = state.orders
      .filter((o) => o.paymentStatus === 'paid')
      .reduce((acc, o) => acc + o.grandTotal, 0);

    const pendingBookings = state.bookings.filter((b) => ['new', 'contacted'].includes(b.status));
    const pendingParties = state.partyInquiries.filter((p) =>
      ['new', 'contacted'].includes(p.status)
    );

    const last7DaysMap: Record<string, { date: string; revenue: number; orders: number }> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const displayStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      last7DaysMap[dateStr] = { date: displayStr, revenue: 0, orders: 0 };
    }

    state.orders.forEach((o) => {
      const orderDate = o.createdAt.split('T')[0];
      if (last7DaysMap[orderDate]) {
        last7DaysMap[orderDate].orders += 1;
        if (o.paymentStatus === 'paid') {
          last7DaysMap[orderDate].revenue += o.grandTotal;
        }
      }
    });

    const salesTrend = Object.values(last7DaysMap);

    const statusDistribution = [
      {
        name: 'Pending',
        count: state.orders.filter((o) => o.orderStatus === 'pending').length,
        color: '#F59E0B',
      },
      {
        name: 'Confirmed',
        count: state.orders.filter((o) => o.orderStatus === 'confirmed').length,
        color: '#3B82F6',
      },
      {
        name: 'Preparing',
        count: state.orders.filter((o) => o.orderStatus === 'preparing').length,
        color: '#8B5CF6',
      },
      {
        name: 'Out for Delivery',
        count: state.orders.filter((o) =>
          ['ready_for_pickup', 'out_for_delivery'].includes(o.orderStatus)
        ).length,
        color: '#EC4899',
      },
      {
        name: 'Completed',
        count: state.orders.filter((o) => o.orderStatus === 'completed').length,
        color: '#10B981',
      },
      {
        name: 'Cancelled',
        count: state.orders.filter((o) => o.orderStatus === 'cancelled').length,
        color: '#EF4444',
      },
    ];

    // Compute popular items in fallback mode
    const itemMap: Record<string, { name: string; orderCount: number; totalRevenue: number }> = {};
    state.orders.forEach((o) => {
      o.items?.forEach((item: any) => {
        const name = item.name || item.dishName || 'Unknown Item';
        if (!itemMap[name]) itemMap[name] = { name, orderCount: 0, totalRevenue: 0 };
        itemMap[name].orderCount += item.quantity || 1;
        itemMap[name].totalRevenue += (item.price || 0) * (item.quantity || 1);
      });
    });
    const fallbackPopularItems = Object.values(itemMap)
      .sort((a, b) => b.orderCount - a.orderCount)
      .slice(0, 5);

    const recentOrders = [...state.orders]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 5);

    return {
      metrics: {
        todayOrdersCount: todayOrders.length,
        pendingOrdersCount: pendingOrders.length,
        activeOrdersCount: activeOrders.length,
        completedOrdersCount: completedOrders.length,
        todayRevenue,
        totalVerifiedRevenue,
        totalCustomers: state.customers.length,
        totalDishesCount: state.dishes.length,
        unavailableDishesCount: state.dishes.filter((d) => !d.available).length,
        pendingBookingsCount: pendingBookings.length,
        pendingPartiesCount: pendingParties.length,
        pendingContactInquiriesCount: 0,
        unreadChatMessagesCount: 0,
      },
      salesTrend,
      statusDistribution,
      popularItems: fallbackPopularItems,
      recentOrders,
      recentBookings: state.bookings.slice(0, 4),
    };
  },

  /**
   * Get dynamic sales trend for specified number of days (default 7 days)
   */
  async getSalesTrend(days = 7): Promise<SalesTrendPoint[]> {
    const daysCount = Math.max(1, Math.min(90, days));
    const trendMap: Record<string, { date: string; revenue: number; orders: number }> = {};
    const istNow = getIstDateParts(new Date());

    for (let i = daysCount - 1; i >= 0; i--) {
      const { start } = getIstDayBounds(istNow.year, istNow.month, istNow.day - i);
      const dayParts = getIstDateParts(start);
      const dateStr = `${dayParts.year}-${String(dayParts.month + 1).padStart(2, '0')}-${String(dayParts.day).padStart(2, '0')}`;
      const displayStr = start.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: ANALYTICS_TIMEZONE,
      });
      trendMap[dateStr] = { date: displayStr, revenue: 0, orders: 0 };
    }

    if (mongoose.connection.readyState === 1) {
      try {
        const startDate = getIstDayBounds(istNow.year, istNow.month, istNow.day - (daysCount - 1)).start;

        const salesByDay = await Order.aggregate([
          { $match: { createdAt: { $gte: startDate } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ANALYTICS_TIMEZONE } },
              orders: { $sum: 1 },
              revenue: {
                $sum: {
                  $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$grandTotal', 0],
                },
              },
            },
          },
        ]);

        salesByDay.forEach((s: any) => {
          if (trendMap[s._id]) {
            trendMap[s._id].orders = s.orders || 0;
            trendMap[s._id].revenue = s.revenue || 0;
          }
        });

        return Object.values(trendMap);
      } catch (err: any) {
        console.warn(`[Dashboard] SalesTrend Mongo error: ${err?.message}`);
      }
    }

    // Fallback store (IST bucket alignment)
    const state = db.getState();
    state.orders.forEach((o) => {
      const parsed = new Date(o.createdAt);
      if (isNaN(parsed.getTime())) return;
      const p = getIstDateParts(parsed);
      const orderDate = `${p.year}-${String(p.month + 1).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
      if (trendMap[orderDate]) {
        trendMap[orderDate].orders += 1;
        if (o.paymentStatus === 'paid') {
          trendMap[orderDate].revenue += o.grandTotal;
        }
      }
    });

    return Object.values(trendMap);
  },

  /**
   * Retrieve top-selling menu items by quantity and revenue
   */
  async getPopularItems(limit = 10): Promise<PopularItem[]> {
    const take = Math.max(1, Math.min(50, limit));

    if (mongoose.connection.readyState === 1) {
      try {
        const istNow = getIstDateParts(new Date());
        const cutoff = getIstDayBounds(istNow.year, istNow.month, istNow.day - 90).start;
        const topItems = await Order.aggregate([
          { $match: { orderStatus: { $ne: 'cancelled' }, createdAt: { $gte: cutoff } } },
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.name',
              orderCount: { $sum: '$items.quantity' },
              totalRevenue: {
                $sum: { $multiply: [{ $ifNull: ['$items.price', 0] }, '$items.quantity'] },
              },
            },
          },
          { $sort: { orderCount: -1 } },
          { $limit: take },
          {
            $project: {
              _id: 0,
              name: '$_id',
              orderCount: 1,
              totalRevenue: 1,
            },
          },
        ]);
        return topItems as PopularItem[];
      } catch (err: any) {
        console.warn(`[Dashboard] PopularItems Mongo error: ${err?.message}`);
      }
    }

    const state = db.getState();
    const itemMap: Record<string, { name: string; orderCount: number; totalRevenue: number }> = {};
    state.orders.forEach((o) => {
      o.items?.forEach((item: any) => {
        const name = item.name || item.dishName || 'Unknown Dish';
        if (!itemMap[name]) itemMap[name] = { name, orderCount: 0, totalRevenue: 0 };
        itemMap[name].orderCount += item.quantity || 1;
        itemMap[name].totalRevenue += (item.price || 0) * (item.quantity || 1);
      });
    });

    return Object.values(itemMap)
      .sort((a, b) => b.orderCount - a.orderCount)
      .slice(0, take);
  },

  /**
   * Retrieve real-time active kitchen orders for live dashboard monitor
   */
  async getLiveOrders(): Promise<any[]> {
    const activeStatuses: any[] = ['pending', 'confirmed', 'preparing', 'ready_for_pickup', 'out_for_delivery'];

    if (mongoose.connection.readyState === 1) {
      try {
        const orders = await Order.find({ orderStatus: { $in: activeStatuses } })
          .select('-guestId -idempotencyKey -__v -statusHistory')
          .sort({ createdAt: 1 })
          .limit(100)
          .lean();

        const now = Date.now();
        return orders.map((o: any) => ({
          ...o,
          id: o._id ? String(o._id) : o.id,
          elapsedMinutes: Math.floor((now - new Date(o.createdAt).getTime()) / 60000),
        }));
      } catch (err: any) {
        console.warn(`[Dashboard] LiveOrders Mongo error: ${err?.message}`);
      }
    }

    const state = db.getState();
    const now = Date.now();
    return state.orders
      .filter((o) => activeStatuses.includes(o.orderStatus))
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map((o: any) => {
        const { guestId: _gid, idempotencyKey: _ik, __v: _v, ...safeOrder } = o;
        return {
          ...safeOrder,
          elapsedMinutes: Math.floor((now - new Date(o.createdAt).getTime()) / 60000),
        };
      });
  },
};

export default dashboardService;
