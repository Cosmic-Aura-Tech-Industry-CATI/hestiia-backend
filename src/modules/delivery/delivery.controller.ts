import { Request, Response } from 'express';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { sendSuccess, sendCreated } from '../../shared/responses/index.js';
import { deliveryService } from './delivery.service.js';
import { Setting } from '../settings/setting.model.js';
import {
  geocodeAddress,
  calculateRoadDistanceKm,
  calculateDeliveryFeeByDistance,
} from '../../shared/utils/distance.js';
import mongoose from 'mongoose';

export const checkServiceability = catchAsync(async (req: Request, res: Response) => {
  const pincode = req.query.pincode || req.body?.pincode;
  const address = req.query.address || req.body?.address;
  const result = await deliveryService.checkServiceability(pincode as string, address as string);
  sendSuccess(res, result);
});

export const geocodeLocation = catchAsync(async (req: Request, res: Response) => {
  const address = typeof req.query.address === 'string' ? req.query.address.trim() : '';
  const pincode = typeof req.query.pincode === 'string' ? req.query.pincode.trim() : '';

  let liveSettings: any = null;
  if (mongoose.connection.readyState === 1) {
    try {
      liveSettings = await Setting.findOne().lean();
    } catch {}
  }
  const freeRadiusKm = Math.max(0, Number(liveSettings?.freeDeliveryRadiusKm ?? 2));
  const extraKmCharge = Math.max(0, Number(liveSettings?.extraKmDeliveryCharge ?? 10));
  const roadMultiplier = Number(liveSettings?.roadDistanceMultiplier ?? 1.25);
  const defaultFee = Math.max(0, Number(liveSettings?.deliveryFee ?? 40));

  const geo = await geocodeAddress(address, pincode);
  if (!geo) {
    sendSuccess(res, {
      found: false,
      deliveryFee: defaultFee,
      freeDeliveryRadiusKm: freeRadiusKm,
      extraKmDeliveryCharge: extraKmCharge,
      isFreeDelivery: defaultFee === 0,
      reason: `Could not auto-detect exact distance — using default fee ₹${defaultFee}`,
    });
    return;
  }

  const distanceKm = calculateRoadDistanceKm(geo.lat, geo.lng, undefined, undefined, roadMultiplier);
  const feeResult = calculateDeliveryFeeByDistance(distanceKm, freeRadiusKm, extraKmCharge);

  sendSuccess(res, {
    found: true,
    lat: geo.lat,
    lng: geo.lng,
    displayName: geo.displayName,
    distanceKm: feeResult.distanceKm,
    deliveryFee: feeResult.deliveryFee,
    isFreeDelivery: feeResult.isFreeDelivery,
    freeDeliveryRadiusKm: freeRadiusKm,
    extraKmDeliveryCharge: extraKmCharge,
    reason: feeResult.reason,
  });
});

export const assignRider = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const result = await deliveryService.assignRider(orderNumber, req.body, (req as any).user);
  sendCreated(res, { assignment: result }, 'Rider assigned to order successfully');
});

export const updateTrackingStatus = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const { status, location, notes } = req.body;
  const result = await deliveryService.updateTrackingStatus(orderNumber, status, location, notes);
  sendSuccess(res, { tracking: result }, 200, 'Tracking status updated successfully');
});

export const verifyDeliveryOtp = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const { otp } = req.body;
  const result = await deliveryService.verifyDeliveryOtp(orderNumber, otp);
  sendSuccess(res, { tracking: result }, 200, 'Delivery confirmed via OTP successfully');
});

export const getDeliveryByOrder = catchAsync(async (req: Request, res: Response) => {
  const orderNumber = Array.isArray(req.params.orderNumber)
    ? req.params.orderNumber[0]
    : req.params.orderNumber;
  const headerToken = req.headers['x-tracking-token'];
  const trackingToken =
    (typeof req.query.token === 'string' && req.query.token) ||
    (Array.isArray(headerToken) ? headerToken[0] : headerToken) ||
    undefined;
  const phone = typeof req.query.phone === 'string' ? req.query.phone : undefined;
  const result = await deliveryService.getDeliveryByOrder(orderNumber, {
    user: (req as any).user,
    guestId: req.guestId,
    phone,
    trackingToken,
  });
  sendSuccess(res, { tracking: result });
});

export const getAllDeliveries = catchAsync(async (req: Request, res: Response) => {
  const result = await deliveryService.getAllDeliveries(req.query);
  sendSuccess(res, result);
});

export const getDeliveryStats = catchAsync(async (_req: Request, res: Response) => {
  const stats = await deliveryService.getDeliveryStats();
  sendSuccess(res, { stats });
});

export const getDeliveryZones = catchAsync(async (_req: Request, res: Response) => {
  const zones = await deliveryService.getDeliveryZones();
  sendSuccess(res, { zones });
});

export const updateDeliveryZones = catchAsync(async (req: Request, res: Response) => {
  const zones = await deliveryService.updateDeliveryZones(req.body.zones);
  sendSuccess(res, { zones }, 200, 'Delivery zones updated successfully');
});

export const getStatus = catchAsync(async (_req: Request, res: Response) => {
  const status = await deliveryService.getStatus();
  sendSuccess(res, status);
});

export const getRiders = catchAsync(async (_req: Request, res: Response) => {
  const riders = await deliveryService.getRiders();
  sendSuccess(res, { riders });
});

export const createRider = catchAsync(async (req: Request, res: Response) => {
  const rider = await deliveryService.createRider(req.body);
  sendCreated(res, { rider }, 'Delivery rider saved successfully');
});

export const deleteRider = catchAsync(async (req: Request, res: Response) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const result = await deliveryService.deleteRider(id);
  sendSuccess(res, result, 200, 'Delivery rider removed successfully');
});
