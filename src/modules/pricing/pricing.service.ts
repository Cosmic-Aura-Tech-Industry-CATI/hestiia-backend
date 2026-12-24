import mongoose from 'mongoose';
import { PricingRule, type IPricingRuleDocument } from './pricing.model.js';
import { Setting } from '../settings/setting.model.js';
import { MenuItem } from '../menu/menu.model.js';
import { LoyaltyAccount } from '../loyalty/loyalty.model.js';
import { offersService } from '../offers/offers.service.js';
import { deliveryService } from '../delivery/delivery.service.js';
import { taxService } from '../tax/tax.service.js';
import { escapeRegex } from '../../shared/utils/index.js';
import {
  isValidCoordinates,
  calculateRoadDistanceKm,
  calculateDeliveryFeeByDistance,
} from '../../shared/utils/distance.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import type {
  IPricingRule,
  BillQuoteRequest,
  BillQuoteBreakdown,
} from './pricing.interface.js';

function pickPricingRuleFields(data: Partial<IPricingRule>): Partial<IPricingRule> {
  const allowed: (keyof IPricingRule)[] = [
    'name',
    'ruleType',
    'description',
    'rate',
    'isPercentage',
    'applicableFulfillment',
    'minOrderValue',
    'timeWindow',
    'isActive',
    'priority',
  ];
  const out: Partial<IPricingRule> = {};
  for (const key of allowed) {
    if (data[key] !== undefined) {
      (out as any)[key] = data[key];
    }
  }
  return out;
}

// Pre-seeded standard restaurant pricing & tax rules
const defaultPricingRules: IPricingRule[] = [
  {
    name: 'Central GST (CGST)',
    ruleType: 'tax',
    description: 'Central Goods & Services Tax (2.5%)',
    rate: 2.5,
    isPercentage: true,
    applicableFulfillment: ['delivery', 'dine-in', 'pickup'],
    isActive: true,
    priority: 1,
  },
  {
    name: 'State GST (SGST)',
    ruleType: 'tax',
    description: 'State Goods & Services Tax (2.5%)',
    rate: 2.5,
    isPercentage: true,
    applicableFulfillment: ['delivery', 'dine-in', 'pickup'],
    isActive: true,
    priority: 2,
  },
  {
    name: 'Eco-Friendly Food Packaging',
    ruleType: 'packaging',
    description: 'Tamper-evident bio-degradable meal container packaging fee',
    rate: 25,
    isPercentage: false,
    applicableFulfillment: ['delivery', 'pickup'],
    isActive: true,
    priority: 5,
  },
  {
    name: 'Discretionary Hospitality Service Charge',
    ruleType: 'service_charge',
    description: 'Fine dining staff gratuity & hospitality fee for table service',
    rate: 5,
    isPercentage: true,
    applicableFulfillment: ['dine-in'],
    isActive: false, // Optional / toggled by restaurant manager
    priority: 8,
  },
];

let fallbackRulesStore: any[] = [
  ...defaultPricingRules.map((r, i) => ({ id: 'rule_' + (i + 1), ...r })),
];

