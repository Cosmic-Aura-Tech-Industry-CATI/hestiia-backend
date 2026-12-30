import mongoose from 'mongoose';
import { db } from '../../shared/config/db.js';
import { cache } from '../../config/redis.js';
import { Setting } from './setting.model.js';

const SETTINGS_CACHE_KEY = 'restaurant_settings_doc';

const ALLOWED_SETTING_KEYS = [
  'restaurantName',
  'tagline',
  'eyebrow',
  'description',
  'address',
  'phone',
  'whatsapp',
  'email',
  'openingHours',
  'timezone',
  'currency',
  'currencySymbol',
  'taxRatePercent',
  'packagingCharge',
  'deliveryFee',
  'freeDeliveryRadiusKm',
  'extraKmDeliveryCharge',
  'roadDistanceMultiplier',
  'serviceChargePercent',
  'minOrderValue',
  'orderAcceptanceEnabled',
  'tableReservationEnabled',
  'scheduledClosureEnabled',
  'scheduledClosureDate',
  'scheduledClosureReason',
  'zomatoRating',
  'socialInstagram',
  'socialFacebook',
] as const;

export const settingsService = {
  async getPublicSettings() {
    const s = await this.getAdminSettings();
    return {
      restaurantName: s.restaurantName,
      tagline: s.tagline,
      eyebrow: s.eyebrow,
      description: s.description,
      address: s.address,
      phone: s.phone,
      whatsapp: s.whatsapp,
      email: s.email,
      openingHours: s.openingHours,
      timezone: s.timezone || 'Asia/Kolkata',
      currencySymbol: s.currencySymbol,
      taxRatePercent: s.taxRatePercent,
      packagingCharge: s.packagingCharge ?? 25,
      deliveryFee: s.deliveryFee,
      freeDeliveryRadiusKm: s.freeDeliveryRadiusKm ?? 2,
      extraKmDeliveryCharge: s.extraKmDeliveryCharge ?? 10,
      roadDistanceMultiplier: s.roadDistanceMultiplier ?? 1.25,
      serviceChargePercent: s.serviceChargePercent ?? 0,
      minOrderValue: s.minOrderValue,
      orderAcceptanceEnabled: s.orderAcceptanceEnabled,
      tableReservationEnabled: s.tableReservationEnabled,
      scheduledClosureEnabled: Boolean(s.scheduledClosureEnabled),
      scheduledClosureDate: s.scheduledClosureDate || '',
      scheduledClosureReason: s.scheduledClosureReason || '',
      zomatoRating: s.zomatoRating,
      socialInstagram: s.socialInstagram,
      socialFacebook: s.socialFacebook,
    };
  },

  async getAdminSettings() {
    if (mongoose.connection.readyState === 1) {
      const cached = await cache.get(SETTINGS_CACHE_KEY);
      if (cached) return cached as any;

      try {
        let doc = await Setting.findOne().lean();
        if (!doc) {
          doc = (await Setting.create(db.getState().settings)).toJSON() as any;
        }
        if (doc) {
          await cache.set(SETTINGS_CACHE_KEY, doc, 60);
          return doc as any;
        }
      } catch {}
    }
    return db.getState().settings;
  },

  async updateSettings(updates: any, username = 'admin') {
    const cleanUpdates: any = {};
    for (const key of ALLOWED_SETTING_KEYS) {
      if (updates?.[key] !== undefined) {
        cleanUpdates[key] = updates[key];
      }
    }
    if (cleanUpdates.taxRatePercent !== undefined) cleanUpdates.taxRatePercent = Math.max(0, Number(cleanUpdates.taxRatePercent));
    if (cleanUpdates.packagingCharge !== undefined) cleanUpdates.packagingCharge = Math.max(0, Number(cleanUpdates.packagingCharge));
    if (cleanUpdates.deliveryFee !== undefined) cleanUpdates.deliveryFee = Math.max(0, Number(cleanUpdates.deliveryFee));
    if (cleanUpdates.freeDeliveryRadiusKm !== undefined) {
      cleanUpdates.freeDeliveryRadiusKm = Math.max(0, Number(cleanUpdates.freeDeliveryRadiusKm));
    }
    if (cleanUpdates.extraKmDeliveryCharge !== undefined) {
      cleanUpdates.extraKmDeliveryCharge = Math.max(0, Number(cleanUpdates.extraKmDeliveryCharge));
    }
    if (cleanUpdates.roadDistanceMultiplier !== undefined) {
      const m = Number(cleanUpdates.roadDistanceMultiplier);
      cleanUpdates.roadDistanceMultiplier = Number.isFinite(m) && m >= 1 ? m : 1.25;
    }
    if (cleanUpdates.serviceChargePercent !== undefined) {
      cleanUpdates.serviceChargePercent = Math.max(0, Number(cleanUpdates.serviceChargePercent));
    }
    if (cleanUpdates.minOrderValue !== undefined) cleanUpdates.minOrderValue = Math.max(0, Number(cleanUpdates.minOrderValue));
    if (cleanUpdates.orderAcceptanceEnabled !== undefined) {
      cleanUpdates.orderAcceptanceEnabled = Boolean(cleanUpdates.orderAcceptanceEnabled);
    }
    if (cleanUpdates.tableReservationEnabled !== undefined) {
      cleanUpdates.tableReservationEnabled = Boolean(cleanUpdates.tableReservationEnabled);
    }
    if (cleanUpdates.scheduledClosureEnabled !== undefined) {
      cleanUpdates.scheduledClosureEnabled = Boolean(cleanUpdates.scheduledClosureEnabled);
    }
    if (cleanUpdates.scheduledClosureDate !== undefined) {
      cleanUpdates.scheduledClosureDate = String(cleanUpdates.scheduledClosureDate || '').trim();
    }
    if (cleanUpdates.scheduledClosureReason !== undefined) {
      cleanUpdates.scheduledClosureReason = String(cleanUpdates.scheduledClosureReason || '').trim();
    }

    let updatedSettings: any = null;
    if (mongoose.connection.readyState === 1) {
      try {
        updatedSettings = await Setting.findOneAndUpdate(
          {},
          { $set: cleanUpdates },
          { new: true, upsert: true, setDefaultsOnInsert: true }
        ).lean();
      } catch {}
    }
    await cache.del(SETTINGS_CACHE_KEY);
    await cache.del('delivery_zones_list');

    db.updateState((s) => {
      s.settings = {
        ...s.settings,
        ...cleanUpdates,
      };
      if (!updatedSettings) updatedSettings = s.settings;
    });

    db.logAudit('UPDATE_SETTINGS', username, 'Updated restaurant settings and operating configuration');
    return updatedSettings;
  },
};
