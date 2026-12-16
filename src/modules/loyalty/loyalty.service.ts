import mongoose from 'mongoose';
import crypto from 'crypto';
import {
  LoyaltyAccount,
  LoyaltyTransaction,
  type ILoyaltyAccountDocument,
  type ILoyaltyTransactionDocument,
} from './loyalty.model.js';
import { Customer } from '../customers/customer.model.js';
import { Order } from '../orders/order.model.js';
import { Offer } from '../offers/offer.model.js';
import { db } from '../../shared/config/db.js';
import { verifyOrderAccessToken } from '../../sockets/socketServer.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { AppError } from '../../shared/utils/appError.js';
import type {
  LoyaltyTier,
  ILoyaltyTierBenefit,
  IRewardVoucher,
} from './loyalty.interface.js';

export interface LoyaltyAccessContext {
  user?: { role?: string; phone?: string };
  guestId?: string;
  orderNumber?: string;
  trackingToken?: string;
}

function normalizePhoneTail(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

async function authorizeLoyaltyAccess(cleanPhone: string, ctx?: LoyaltyAccessContext): Promise<void> {
  if (!ctx) return;

  const role = String(ctx.user?.role || '').toUpperCase();
  if (['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role)) {
    return;
  }

  const targetTail = normalizePhoneTail(cleanPhone);
  const userTail = normalizePhoneTail(ctx.user?.phone);
  if (userTail && targetTail && userTail === targetTail) {
    return;
  }

  if (ctx.orderNumber && ctx.trackingToken && verifyOrderAccessToken(ctx.orderNumber, ctx.trackingToken)) {
    let orderDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      orderDoc = await Order.findOne({ orderNumber: ctx.orderNumber }).select('customerPhone').lean();
    } else {
      orderDoc = db.getState().orders.find((o) => o.orderNumber === ctx.orderNumber) || null;
    }
    if (orderDoc && normalizePhoneTail(orderDoc.customerPhone) === targetTail) {
      return;
    }
  }

  if (ctx.guestId && targetTail.length >= 8) {
    if (mongoose.connection.readyState === 1) {
      const guestOrders = await Order.find({ guestId: ctx.guestId }).select('customerPhone').lean();
      if (guestOrders.some((o: any) => normalizePhoneTail(o.customerPhone) === targetTail)) {
        return;
      }
    } else {
      const memMatch = db
        .getState()
        .orders.some((o) => o.guestId === ctx.guestId && normalizePhoneTail(o.customerPhone) === targetTail);
      if (memMatch) return;
    }
  }

  throw new AppError(
    'Loyalty account access requires verification (staff login, matching guest order session, or order tracking token).',
    403
  );
}

export const LOYALTY_TIER_RULES: Record<LoyaltyTier, ILoyaltyTierBenefit> = {
  bronze: {
    tier: 'bronze',
    minPoints: 0,
    multiplier: 1.0,
    discountPercent: 0,
    perks: ['Standard Point Accumulation (1 pt / ₹100)', 'Exclusive Seasonal Tasting Invites'],
  },
  silver: {
    tier: 'silver',
    minPoints: 1000,
    multiplier: 1.25,
    discountPercent: 5,
    perks: ['25% Bonus Points Earning', '5% Direct Dining Discount', 'Priority Table Booking'],
  },
  gold: {
    tier: 'gold',
    minPoints: 5000,
    multiplier: 1.5,
    discountPercent: 10,
    perks: [
      '50% Bonus Points Earning',
      '10% Direct Dining Discount',
      'Complimentary Chef Dessert on Dine-In',
      'Priority Express Delivery',
    ],
  },
  platinum: {
    tier: 'platinum',
    minPoints: 10000,
    multiplier: 2.0,
    discountPercent: 15,
    perks: [
      'Double Points on All Dining & Delivery',
      '15% VIP Direct Dining Discount',
      'Dedicated Banquet Concierge',
      'Private Chef Table Access',
    ],
  },
};

export const REWARD_VOUCHERS: IRewardVoucher[] = [
  {
    id: 'reward_50',
    title: '₹50 Dining Voucher',
    description: 'Instant ₹50 discount on your order',
    pointsCost: 100,
    rewardType: 'discount_fixed',
    discountValue: 50,
    minOrderValue: 299,
    codePrefix: 'HEST50',
    isActive: true,
  },
  {
    id: 'reward_100',
    title: '₹100 Dining Voucher',
    description: 'Instant ₹100 discount on your order',
    pointsCost: 200,
    rewardType: 'discount_fixed',
    discountValue: 100,
    minOrderValue: 499,
    codePrefix: 'HEST100',
    isActive: true,
  },
  {
    id: 'reward_250',
    title: '₹250 Gourmet Dining Voucher',
    description: 'Instant ₹250 discount on dining orders',
    pointsCost: 500,
    rewardType: 'discount_fixed',
    discountValue: 250,
    minOrderValue: 999,
    codePrefix: 'HEST250',
    isActive: true,
  },
  {
    id: 'reward_dessert',
    title: 'Complimentary Handcrafted Dessert',
    description: 'Free chef special dessert with your meal',
    pointsCost: 400,
    rewardType: 'free_item',
    discountValue: 220,
    minOrderValue: 399,
    codePrefix: 'SWEET',
    isActive: true,
  },
];

// In-memory fallback stores
const fallbackAccounts: any[] = [];
const fallbackTransactions: any[] = [];

export const loyaltyService = {
  /**
   * Helper: Calculate tier according to lifetime earned points
   */
  calculateTier(lifetimePoints: number): LoyaltyTier {
    if (lifetimePoints >= 10000) return 'platinum';
    if (lifetimePoints >= 5000) return 'gold';
    if (lifetimePoints >= 1000) return 'silver';
    return 'bronze';
  },

  /**
   * Retrieve or auto-provision loyalty profile for customer by phone number
   * Welcome bonus points (100 pts) are ONLY granted when created on first paid order.
   */
  async getOrCreateAccount(
    phone: string,
    customerName?: string,
    email?: string,
    grantWelcomeBonus = false
  ): Promise<any> {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) {
      throw new BadRequestError('Customer phone number is required');
    }

    const initialPoints = grantWelcomeBonus ? 100 : 0;

    if (mongoose.connection.readyState === 1) {
      try {
        let account = await LoyaltyAccount.findOne({ phone: cleanPhone });
        const cleanInputName = customerName ? String(customerName).trim() : '';
        if (!account) {
          const customer = await Customer.findOne({ phone: cleanPhone }).lean();
          const name = cleanInputName || customer?.name || 'Valued Guest';
          const custEmail = email || customer?.email || '';
          const refCode = `HEST-${cleanPhone.slice(-4)}-${crypto.randomInt(10, 100)}`;

          account = await LoyaltyAccount.create({
            customerId: customer?._id,
            phone: cleanPhone,
            customerName: name,
            email: custEmail,
            tier: 'bronze',
            currentPoints: initialPoints,
            lifetimePointsEarned: initialPoints,
            lifetimePointsRedeemed: 0,
            referralCode: refCode,
            isActive: true,
          });

          if (grantWelcomeBonus) {
            await LoyaltyTransaction.create({
              loyaltyAccountId: account._id,
              phone: cleanPhone,
              type: 'bonus',
              points: 100,
              balanceAfter: 100,
              description: 'Welcome to Hestiia Dining Club! 100 Bonus Points credited.',
              performedBy: 'system',
            });
          }
        } else if (
          (!account.customerName || account.customerName === 'Valued Guest') &&
          (cleanInputName || mongoose.connection.readyState === 1)
        ) {
          let resolvedName = cleanInputName;
          if (!resolvedName) {
            const customer = await Customer.findOne({ phone: cleanPhone }).select('name').lean();
            if (customer?.name) resolvedName = customer.name;
          }
          if (resolvedName && resolvedName !== account.customerName) {
            account.customerName = resolvedName;
            await LoyaltyAccount.updateOne({ _id: account._id }, { $set: { customerName: resolvedName } }).catch(() => {});
          }
        }
        return account.toJSON ? account.toJSON() : account;
      } catch (err: any) {
        console.warn(`[LoyaltyService] Mongo find/create error: ${err?.message}`);
      }
    }

    // Fallback store
    let memAcc = fallbackAccounts.find((a) => a.phone === cleanPhone);
    if (!memAcc) {
      memAcc = {
        id: 'loy_' + Date.now(),
        phone: cleanPhone,
        customerName: customerName || 'Valued Guest',
        email: email || '',
        tier: 'bronze',
        currentPoints: initialPoints,
        lifetimePointsEarned: initialPoints,
        lifetimePointsRedeemed: 0,
        referralCode: `HEST-${cleanPhone.slice(-4)}-${crypto.randomInt(10, 100)}`,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      fallbackAccounts.push(memAcc);
      if (grantWelcomeBonus) {
        fallbackTransactions.push({
          id: 'tx_' + Date.now(),
          phone: cleanPhone,
          type: 'bonus',
          points: 100,
          balanceAfter: 100,
          description: 'Welcome Bonus Points',
          createdAt: new Date().toISOString(),
        });
      }
    }
    return memAcc;
  },

  /**
   * Get full profile, tier progress, and transaction history
   */
  async getProfile(phoneOrQuery: string, ctx?: LoyaltyAccessContext): Promise<any> {
    const rawQuery = String(phoneOrQuery || '').trim();
    if (!rawQuery) {
      throw new BadRequestError('Customer phone number or name is required');
    }

    let cleanPhone = rawQuery;
    let resolvedCustomerName: string | undefined;
    const isStaffCaller = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(ctx?.user?.role || '').toUpperCase()
    );
    const digitsOnly = rawQuery.replace(/\D/g, '');
    const looksLikePhone = digitsOnly.length >= 7 && /^[\d+\-\s()]+$/.test(rawQuery);

    if (!looksLikePhone && isStaffCaller && mongoose.connection.readyState === 1) {
      if (mongoose.Types.ObjectId.isValid(rawQuery)) {
        const byAccId = await LoyaltyAccount.findById(rawQuery).lean();
        if (byAccId?.phone) {
          cleanPhone = byAccId.phone;
          resolvedCustomerName = byAccId.customerName;
        } else {
          const byCustId = await Customer.findById(rawQuery).lean();
          if (byCustId?.phone) {
            cleanPhone = byCustId.phone;
            resolvedCustomerName = byCustId.name;
          }
        }
      } else {
        const escaped = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const byAccName = await LoyaltyAccount.findOne({
          customerName: { $regex: escaped, $options: 'i' },
        }).lean();
        if (byAccName?.phone) {
          cleanPhone = byAccName.phone;
          resolvedCustomerName = byAccName.customerName;
        } else {
          const byCustName = await Customer.findOne({
            name: { $regex: escaped, $options: 'i' },
          }).lean();
          if (byCustName?.phone) {
            cleanPhone = byCustName.phone;
            resolvedCustomerName = byCustName.name;
          } else {
            throw new BadRequestError(`No customer or loyalty account found matching "${rawQuery}".`);
          }
        }
      }
    }

    await authorizeLoyaltyAccess(cleanPhone, ctx);
    const account = await this.getOrCreateAccount(cleanPhone, resolvedCustomerName);
    const tierRules = LOYALTY_TIER_RULES[account.tier as LoyaltyTier] || LOYALTY_TIER_RULES.bronze;

    // Next tier calculation
    let nextTier: LoyaltyTier | null = null;
    let pointsNeededForNextTier = 0;
    if (account.tier === 'bronze') {
      nextTier = 'silver';
      pointsNeededForNextTier = Math.max(0, 1000 - account.lifetimePointsEarned);
    } else if (account.tier === 'silver') {
      nextTier = 'gold';
      pointsNeededForNextTier = Math.max(0, 5000 - account.lifetimePointsEarned);
    } else if (account.tier === 'gold') {
      nextTier = 'platinum';
      pointsNeededForNextTier = Math.max(0, 10000 - account.lifetimePointsEarned);
    }

    // Fetch transactions
    let rawTransactions: any[] = [];
    if (mongoose.connection.readyState === 1) {
      try {
        rawTransactions = await LoyaltyTransaction.find({ phone: cleanPhone })
          .sort({ createdAt: -1 })
          .limit(20)
          .lean();
      } catch {}
    } else {
      rawTransactions = fallbackTransactions
        .filter((t) => t.phone === cleanPhone)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 20);
    }

    const transactions = rawTransactions.map((t: any) => {
      const {
        _id,
        __v: _v,
        loyaltyAccountId: _lid,
        performedBy,
        ...rest
      } = t;
      const safeActor =
        typeof performedBy === 'string' && performedBy.includes('@')
          ? 'Hestiia Staff'
          : performedBy || 'system';
      return {
        ...rest,
        id: _id ? String(_id) : rest.id,
        performedBy: safeActor,
      };
    });

    const { _id: _accObjId, __v: _accV, customerId: _cid, ...safeAccount } = account || {};

    return {
      account: {
        ...safeAccount,
        id: _accObjId ? String(_accObjId) : safeAccount?.id,
      },
      tierInfo: {
        currentTier: account.tier,
        benefits: tierRules,
        nextTier,
        pointsNeededForNextTier,
        cashValueInRupees: Math.floor(account.currentPoints * 0.5), // 1 point = ₹0.50
      },
      transactions,
    };
  },

  /**
   * Award points when an order is paid
   */
  async awardPointsForOrder(
    orderNumber: string,
    phone: string,
    grandTotal: number
  ): Promise<any> {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) return null;

    const account = await this.getOrCreateAccount(cleanPhone, undefined, undefined, true);
    const tierBenefit = LOYALTY_TIER_RULES[account.tier as LoyaltyTier] || LOYALTY_TIER_RULES.bronze;

    // 1 base point per ₹100 spent * tier multiplier
    const rawPoints = (Math.max(0, grandTotal) / 100) * tierBenefit.multiplier;
    const pointsToAward = Math.max(1, Math.round(rawPoints));

    const newCurrent = account.currentPoints + pointsToAward;
    const newLifetime = account.lifetimePointsEarned + pointsToAward;
    const updatedTier = this.calculateTier(newLifetime);

    if (mongoose.connection.readyState === 1) {
      try {
        await LoyaltyAccount.updateOne(
          { phone: cleanPhone },
          {
            $set: {
              currentPoints: newCurrent,
              lifetimePointsEarned: newLifetime,
              tier: updatedTier,
            },
          }
        );

        await LoyaltyTransaction.create({
          loyaltyAccountId: account.id || account._id,
          phone: cleanPhone,
          orderNumber,
          type: 'earn',
          points: pointsToAward,
          balanceAfter: newCurrent,
          description: `Earned ${pointsToAward} points on Order #${orderNumber} (${tierBenefit.multiplier}x ${account.tier} multiplier)`,
          performedBy: 'order-service',
        });
      } catch (err: any) {
        console.warn(`[LoyaltyService] Mongo award failed: ${err?.message}`);
      }
    }

    // In-memory fallback
    account.currentPoints = newCurrent;
    account.lifetimePointsEarned = newLifetime;
    account.tier = updatedTier;
    fallbackTransactions.push({
      id: 'tx_' + Date.now(),
      phone: cleanPhone,
      orderNumber,
      type: 'earn',
      points: pointsToAward,
      balanceAfter: newCurrent,
      description: `Earned ${pointsToAward} points on Order #${orderNumber}`,
      createdAt: new Date().toISOString(),
    });

    return {
      pointsAwarded: pointsToAward,
      newBalance: newCurrent,
      tier: updatedTier,
    };
  },

  /**
   * Reverse points when an order is cancelled or refunded
   */
  async reversePointsForOrder(
    orderNumber: string,
    phone: string,
    grandTotal?: number
  ): Promise<any> {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || !orderNumber) return null;

    let pointsToDeduct = 0;

    // Check if an earn transaction exists for this order in MongoDB Atlas or in-memory fallback
    if (mongoose.connection.readyState === 1) {
      try {
        const earnTx = await LoyaltyTransaction.findOne({
          orderNumber,
          phone: cleanPhone,
          type: 'earn',
        }).lean();

        if (earnTx) {
          pointsToDeduct = Math.abs(earnTx.points);
        }
      } catch {}
    }

    if (!pointsToDeduct) {
      const fallbackTx = fallbackTransactions.find(
        (t) => t.orderNumber === orderNumber && t.phone === cleanPhone && t.type === 'earn'
      );
      if (fallbackTx) {
        pointsToDeduct = Math.abs(fallbackTx.points);
      } else if (grandTotal && grandTotal > 0) {
        pointsToDeduct = Math.max(1, Math.round(grandTotal / 100));
      }
    }

    if (!pointsToDeduct) return null;

    const account = await this.getOrCreateAccount(cleanPhone);
    const newCurrent = Math.max(0, account.currentPoints - pointsToDeduct);
    const newLifetime = Math.max(0, account.lifetimePointsEarned - pointsToDeduct);
    const updatedTier = this.calculateTier(newLifetime);

    if (mongoose.connection.readyState === 1) {
      try {
        await LoyaltyAccount.updateOne(
          { phone: cleanPhone },
          {
            $set: {
              currentPoints: newCurrent,
              lifetimePointsEarned: newLifetime,
              tier: updatedTier,
            },
          }
        );

        await LoyaltyTransaction.create({
          loyaltyAccountId: account.id || account._id,
          phone: cleanPhone,
          orderNumber,
          type: 'adjustment',
          points: -pointsToDeduct,
          balanceAfter: newCurrent,
          description: `Reversal of ${pointsToDeduct} points for cancelled Order #${orderNumber}`,
          performedBy: 'order-service',
        });
      } catch (err: any) {
        console.warn(`[LoyaltyService] Mongo reverse failed: ${err?.message}`);
      }
    }

    account.currentPoints = newCurrent;
    account.lifetimePointsEarned = newLifetime;
    account.tier = updatedTier;
    fallbackTransactions.push({
      id: 'tx_' + Date.now(),
      phone: cleanPhone,
      orderNumber,
      type: 'adjustment',
      points: -pointsToDeduct,
      balanceAfter: newCurrent,
      description: `Reversal of ${pointsToDeduct} points for cancelled Order #${orderNumber}`,
      createdAt: new Date().toISOString(),
    });

    return {
      pointsReversed: pointsToDeduct,
      newBalance: newCurrent,
      tier: updatedTier,
    };
  },

  /**
   * Redeem loyalty points for instant dining bill discount (1 point = ₹0.50)
   */
  async redeemPoints(
    phone: string,
    pointsToRedeem: number,
    orderNumber?: string,
    ctx?: LoyaltyAccessContext
  ): Promise<{ pointsRedeemed: number; discountAmount: number; remainingPoints: number }> {
    const cleanPhone = String(phone || '').trim();
    const points = Math.floor(Number(pointsToRedeem));

    if (!cleanPhone) throw new BadRequestError('Phone number is required');
    if (!Number.isFinite(points) || points <= 0) {
      throw new BadRequestError('Points to redeem must be greater than zero');
    }
    if (points < 100) {
      throw new BadRequestError('Minimum points redemption threshold is 100 points (₹50 discount)');
    }

    await authorizeLoyaltyAccess(cleanPhone, ctx);

    const discountAmount = Math.round(points * 0.5); // 1 pt = ₹0.50

    if (mongoose.connection.readyState === 1) {
      const updated = await LoyaltyAccount.findOneAndUpdate(
        { phone: cleanPhone, currentPoints: { $gte: points } },
        {
          $inc: {
            currentPoints: -points,
            lifetimePointsRedeemed: points,
          },
        },
        { new: true }
      ).lean();

      if (!updated) {
        const existing = await LoyaltyAccount.findOne({ phone: cleanPhone }).select('currentPoints').lean();
        if (!existing) {
          throw new BadRequestError('Loyalty account not found. Complete an order to earn points first.');
        }
        throw new BadRequestError(
          `Insufficient points. Current balance is ${existing.currentPoints} points, but attempted to redeem ${points}.`
        );
      }

      const remainingPoints = updated.currentPoints;
      await LoyaltyTransaction.create({
        loyaltyAccountId: updated._id,
        phone: cleanPhone,
        orderNumber,
        type: 'redeem',
        points: -points,
        balanceAfter: remainingPoints,
        description: `Redeemed ${points} points for ₹${discountAmount} discount${
          orderNumber ? ` on Order #${orderNumber}` : ''
        }`,
        performedBy: 'customer',
      }).catch(() => {});

      return {
        pointsRedeemed: points,
        discountAmount,
        remainingPoints,
      };
    }

    const account = await this.getOrCreateAccount(cleanPhone);
    if (account.currentPoints < points) {
      throw new BadRequestError(
        `Insufficient points. Current balance is ${account.currentPoints} points, but attempted to redeem ${points}.`
      );
    }

    const remainingPoints = account.currentPoints - points;
    account.currentPoints = remainingPoints;
    account.lifetimePointsRedeemed = (account.lifetimePointsRedeemed || 0) + points;
    fallbackTransactions.push({
      id: 'tx_' + Date.now(),
      phone: cleanPhone,
      orderNumber,
      type: 'redeem',
      points: -points,
      balanceAfter: remainingPoints,
      description: `Redeemed ${points} points for ₹${discountAmount} discount`,
      createdAt: new Date().toISOString(),
    });

    return {
      pointsRedeemed: points,
      discountAmount,
      remainingPoints,
    };
  },

  /**
   * Redeem a preconfigured reward voucher from the catalog (persists usable Offer code)
   */
  async redeemRewardVoucher(
    phone: string,
    voucherId: string,
    ctx?: LoyaltyAccessContext
  ): Promise<{ voucher: IRewardVoucher; promoCode: string; remainingPoints: number }> {
    const cleanPhone = String(phone || '').trim();
    const cleanVoucherId = String(voucherId || '').trim();

    if (!cleanPhone) throw new BadRequestError('Phone number is required');
    await authorizeLoyaltyAccess(cleanPhone, ctx);

    const voucher = REWARD_VOUCHERS.find((v) => v.id === cleanVoucherId && v.isActive);
    if (!voucher) {
      throw new NotFoundError(`Reward voucher '${cleanVoucherId}' not found`);
    }

    const promoCode = `${voucher.codePrefix}-${cleanPhone.slice(-4)}-${crypto.randomInt(1000, 10000)}`;

    if (mongoose.connection.readyState === 1) {
      const updated = await LoyaltyAccount.findOneAndUpdate(
        { phone: cleanPhone, currentPoints: { $gte: voucher.pointsCost } },
        {
          $inc: {
            currentPoints: -voucher.pointsCost,
            lifetimePointsRedeemed: voucher.pointsCost,
          },
        },
        { new: true }
      ).lean();

      if (!updated) {
        const existing = await LoyaltyAccount.findOne({ phone: cleanPhone }).select('currentPoints').lean();
        const available = existing?.currentPoints ?? 0;
        throw new BadRequestError(
          `Insufficient points for ${voucher.title}. Requires ${voucher.pointsCost} points, but you have ${available}.`
        );
      }

      const remainingPoints = updated.currentPoints;
      await Promise.all([
        Offer.create({
          code: promoCode,
          title: voucher.title,
          description: voucher.description,
          discountType: 'fixed',
          discountValue: voucher.discountValue,
          minOrderValue: voucher.minOrderValue,
          usageLimit: 1,
          usedCount: 0,
          applicableFulfillment: ['delivery', 'dine-in', 'pickup'],
          endDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          isActive: true,
        }).catch(() => {}),
        LoyaltyTransaction.create({
          loyaltyAccountId: updated._id,
          phone: cleanPhone,
          type: 'redeem',
          points: -voucher.pointsCost,
          balanceAfter: remainingPoints,
          description: `Redeemed voucher: ${voucher.title} (Promo Code: ${promoCode})`,
          metadata: { voucherId: voucher.id, promoCode },
          performedBy: 'customer',
        }).catch(() => {}),
      ]);

      return {
        voucher,
        promoCode,
        remainingPoints,
      };
    }

    const account = await this.getOrCreateAccount(cleanPhone);
    if (account.currentPoints < voucher.pointsCost) {
      throw new BadRequestError(
        `Insufficient points for ${voucher.title}. Requires ${voucher.pointsCost} points, but you have ${account.currentPoints}.`
      );
    }

    const remainingPoints = account.currentPoints - voucher.pointsCost;
    account.currentPoints = remainingPoints;
    account.lifetimePointsRedeemed = (account.lifetimePointsRedeemed || 0) + voucher.pointsCost;

    return {
      voucher,
      promoCode,
      remainingPoints,
    };
  },

  /**
   * Manual points adjustment by Staff / Superadmin
   */
  async manualPointsAdjustment(
    phone: string,
    pointsDelta: number,
    reason: string,
    staffUser?: any,
    customerName?: string
  ): Promise<any> {
    const cleanPhone = String(phone || '').trim();
    const cleanName = customerName ? String(customerName).trim() : '';
    const delta = Number(pointsDelta);
    if (!cleanPhone) throw new BadRequestError('Phone number is required');
    if (!delta || isNaN(delta)) throw new BadRequestError('Valid points delta is required');
    if (!reason?.trim()) throw new BadRequestError('Reason for points adjustment is required');

    const account = await this.getOrCreateAccount(cleanPhone, cleanName || undefined);
    const newBalance = Math.max(0, account.currentPoints + delta);
    const newLifetime = delta > 0 ? account.lifetimePointsEarned + delta : account.lifetimePointsEarned;
    const updatedTier = this.calculateTier(newLifetime);
    const nextCustomerName =
      cleanName ||
      (account.customerName && account.customerName !== 'Valued Guest' ? account.customerName : undefined);

    if (mongoose.connection.readyState === 1) {
      try {
        await LoyaltyAccount.updateOne(
          { phone: cleanPhone },
          {
            $set: {
              currentPoints: newBalance,
              lifetimePointsEarned: newLifetime,
              tier: updatedTier,
              ...(nextCustomerName ? { customerName: nextCustomerName } : {}),
            },
          }
        );

        await LoyaltyTransaction.create({
          loyaltyAccountId: account.id || account._id,
          phone: cleanPhone,
          type: 'adjustment',
          points: delta,
          balanceAfter: newBalance,
          description: `Staff adjustment: ${reason}`,
          performedBy: staffUser?.name || 'Hestiia Staff',
        });
      } catch (err: any) {
        console.warn(`[LoyaltyService] Mongo adjustment failed: ${err?.message}`);
      }
    }

    account.currentPoints = newBalance;
    account.lifetimePointsEarned = newLifetime;
    account.tier = updatedTier;

    return {
      phone: cleanPhone,
      adjustedPoints: delta,
      newBalance,
      tier: updatedTier,
      reason,
    };
  },

  /**
   * Reward vouchers catalog
   */
  async getRewardsCatalog(): Promise<{ vouchers: IRewardVoucher[]; tiers: typeof LOYALTY_TIER_RULES }> {
    return {
      vouchers: REWARD_VOUCHERS,
      tiers: LOYALTY_TIER_RULES,
    };
  },

  /**
   * Analytics breakdown for marketing & CRM
   */
  async getLoyaltyStats(): Promise<{
    totalEnrolled: number;
    tierBreakdown: Record<LoyaltyTier, number>;
    totalPointsIssued: number;
    totalPointsRedeemed: number;
    topLoyalMembers: any[];
  }> {
    if (mongoose.connection.readyState === 1) {
      try {
        const [facet] = await LoyaltyAccount.aggregate([
          {
            $facet: {
              tierCounts: [{ $group: { _id: '$tier', count: { $sum: 1 } } }],
              totals: [
                {
                  $group: {
                    _id: null,
                    totalEnrolled: { $sum: 1 },
                    totalIssued: { $sum: '$lifetimePointsEarned' },
                    totalRedeemed: { $sum: '$lifetimePointsRedeemed' },
                  },
                },
              ],
              topMembers: [
                { $sort: { lifetimePointsEarned: -1 } },
                { $limit: 5 },
                {
                  $project: {
                    _id: 0,
                    id: { $toString: '$_id' },
                    phone: 1,
                    customerName: 1,
                    tier: 1,
                    currentPoints: 1,
                    lifetimePointsEarned: 1,
                  },
                },
              ],
            },
          },
        ]);

        const tierMap: Record<string, number> = {};
        for (const row of facet?.tierCounts || []) {
          tierMap[row._id] = row.count;
        }

        return {
          totalEnrolled: facet?.totals?.[0]?.totalEnrolled || 0,
          tierBreakdown: {
            bronze: tierMap.bronze || 0,
            silver: tierMap.silver || 0,
            gold: tierMap.gold || 0,
            platinum: tierMap.platinum || 0,
          },
          totalPointsIssued: facet?.totals?.[0]?.totalIssued || 0,
          totalPointsRedeemed: facet?.totals?.[0]?.totalRedeemed || 0,
          topLoyalMembers: facet?.topMembers || [],
        };
      } catch (err: any) {
        console.warn(`[LoyaltyService] Mongo stats error: ${err?.message}`);
      }
    }

    return {
      totalEnrolled: fallbackAccounts.length,
      tierBreakdown: {
        bronze: fallbackAccounts.filter((a) => a.tier === 'bronze').length,
        silver: fallbackAccounts.filter((a) => a.tier === 'silver').length,
        gold: fallbackAccounts.filter((a) => a.tier === 'gold').length,
        platinum: fallbackAccounts.filter((a) => a.tier === 'platinum').length,
      },
      totalPointsIssued: fallbackAccounts.reduce((sum, a) => sum + a.lifetimePointsEarned, 0),
      totalPointsRedeemed: fallbackAccounts.reduce((sum, a) => sum + a.lifetimePointsRedeemed, 0),
      topLoyalMembers: fallbackAccounts.slice(0, 5).map((a: any) => ({
        id: a.id,
        customerName: a.customerName,
        tier: a.tier,
        currentPoints: a.currentPoints,
        lifetimePointsEarned: a.lifetimePointsEarned,
      })),
    };
  },

  /**
   * Health status
   */
  async getStatus() {
    return {
      module: 'loyalty',
      status: 'operational',
      activeTiers: ['bronze', 'silver', 'gold', 'platinum'],
      timestamp: new Date().toISOString(),
    };
  },
};

export default loyaltyService;