export const pricingService = {
  /**
   * Universal Bill Calculation Engine
   * Computes subtotal, taxes (CGST/SGST), packaging, delivery, discounts, and roundoff
   */
  async calculateBillQuote(req: BillQuoteRequest): Promise<BillQuoteBreakdown> {
    if (!req.items || !Array.isArray(req.items) || req.items.length === 0) {
      throw new BadRequestError('Items array cannot be empty for quote calculation');
    }

    const fulfillmentType = req.fulfillmentType || 'delivery';

    // 1. Server-verified MenuItem pricing & Integer Paise Subtotal
    let subtotalPaise = 0;
    let mrpSubtotalPaise = 0;
    let itemCount = 0;

    const rawDishIds = req.items.map((i) => String(i.dishId || '').trim()).filter(Boolean);
    const validIds = rawDishIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const slugs = rawDishIds.filter((id) => !mongoose.Types.ObjectId.isValid(id));
    const itemNames = req.items.map((i) => String(i.name || '').trim()).filter(Boolean);

    const dishMap = new Map<string, any>();
    if (mongoose.connection.readyState === 1) {
      const orClauses: any[] = [];
      if (validIds.length > 0) orClauses.push({ _id: { $in: validIds } });
      if (slugs.length > 0) orClauses.push({ slug: { $in: slugs } });
      if (itemNames.length > 0) {
        orClauses.push({ name: { $in: itemNames.map((n) => new RegExp(`^${escapeRegex(n)}$`, 'i')) } });
      }
      if (orClauses.length > 0) {
        const dishes = await MenuItem.find({ $or: orClauses }).select('name slug price isMrp available').lean();
        for (const d of dishes) {
          if (d._id) dishMap.set(d._id.toString(), d);
          if (d.slug) dishMap.set(d.slug.toLowerCase(), d);
          if (d.name) dishMap.set(d.name.toLowerCase(), d);
        }
      }
    }

    for (const item of req.items) {
      const qtyRaw = Number(item.quantity ?? 1);
      if (!Number.isFinite(qtyRaw) || qtyRaw < 1 || qtyRaw > 99) {
        throw new BadRequestError('Item quantity must be between 1 and 99.');
      }
      const qty = Math.floor(qtyRaw);
      const idKey = String(item.dishId || '').trim();
      const nameKey = String(item.name || '').trim().toLowerCase();
      const matchedDish =
        (idKey && (dishMap.get(idKey) || dishMap.get(idKey.toLowerCase()))) ||
        (nameKey && dishMap.get(nameKey));

      let verifiedPrice = 0;
      if (matchedDish) {
        if (matchedDish.available === false) {
          throw new BadRequestError(`'${matchedDish.name}' is currently unavailable.`);
        }
        verifiedPrice = Number(matchedDish.price) || 0;
      } else if (idKey && mongoose.connection.readyState === 1) {
        throw new BadRequestError(`Dish '${idKey}' not found in active menu.`);
      } else {
        verifiedPrice = Math.max(0, Number(item.price) || 0);
      }

      const itemTotalPaise = Math.round(verifiedPrice * 100) * qty;
      subtotalPaise += itemTotalPaise;
      if (matchedDish?.isMrp) {
        mrpSubtotalPaise += itemTotalPaise;
      }
      itemCount += qty;
    }

    // 2. Packaging Surcharge (Delivery and Takeaway orders)
    let packagingPaise = 0;
    if (['delivery', 'pickup'].includes(fulfillmentType)) {
      packagingPaise = Math.round(25 * 100); // Standard ₹25 packaging
    }

    // 3. Promotional Coupon / Discount Calculation
    let discountPaise = 0;
    let appliedCoupon: string | undefined = undefined;

    if (req.couponCode && req.couponCode.trim()) {
      try {
        const offerResult = await offersService.validateAndCalculateDiscount(
          req.couponCode.trim(),
          subtotalPaise,
          fulfillmentType
        );
        discountPaise = offerResult.discountPaise;
        appliedCoupon = offerResult.code;
      } catch (err: any) {
        throw new BadRequestError(err.message || 'Invalid coupon applied');
      }
    }

    // 4. Loyalty Points Redemption Discount (verified against LoyaltyAccount; 1 point = ₹0.50 = 50 paise)
    if (req.loyaltyPointsToRedeem && req.loyaltyPointsToRedeem > 0) {
      const pointsRequested = Math.floor(Number(req.loyaltyPointsToRedeem));
      if (!Number.isFinite(pointsRequested) || pointsRequested <= 0) {
        throw new BadRequestError('Loyalty points to redeem must be a positive integer.');
      }
      const phone = String(req.customerPhone || req.phone || '').trim();
      if (!phone) {
        throw new BadRequestError('Phone number is required to validate loyalty points redemption.');
      }
      if (mongoose.connection.readyState === 1) {
        const account = await LoyaltyAccount.findOne({ phone }).select('currentPoints').lean();
        if (!account || account.currentPoints < pointsRequested) {
          throw new BadRequestError('Insufficient loyalty points balance for this redemption.');
        }
      }
      const loyaltyDiscountPaise = Math.round(pointsRequested * 50);
      discountPaise += loyaltyDiscountPaise;
    }

    // Ensure discount does not exceed subtotal + packaging
    discountPaise = Math.min(subtotalPaise + packagingPaise, discountPaise);

    // 5. Delivery Fee Calculation (Distance-based FREE within 2 km, ₹10/km beyond 2 km)
    let deliveryFeePaise = 0;
    let distanceKm: number | undefined;
    let isFreeDelivery = false;
    let deliveryChargeReason: string | undefined;

    if (fulfillmentType === 'delivery') {
      if (isValidCoordinates(req.customerLat, req.customerLng)) {
        const computedDist = calculateRoadDistanceKm(Number(req.customerLat), Number(req.customerLng));
        const feeResult = calculateDeliveryFeeByDistance(computedDist);
        distanceKm = feeResult.distanceKm;
        isFreeDelivery = feeResult.isFreeDelivery;
        deliveryChargeReason = feeResult.reason;
        deliveryFeePaise = Math.round(feeResult.deliveryFee * 100);
      } else {
        let baseFee = 40;
        if (req.pincode) {
          try {
            const serviceability = await deliveryService.checkServiceability(req.pincode);
            if (serviceability.serviceable) {
              baseFee = serviceability.deliveryFee;
            }
          } catch {}
        } else {
          try {
            if (mongoose.connection.readyState === 1) {
              const settings = await Setting.findOne().lean();
              if (settings?.deliveryFee !== undefined) {
                baseFee = settings.deliveryFee;
              }
            }
          } catch {}
        }
        deliveryFeePaise = Math.round(baseFee * 100);
        deliveryChargeReason = 'Default delivery charge (share location to check FREE 2 km delivery)';
      }
    } else {
      isFreeDelivery = true;
      deliveryChargeReason = 'No delivery fee for pickup / dine-in';
    }

    // 6. Taxable Base Calculation (exclude MRP items which are already tax-inclusive)
    const taxableItemsPaise = Math.max(0, subtotalPaise - mrpSubtotalPaise);
    const taxablePaise = Math.max(0, taxableItemsPaise + packagingPaise - discountPaise);

    // 7. Dynamic Taxes via TaxService (CGST + SGST)
    const taxConfig = await taxService.getConfig();
    const cgstPaise = Math.round((taxablePaise * taxConfig.cgstPercent) / 100);
    const sgstPaise = Math.round((taxablePaise * taxConfig.sgstPercent) / 100);
    const totalTaxPaise = cgstPaise + sgstPaise;

    // 8. Service Charge (Dine-in only if enabled)
    let serviceChargePaise = 0;
    if (fulfillmentType === 'dine-in') {
      const activeRules = await this.getActiveRules();
      const scRule = activeRules.find((r) => r.ruleType === 'service_charge' && r.isActive);
      if (scRule) {
        serviceChargePaise = Math.round((taxablePaise * scRule.rate) / 100);
      }
    }

    // 9. Grand Total & Mathematical Roundoff
    const rawTotalPaise = taxablePaise + totalTaxPaise + deliveryFeePaise + serviceChargePaise;
    const roundedRupees = Math.round(rawTotalPaise / 100);
    const finalGrandTotalPaise = roundedRupees * 100;
    const roundOffRupees = roundedRupees - rawTotalPaise / 100;

    return {
      subtotal: subtotalPaise / 100,
      subtotalPaise,
      packagingCharge: packagingPaise / 100,
      packagingChargePaise: packagingPaise,
      deliveryFee: deliveryFeePaise / 100,
      deliveryFeePaise,
      distanceKm,
      isFreeDelivery,
      deliveryChargeReason,
      discount: discountPaise / 100,
      discountPaise,
      appliedCoupon,
      taxableAmount: taxablePaise / 100,
      taxableAmountPaise: taxablePaise,
      cgst: cgstPaise / 100,
      cgstPaise,
      sgst: sgstPaise / 100,
      sgstPaise,
      totalTax: totalTaxPaise / 100,
      totalTaxPaise,
      serviceCharge: serviceChargePaise / 100,
      serviceChargePaise,
      roundOff: Number(roundOffRupees.toFixed(2)),
      grandTotal: roundedRupees,
      grandTotalPaise: finalGrandTotalPaise,
      currency: 'INR',
      currencySymbol: '₹',
      itemCount,
    };
  },

  /**
   * Retrieve active pricing and tax rules
   */
  async getActiveRules(): Promise<IPricingRule[]> {
    if (mongoose.connection.readyState === 1) {
      try {
        const rules = await PricingRule.find({ isActive: true }).sort({ priority: 1 }).lean();
        if (rules && rules.length > 0) return rules;

        // Auto-seed Atlas if collection is fresh
        await PricingRule.insertMany(defaultPricingRules).catch(() => {});
        return defaultPricingRules;
      } catch (err: any) {
        console.warn(`[PricingService] Mongo getActiveRules error: ${err?.message}`);
      }
    }
    return fallbackRulesStore.filter((r) => r.isActive);
  },

  /**
   * Retrieve all rules for admin configuration
   */
  async getAllRules(): Promise<IPricingRule[]> {
    if (mongoose.connection.readyState === 1) {
      try {
        const rules = await PricingRule.find().sort({ priority: 1 }).lean();
        if (rules && rules.length > 0) return rules;
      } catch {}
    }
    return fallbackRulesStore;
  },

  /**
   * Create a new pricing / tax rule (Superadmin / Manager)
   */
  async createRule(ruleData: Partial<IPricingRule>): Promise<any> {
    const name = String(ruleData.name || '').trim();
    if (!name) throw new BadRequestError('Rule name is required');
    if (!ruleData.ruleType) throw new BadRequestError('Rule type is required');
    if (ruleData.rate === undefined || isNaN(Number(ruleData.rate))) {
      throw new BadRequestError('Valid rule rate is required');
    }

    const safeInput = pickPricingRuleFields(ruleData);
    const payload: Partial<IPricingRule> = {
      ...safeInput,
      name,
      rate: Number(ruleData.rate),
      isActive: ruleData.isActive !== undefined ? Boolean(ruleData.isActive) : true,
      priority: Number(ruleData.priority) || 10,
    };

    let doc: any = null;
    if (mongoose.connection.readyState === 1) {
      doc = await PricingRule.create(payload);
    }

    const memDoc = {
      id: 'rule_' + Date.now(),
      ...payload,
      createdAt: new Date().toISOString(),
    };
    fallbackRulesStore.push(memDoc);

    return doc || memDoc;
  },

  /**
   * Update existing pricing rule
   */
  async updateRule(id: string, updateData: Partial<IPricingRule>): Promise<any> {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new BadRequestError('Rule ID is required');

    const safeUpdates = pickPricingRuleFields(updateData);
    let updatedDoc: any = null;
    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(cleanId)) {
      updatedDoc = await PricingRule.findByIdAndUpdate(
        cleanId,
        { $set: safeUpdates },
        { new: true, runValidators: true }
      ).lean();
    }

    const idx = fallbackRulesStore.findIndex((r) => r.id === cleanId);
    if (idx !== -1) {
      fallbackRulesStore[idx] = { ...fallbackRulesStore[idx], ...safeUpdates, updatedAt: new Date().toISOString() };
      if (!updatedDoc) updatedDoc = fallbackRulesStore[idx];
    }

    if (!updatedDoc) throw new NotFoundError(`Pricing rule #${cleanId} not found`);
    return updatedDoc;
  },

  /**
   * Delete pricing rule
   */
  async deleteRule(id: string): Promise<boolean> {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new BadRequestError('Rule ID is required');

    let deleted = false;
    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(cleanId)) {
      const res = await PricingRule.findByIdAndDelete(cleanId);
      if (res) deleted = true;
    }

    const idx = fallbackRulesStore.findIndex((r) => r.id === cleanId);
    if (idx !== -1) {
      fallbackRulesStore.splice(idx, 1);
      deleted = true;
    }

    if (!deleted) throw new NotFoundError(`Pricing rule #${cleanId} not found`);
    return true;
  },

  /**
   * Instant tax estimation helper (dynamic rate via TaxService)
   */
  async getTaxEstimate(amount: number): Promise<{ taxableAmount: number; cgst: number; sgst: number; totalTax: number }> {
    const amt = Math.max(0, Number(amount) || 0);
    const config = await taxService.getConfig();
    const cgst = Number(((amt * config.cgstPercent) / 100).toFixed(2));
    const sgst = Number(((amt * config.sgstPercent) / 100).toFixed(2));
    return {
      taxableAmount: amt,
      cgst,
      sgst,
      totalTax: Number((cgst + sgst).toFixed(2)),
    };
  },

  /**
   * Module health status
   */
  async getStatus() {
    return {
      module: 'pricing',
      status: 'operational',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'fallback-store',
      gstRate: '5% (2.5% CGST + 2.5% SGST)',
      timestamp: new Date().toISOString(),
    };
  },
};

export default pricingService;
