import { analyticsRepository } from '../repositories/analytics.repository.js';
import { CustomerAnalytics, DateFilterQuery } from '../types/analytics.types.js';
import { parseDateFilter } from '../utils/date-filter.util.js';

function toIsoString(val: Date | string | undefined): string {
  if (!val) return new Date().toISOString();
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export const analyticsCustomersService = {
  /**
   * Customer acquisition, retention, and lifetime value analytics
   */
  async getCustomerAnalytics(query: DateFilterQuery): Promise<{ dateRange: any; customers: CustomerAnalytics }> {
    const dateRange = parseDateFilter(query);

    // 1. Fetch period orders & server-side lifetime customer summary from MongoDB Atlas
    const [periodOrders, lifetimeCustomerHistory] = await Promise.all([
      analyticsRepository.getOrdersInRange({
        startDateIso: dateRange.startDateIso,
        endDateIso: dateRange.endDateIso,
      }),
      analyticsRepository.getLifetimeCustomerStats(),
    ]);

    // 3. Process period customers
    const periodCustomerSpend = new Map<
      string,
      { phone: string; name: string; periodOrders: number; periodSpendPaise: number; lastOrderDate: string }
    >();

    periodOrders.forEach((o) => {
      if (o.orderStatus !== 'cancelled' && o.customerPhone) {
        const phone = o.customerPhone.trim();
        const grandPaise = o.grandTotalInPaise ?? Math.round((o.grandTotal || 0) * 100);
        const createdIso = toIsoString(o.createdAt);
        const current = periodCustomerSpend.get(phone) || {
          phone,
          name: o.customerName || 'Customer',
          periodOrders: 0,
          periodSpendPaise: 0,
          lastOrderDate: createdIso,
        };

        current.periodOrders += 1;
        current.periodSpendPaise += grandPaise;
        if (createdIso > current.lastOrderDate) {
          current.lastOrderDate = createdIso;
        }
        periodCustomerSpend.set(phone, current);
      }
    });

    const totalUniqueCustomers = periodCustomerSpend.size;
    let newCustomers = 0;
    let returningCustomers = 0;
    let totalPeriodSpendPaise = 0;
    let totalPeriodOrders = 0;

    const frequencyBuckets = {
      oneTime: 0,
      twoToFive: 0,
      sixPlus: 0,
    };

    periodCustomerSpend.forEach((data, phone) => {
      totalPeriodSpendPaise += data.periodSpendPaise;
      totalPeriodOrders += data.periodOrders;

      const lifetime = lifetimeCustomerHistory.get(phone);
      if (lifetime && lifetime.firstOrderDate >= dateRange.startDateIso) {
        newCustomers++;
      } else {
        returningCustomers++;
      }

      // Grouping based on lifetime order volume
      const orderCount = lifetime?.totalLifetimeOrders ?? data.periodOrders;
      if (orderCount === 1) frequencyBuckets.oneTime++;
      else if (orderCount <= 5) frequencyBuckets.twoToFive++;
      else frequencyBuckets.sixPlus++;
    });

    const repeatPurchaseRate =
      totalUniqueCustomers > 0 ? Math.round((returningCustomers / totalUniqueCustomers) * 1000) / 10 : 0;

    const averageOrdersPerCustomer =
      totalUniqueCustomers > 0 ? Math.round((totalPeriodOrders / totalUniqueCustomers) * 10) / 10 : 0;

    const avgSpendPaise = totalUniqueCustomers > 0 ? Math.round(totalPeriodSpendPaise / totalUniqueCustomers) : 0;

    // Highest value customers
    const highestValueCustomers = Array.from(periodCustomerSpend.values())
      .sort((a, b) => b.periodSpendPaise - a.periodSpendPaise)
      .slice(0, 10)
      .map((c) => ({
        phone: c.phone,
        name: c.name,
        totalOrders: c.periodOrders,
        totalSpent: c.periodSpendPaise / 100,
        totalSpentInPaise: c.periodSpendPaise,
        lastOrderDate: c.lastOrderDate,
      }));

    const customers: CustomerAnalytics = {
      totalUniqueCustomers,
      newCustomers,
      returningCustomers,
      repeatPurchaseRate,
      averageOrdersPerCustomer,
      averageCustomerSpending: avgSpendPaise / 100,
      averageCustomerSpendingInPaise: avgSpendPaise,
      highestValueCustomers,
      orderingFrequency: frequencyBuckets,
    };

    return {
      dateRange: {
        preset: dateRange.preset,
        startDate: dateRange.startDateIso,
        endDate: dateRange.endDateIso,
      },
      customers,
    };
  },
};
