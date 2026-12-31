import mongoose from 'mongoose';
import crypto from 'crypto';
import { DeliveryAssignment, DeliveryRider, type IDeliveryAssignmentDocument } from './delivery.model.js';
import { Order } from '../orders/order.model.js';
import { Customer } from '../customers/customer.model.js';
import { authorizeOrderAccess, type OrderAccessContext } from '../orders/orders.service.js';
import { Setting } from '../settings/setting.model.js';
import { db } from '../../shared/config/store.js';
import { cache } from '../../config/redis.js';
import { broadcast } from '../../sockets/socketServer.js';
import { eventBus, DOMAIN_EVENTS } from '../../events/eventBus.js';
import { emailService } from '../../shared/services/email.service.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import type {
  IDeliveryZone,
  IDeliveryAssignment,
  IDeliveryRider,
  DeliveryTrackingStatus,
  ServiceabilityCheckResult,
} from './delivery.interface.js';

// Default delivery zones for dining radius
let deliveryZones: IDeliveryZone[] = [
  {
    id: 'zone_central',
    name: 'Sector 18 & Royal Boulevard (0-3 km)',
    pincodes: ['226001', '226010', '226016'],
    minOrderValue: 249,
    deliveryFee: 30,
    estimatedMinutes: 30,
    isActive: true,
  },
  {
    id: 'zone_suburban',
    name: 'Gomti Nagar & Aliganj (3-7 km)',
    pincodes: ['226020', '226024', '226028'],
    minOrderValue: 399,
    deliveryFee: 50,
    estimatedMinutes: 45,
    isActive: true,
  },
  {
    id: 'zone_outer',
    name: 'Outer Metro Express Zone (7-12 km)',
    pincodes: ['226012', '226021', '226025'],
    minOrderValue: 599,
    deliveryFee: 80,
    estimatedMinutes: 60,
    isActive: true,
  },
];

const fallbackDeliveriesStore: IDeliveryAssignment[] = [];
const fallbackRidersStore: IDeliveryRider[] = [];

export const deliveryService = {
  /**
   * Check if delivery is serviceable to customer pincode & calculate fee
   */
  async checkServiceability(pincode: string, _address?: string): Promise<ServiceabilityCheckResult> {
    const cleanPincode = String(pincode || '').trim();
    if (!cleanPincode) {
      throw new BadRequestError('Pincode is required to check delivery serviceability');
    }

    const zones = await this.getDeliveryZones();
    const matchedZone = zones.find(
      (z) => z.isActive && z.pincodes.includes(cleanPincode)
    );

    if (matchedZone) {
      return {
        serviceable: true,
        pincode: cleanPincode,
        zoneName: matchedZone.name,
        deliveryFee: matchedZone.deliveryFee,
        minOrderValue: matchedZone.minOrderValue,
        estimatedMinutes: matchedZone.estimatedMinutes,
        message: `Delivery available in ${matchedZone.name}. Estimated delivery in ${matchedZone.estimatedMinutes} mins.`,
      };
    }

    // Default restaurant settings check (cached for 60s)
    let defaultFee = 40;
    let minOrder = 299;
    try {
      if (mongoose.connection.readyState === 1) {
        let settings = await cache.get('restaurant_settings_doc');
        if (!settings) {
          settings = await Setting.findOne().lean();
          if (settings) {
            await cache.set('restaurant_settings_doc', settings, 60);
          }
        }
        if (settings) {
          defaultFee = settings.deliveryFee ?? defaultFee;
          minOrder = settings.minOrderValue ?? minOrder;
        }
      }
    } catch {}

    // Pincode is not in configured priority zones
    return {
      serviceable: false,
      pincode: cleanPincode,
      deliveryFee: defaultFee,
      minOrderValue: minOrder,
      estimatedMinutes: 60,
      message: `We currently do not offer standard express delivery to pincode ${cleanPincode}. Please select Pickup or Dine-In.`,
    };
  },

  /**
   * Assign a delivery rider to an order and dispatch tracking events
   */
  async assignRider(
    orderNumber: string,
    riderData: {
      riderName: string;
      riderPhone: string;
      vehicleNumber?: string;
      estimatedMinutes?: number;
      deliveryNotes?: string;
    },
    staffUser?: any
  ): Promise<any> {
    const cleanOrderNumber = String(orderNumber || '').trim();
    if (!cleanOrderNumber) {
      throw new BadRequestError('Order number is required');
    }
    if (!riderData.riderName?.trim()) {
      throw new BadRequestError('Rider name is required');
    }
    if (!riderData.riderPhone?.trim()) {
      throw new BadRequestError('Rider phone is required');
    }

    let orderDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      orderDoc = await Order.findOne({ orderNumber: cleanOrderNumber }).lean();
    }
    if (!orderDoc) {
      const state = db.getState();
      orderDoc = state.orders.find((o) => o.orderNumber === cleanOrderNumber);
    }
    if (!orderDoc) {
      throw new NotFoundError(`Order #${cleanOrderNumber} not found`);
    }
    const statusLower = String(orderDoc.orderStatus || '').toLowerCase();
    if (statusLower === 'cancelled' || statusLower === 'completed') {
      throw new BadRequestError(`Cannot assign a delivery rider to a ${statusLower} order.`);
    }

    // Generate cryptographically random 4-digit customer delivery confirmation OTP
    const deliveryOtp = crypto.randomInt(1000, 10000).toString();
    const estMinutes = Number(riderData.estimatedMinutes) || 35;
    const estimatedArrival = new Date(Date.now() + estMinutes * 60000);

    const assignmentPayload: Partial<IDeliveryAssignment> = {
      orderNumber: cleanOrderNumber,
      riderName: riderData.riderName.trim(),
      riderPhone: riderData.riderPhone.trim(),
      vehicleNumber: riderData.vehicleNumber?.trim() || '',
      trackingStatus: 'assigned',
      destinationAddress: orderDoc.deliveryAddress || 'Delivery Address',
      customerName: orderDoc.customerName || '',
      customerPhone: orderDoc.customerPhone || '',
      estimatedArrival,
      deliveryNotes: riderData.deliveryNotes?.trim() || '',
      otp: deliveryOtp,
      assignedBy: staffUser?.name || staffUser?.email || staffUser?.id || 'Staff',
    };

    let savedDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      try {
        savedDoc = await DeliveryAssignment.findOneAndUpdate(
          { orderNumber: cleanOrderNumber },
          { $set: assignmentPayload },
          { new: true, upsert: true }
        ).lean();

        // Advance Order Status to ready_for_pickup, append statusHistory, and notify subscribers
        const actorName = assignmentPayload.assignedBy || 'Staff';
        const now = new Date();
        const shouldAdvanceOrder = !['ready_for_pickup', 'out_for_delivery', 'completed', 'cancelled'].includes(
          String(orderDoc.orderStatus || '')
        );
        const orderUpdateOp: Record<string, any> = {
          $set: {
            deliveryPersonnel: {
              name: assignmentPayload.riderName,
              phone: assignmentPayload.riderPhone,
              vehicleNumber: assignmentPayload.vehicleNumber,
            },
            ...(shouldAdvanceOrder ? { orderStatus: 'ready_for_pickup' } : {}),
          },
        };
        if (shouldAdvanceOrder) {
          orderUpdateOp.$push = {
            statusHistory: {
              status: 'ready_for_pickup',
              timestamp: now,
              actor: actorName,
              note: `Delivery partner ${assignmentPayload.riderName} (${assignmentPayload.riderPhone}) assigned`,
            },
          };
        }
        const updatedOrder = await Order.findOneAndUpdate(
          { orderNumber: cleanOrderNumber },
          orderUpdateOp,
          { new: true }
        ).lean();

        if (shouldAdvanceOrder && updatedOrder) {
          db.updateState((s) => {
            const target = s.orders.find((o) => o.orderNumber === cleanOrderNumber);
            if (target) {
              target.orderStatus = 'ready_for_pickup';
              target.updatedAt = now.toISOString();
              target.statusHistory.push({
                status: 'ready_for_pickup',
                timestamp: now,
                actor: actorName,
                note: `Delivery partner ${assignmentPayload.riderName} (${assignmentPayload.riderPhone}) assigned`,
              } as any);
            }
          });
          eventBus.emitEvent(DOMAIN_EVENTS.ORDER_STATUS_CHANGED, {
            order: updatedOrder,
            previousStatus: orderDoc.orderStatus,
            newStatus: 'ready_for_pickup',
            actor: actorName,
          });
        }
      } catch (err: any) {
        console.warn(`[DeliveryService] Mongo assignment failed: ${err?.message}`);
      }
    }

    // In-memory fallback
    const idx = fallbackDeliveriesStore.findIndex((d) => d.orderNumber === cleanOrderNumber);
    if (idx !== -1) {
      fallbackDeliveriesStore[idx] = {
        ...fallbackDeliveriesStore[idx],
        ...assignmentPayload,
        updatedAt: new Date(),
      } as IDeliveryAssignment;
      if (!savedDoc) savedDoc = fallbackDeliveriesStore[idx];
    } else {
      const newItem = {
        id: 'del_' + Date.now(),
        ...assignmentPayload,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      fallbackDeliveriesStore.unshift(newItem as any);
      if (!savedDoc) savedDoc = newItem;
    }

    // Broadcast live WebSocket tracking update and return HTTP payload without internal OTP
    const { otp: _omitOtp, __v: _omitV, _id, ...safeBroadcastDoc } = savedDoc || {};
    const formattedSaved = {
      ...safeBroadcastDoc,
      id: _id ? String(_id) : safeBroadcastDoc?.id,
    };
    broadcast(`room:order:${cleanOrderNumber}`, 'delivery:assigned', formattedSaved);
    broadcast('room:admin:chat', 'delivery:assigned', formattedSaved);

    // Send non-blocking email notification to customer with rider & order details
    (async () => {
      try {
        let recipientEmail = String(orderDoc.customerEmail || '').trim();
        if (!recipientEmail && orderDoc.customerPhone && mongoose.connection.readyState === 1) {
          const customer = await Customer.findOne({ phone: String(orderDoc.customerPhone).trim() })
            .select('email')
            .lean();
          if (customer?.email) recipientEmail = String(customer.email).trim();
        }
        if (recipientEmail) {
          await emailService.sendRiderAssignedEmail({
            to: recipientEmail,
            customerName: orderDoc.customerName || 'Guest',
            orderNumber: cleanOrderNumber,
            invoiceNumber: orderDoc.invoiceNumber,
            riderName: assignmentPayload.riderName!,
            riderPhone: assignmentPayload.riderPhone!,
            vehicleNumber: assignmentPayload.vehicleNumber,
            estimatedArrival,
            deliveryAddress: orderDoc.deliveryAddress,
            deliveryNotes: assignmentPayload.deliveryNotes,
            items: Array.isArray(orderDoc.items)
              ? orderDoc.items.map((item: any) => ({
                  name: item.name || '',
                  quantity: Number(item.quantity ?? 1),
                  price: Number(item.price ?? 0),
                  total: Number(item.total ?? 0),
                }))
              : [],
            grandTotal: Number(orderDoc.grandTotal ?? 0),
            paymentMethod: orderDoc.paymentMethod,
            paymentStatus: orderDoc.paymentStatus,
          });
        }
      } catch (err: any) {
        console.warn(`[DeliveryService] Rider assigned email dispatch failed: ${err?.message}`);
      }
    })();

    return formattedSaved;
  },

  /**
   * Update live delivery tracking status and coordinates
   */
  async updateTrackingStatus(
    orderNumber: string,
    status: DeliveryTrackingStatus,
    location?: { lat: number; lng: number },
    notes?: string
  ): Promise<any> {
    const cleanOrderNumber = String(orderNumber || '').trim();
    if (!cleanOrderNumber) {
      throw new BadRequestError('Order number is required');
    }

    const validStatuses: DeliveryTrackingStatus[] = [
      'unassigned',
      'assigned',
      'picked_up',
      'on_the_way',
      'delivered',
      'failed',
      'cancelled',
    ];
    if (!validStatuses.includes(status)) {
      throw new BadRequestError(`Invalid tracking status. Allowed: ${validStatuses.join(', ')}`);
    }

    const updateFields: any = { trackingStatus: status };
    if (location && typeof location.lat === 'number' && typeof location.lng === 'number') {
      updateFields.currentLocation = {
        lat: location.lat,
        lng: location.lng,
        updatedAt: new Date(),
      };
    }
    if (notes) {
      updateFields.deliveryNotes = notes;
    }

    if (status === 'delivered') {
      updateFields.deliveredAt = new Date();
    }

    let updatedDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      try {
        const existingDispatch = await DeliveryAssignment.findOne({ orderNumber: cleanOrderNumber })
          .select('trackingStatus')
          .lean();
        if (existingDispatch && ['delivered', 'cancelled'].includes(existingDispatch.trackingStatus)) {
          throw new BadRequestError(
            `Order ${cleanOrderNumber} is already ${existingDispatch.trackingStatus} and its delivery status cannot be changed.`
          );
        }

        updatedDoc = await DeliveryAssignment.findOneAndUpdate(
          { orderNumber: cleanOrderNumber },
          { $set: updateFields },
          { new: true }
        ).lean();

        // Synchronize Order status, statusHistory, and domain events
        if (status === 'on_the_way' || status === 'delivered') {
          const mappedOrderStatus = status === 'on_the_way' ? 'out_for_delivery' : 'completed';
          const prevOrder = await Order.findOne({ orderNumber: cleanOrderNumber })
            .select('orderStatus')
            .lean();
          if (
            prevOrder &&
            prevOrder.orderStatus !== mappedOrderStatus &&
            prevOrder.orderStatus !== 'cancelled' &&
            prevOrder.orderStatus !== 'completed'
          ) {
            const now = new Date();
            const historyEntry = {
              status: mappedOrderStatus,
              timestamp: now,
              actor: 'Delivery Tracking',
              note: notes
                ? String(notes).trim()
                : mappedOrderStatus === 'out_for_delivery'
                ? 'Delivery partner picked up order and is on the way'
                : 'Order delivered to customer',
            };
            const updatedOrder = await Order.findOneAndUpdate(
              { orderNumber: cleanOrderNumber },
              {
                $set: { orderStatus: mappedOrderStatus },
                $push: { statusHistory: historyEntry },
              },
              { new: true }
            ).lean();

            if (updatedOrder) {
              db.updateState((s) => {
                const target = s.orders.find((o) => o.orderNumber === cleanOrderNumber);
                if (target) {
                  target.orderStatus = mappedOrderStatus as any;
                  target.updatedAt = now.toISOString();
                  target.statusHistory.push(historyEntry as any);
                }
              });
              eventBus.emitEvent(DOMAIN_EVENTS.ORDER_STATUS_CHANGED, {
                order: updatedOrder,
                previousStatus: prevOrder.orderStatus,
                newStatus: mappedOrderStatus,
                actor: 'Delivery Tracking',
              });
            }
          }
        }
      } catch (err: any) {
        console.warn(`[DeliveryService] Mongo status update failed: ${err?.message}`);
      }
    }

    // In-memory fallback
    const idx = fallbackDeliveriesStore.findIndex((d) => d.orderNumber === cleanOrderNumber);
    if (idx !== -1) {
      fallbackDeliveriesStore[idx] = {
        ...fallbackDeliveriesStore[idx],
        ...updateFields,
        updatedAt: new Date(),
      };
      if (!updatedDoc) updatedDoc = fallbackDeliveriesStore[idx];
    }

    if (!updatedDoc) {
      throw new NotFoundError(`Delivery assignment for Order #${cleanOrderNumber} not found`);
    }

    // Broadcast live WebSocket event and return HTTP payload without delivery OTP
    const { otp: _omitOtp, __v: _omitV, _id, ...safeStatusDoc } = updatedDoc || {};
    const formattedUpdated = {
      ...safeStatusDoc,
      id: _id ? String(_id) : safeStatusDoc?.id,
    };
    broadcast(`room:order:${cleanOrderNumber}`, 'delivery:status', formattedUpdated);
    broadcast('room:admin:chat', 'delivery:status', formattedUpdated);

    return formattedUpdated;
  },

  /**
   * Complete delivery via Customer Delivery OTP verification
   */
  async verifyDeliveryOtp(orderNumber: string, otp: string): Promise<any> {
    const cleanOrderNumber = String(orderNumber || '').trim();
    const cleanOtp = String(otp || '').trim();

    if (!cleanOrderNumber) throw new BadRequestError('Order number is required');
    if (!cleanOtp) throw new BadRequestError('Delivery OTP is required');

    let deliveryDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      deliveryDoc = await DeliveryAssignment.findOne({ orderNumber: cleanOrderNumber })
        .select('+otp')
        .lean();
    }
    if (!deliveryDoc) {
      deliveryDoc = fallbackDeliveriesStore.find((d) => d.orderNumber === cleanOrderNumber);
    }
    if (!deliveryDoc) {
      throw new NotFoundError(`Delivery record for Order #${cleanOrderNumber} not found`);
    }

    if (!deliveryDoc.otp || deliveryDoc.otp !== cleanOtp) {
      throw new BadRequestError('Invalid Delivery OTP. Please verify with customer.');
    }

    return this.updateTrackingStatus(cleanOrderNumber, 'delivered');
  },

  /**
   * Get delivery tracking info for a specific order
   */
  async getDeliveryByOrder(orderNumber: string, ctx?: OrderAccessContext): Promise<any> {
    const cleanOrderNumber = String(orderNumber || '').trim();
    if (!cleanOrderNumber) {
      throw new BadRequestError('Order number is required');
    }

    let orderDoc: any = null;
    if (mongoose.connection.readyState === 1) {
      orderDoc = await Order.findOne({ orderNumber: cleanOrderNumber }).lean();
    }
    if (!orderDoc) {
      orderDoc = db.getState().orders.find((o) => o.orderNumber === cleanOrderNumber) || null;
    }

    if (ctx && orderDoc) {
      authorizeOrderAccess(orderDoc, ctx);
    } else if (ctx && !['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(String(ctx.user?.role || '').toUpperCase())) {
      if (!ctx.trackingToken && !ctx.phone && !ctx.guestId) {
        throw new BadRequestError('Order verification context required to view delivery tracking.');
      }
    }

    const isStaffCaller = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(ctx?.user?.role || '').toUpperCase()
    );
    const formatTracking = (record: any) => {
      if (!record) return record;
      const { otp, __v: _v, _id, assignedBy, ...rest } = record;
      const isActiveDelivery = ['assigned', 'picked_up', 'on_the_way'].includes(
        String(rest.trackingStatus || '').toLowerCase()
      );
      return {
        ...rest,
        id: _id ? String(_id) : rest.id,
        ...(isActiveDelivery && otp ? { otp } : {}),
        ...(isStaffCaller && assignedBy !== undefined ? { assignedBy } : {}),
      };
    };

    if (mongoose.connection.readyState === 1) {
      try {
        const item = await DeliveryAssignment.findOne({ orderNumber: cleanOrderNumber })
          .select('+otp')
          .lean();
        if (item) {
          if (ctx && !orderDoc) {
            authorizeOrderAccess(item, ctx);
          }
          return formatTracking(item);
        }
      } catch (err: any) {
        console.warn(`[DeliveryService] Mongo findOne error: ${err?.message}`);
      }
    }

    const memoryItem = fallbackDeliveriesStore.find((d) => d.orderNumber === cleanOrderNumber);
    if (!memoryItem) {
      if (orderDoc && orderDoc.fulfillmentType === 'delivery') {
        return {
          orderNumber: cleanOrderNumber,
          trackingStatus:
            orderDoc.orderStatus === 'completed'
              ? 'delivered'
              : orderDoc.orderStatus === 'out_for_delivery'
              ? 'on_the_way'
              : 'assigned',
          destinationAddress: orderDoc.deliveryAddress,
          customerName: orderDoc.customerName,
          customerPhone: orderDoc.customerPhone,
        };
      }
      throw new NotFoundError(`Delivery tracking for Order #${cleanOrderNumber} not found`);
    }

    if (ctx && !orderDoc) {
      authorizeOrderAccess(memoryItem, ctx);
    }
    return formatTracking(memoryItem);
  },

  /**
   * Retrieve all deliveries with status filtering & pagination (Staff / Dispatcher)
   */
  async getAllDeliveries(query: any = {}): Promise<{
    deliveries: any[];
    pagination: { total: number; page: number; limit: number; totalPages: number };
    countsByStatus: Record<string, number>;
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const searchTerm = query.search ? String(query.search).trim() : '';

    if (mongoose.connection.readyState === 1) {
      try {
        const filter: any = {};
        if (query.status) filter.trackingStatus = query.status;
        if (query.riderPhone) filter.riderPhone = query.riderPhone;
        if (searchTerm) {
          const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          filter.$or = [
            { orderNumber: { $regex: escaped, $options: 'i' } },
            { riderName: { $regex: escaped, $options: 'i' } },
            { riderPhone: { $regex: escaped, $options: 'i' } },
            { customerName: { $regex: escaped, $options: 'i' } },
            { destinationAddress: { $regex: escaped, $options: 'i' } },
          ];
        }

        const [rawDeliveries, total, statusCounts] = await Promise.all([
          DeliveryAssignment.find(filter)
            .select('-otp -__v')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
          Object.keys(filter).length === 0
            ? DeliveryAssignment.estimatedDocumentCount()
            : DeliveryAssignment.countDocuments(filter),
          DeliveryAssignment.aggregate([
            { $group: { _id: '$trackingStatus', count: { $sum: 1 } } },
          ]),
        ]);

        const orderNumbers = (rawDeliveries || []).map((d: any) => d?.orderNumber).filter(Boolean);
        const orderPaymentMap = new Map<string, { paymentStatus?: string; paymentMethod?: string }>();
        if (orderNumbers.length > 0) {
          const matchedOrders = await Order.find({ orderNumber: { $in: orderNumbers } })
            .select('orderNumber paymentStatus paymentMethod')
            .lean();
          for (const o of matchedOrders as any[]) {
            if (o.orderNumber) {
              orderPaymentMap.set(o.orderNumber, {
                paymentStatus: o.paymentStatus,
                paymentMethod: o.paymentMethod,
              });
            }
          }
        }

        const deliveries = (rawDeliveries || []).map((d: any) => {
          const { otp: _otp, __v: _v, _id, ...rest } = d || {};
          const payInfo = orderPaymentMap.get(rest.orderNumber);
          return {
            ...rest,
            id: _id ? String(_id) : rest.id,
            paymentStatus: payInfo?.paymentStatus,
            paymentMethod: payInfo?.paymentMethod,
          };
        });
        const countMap: Record<string, number> = {};
        let globalTotal = 0;
        for (const row of statusCounts || []) {
          countMap[row._id] = row.count;
          globalTotal += row.count;
        }

        return {
          deliveries,
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1,
          },
          countsByStatus: {
            total: globalTotal,
            assigned: countMap.assigned || 0,
            picked_up: countMap.picked_up || 0,
            on_the_way: countMap.on_the_way || 0,
            delivered: countMap.delivered || 0,
          },
        };
      } catch (err: any) {
        console.warn(`[DeliveryService] Mongo getAll error: ${err?.message}`);
      }
    }

    // In-memory fallback
    let items = [...fallbackDeliveriesStore];
    if (query.status) items = items.filter((d) => d.trackingStatus === query.status);
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      items = items.filter(
        (d) =>
          d.orderNumber?.toLowerCase().includes(q) ||
          d.riderName?.toLowerCase().includes(q) ||
          d.riderPhone?.toLowerCase().includes(q) ||
          d.customerName?.toLowerCase().includes(q) ||
          d.destinationAddress?.toLowerCase().includes(q)
      );
    }
    const total = items.length;

    return {
      deliveries: items.slice(skip, skip + limit),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      countsByStatus: {
        total: fallbackDeliveriesStore.length,
        assigned: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'assigned').length,
        picked_up: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'picked_up').length,
        on_the_way: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'on_the_way').length,
        delivered: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'delivered').length,
      },
    };
  },

  /**
   * Get operational dispatch metrics for delivery monitor
   */
  async getDeliveryStats(): Promise<{
    activeDeliveries: number;
    onTheWay: number;
    deliveredToday: number;
    averageDeliveryMinutes: number;
  }> {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    if (mongoose.connection.readyState === 1) {
      try {
        const [active, onWay, deliveredToday] = await Promise.all([
          DeliveryAssignment.countDocuments({
            trackingStatus: { $in: ['assigned', 'picked_up', 'on_the_way'] },
          }),
          DeliveryAssignment.countDocuments({ trackingStatus: 'on_the_way' }),
          DeliveryAssignment.countDocuments({
            trackingStatus: 'delivered',
            deliveredAt: { $gte: startOfToday },
          }),
        ]);

        return {
          activeDeliveries: active,
          onTheWay: onWay,
          deliveredToday,
          averageDeliveryMinutes: 34,
        };
      } catch (err: any) {
        console.warn(`[DeliveryService] Mongo stats error: ${err?.message}`);
      }
    }

    return {
      activeDeliveries: fallbackDeliveriesStore.filter((d) =>
        ['assigned', 'picked_up', 'on_the_way'].includes(d.trackingStatus)
      ).length,
      onTheWay: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'on_the_way').length,
      deliveredToday: fallbackDeliveriesStore.filter((d) => d.trackingStatus === 'delivered').length,
      averageDeliveryMinutes: 35,
    };
  },

  /**
   * Retrieve active delivery zones (MongoDB persisted with default fallback)
   */
  async getDeliveryZones(): Promise<IDeliveryZone[]> {
    if (mongoose.connection.readyState === 1) {
      const cached = await cache.get('delivery_zones_list');
      if (Array.isArray(cached) && cached.length > 0) {
        deliveryZones = cached;
        return deliveryZones;
      }
      try {
        const setting = await Setting.findOne().select('deliveryZones').lean();
        if (setting && Array.isArray((setting as any).deliveryZones) && (setting as any).deliveryZones.length > 0) {
          deliveryZones = (setting as any).deliveryZones;
          await cache.set('delivery_zones_list', deliveryZones, 60);
          return deliveryZones;
        }
      } catch {}
    }
    return deliveryZones;
  },

  /**
   * Update delivery zones configuration (persisted to MongoDB Settings)
   */
  async updateDeliveryZones(zones: IDeliveryZone[]): Promise<IDeliveryZone[]> {
    if (!Array.isArray(zones)) {
      throw new BadRequestError('Delivery zones must be an array');
    }
    const sanitized: IDeliveryZone[] = zones.map((z, idx) => ({
      id: String(z.id || `zone_${idx + 1}`).trim(),
      name: String(z.name || `Zone ${idx + 1}`).trim(),
      pincodes: Array.isArray(z.pincodes) ? z.pincodes.map((p) => String(p).trim()).filter(Boolean) : [],
      minOrderValue: Math.max(0, Number(z.minOrderValue) || 0),
      deliveryFee: Math.max(0, Number(z.deliveryFee) || 0),
      estimatedMinutes: Math.max(5, Number(z.estimatedMinutes) || 30),
      isActive: z.isActive !== undefined ? Boolean(z.isActive) : true,
    }));
    deliveryZones = sanitized;
    if (mongoose.connection.readyState === 1) {
      await Setting.findOneAndUpdate({}, { $set: { deliveryZones: sanitized } }, { upsert: true }).catch(() => {});
    }
    await cache.del('delivery_zones_list');
    await cache.del('restaurant_settings_doc');
    return deliveryZones;
  },

  /**
   * List saved delivery riders enriched with live activeCount & deliveredCount stats
   */
  async getRiders(): Promise<any[]> {
    const normalizeLast10 = (p?: string) => String(p || '').replace(/\D/g, '').slice(-10);

    if (mongoose.connection.readyState === 1) {
      const [docs, riderStats] = await Promise.all([
        DeliveryRider.find({}).sort({ createdAt: -1 }).lean(),
        DeliveryAssignment.aggregate([
          {
            $group: {
              _id: { phone: '$riderPhone', status: '$trackingStatus' },
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

      const statsMap = new Map<string, { activeCount: number; deliveredCount: number }>();
      for (const row of riderStats || []) {
        const key = normalizeLast10(row._id?.phone);
        if (!key) continue;
        const entry = statsMap.get(key) || { activeCount: 0, deliveredCount: 0 };
        const st = row._id?.status;
        if (st === 'delivered') {
          entry.deliveredCount += row.count;
        } else if (['assigned', 'picked_up', 'on_the_way'].includes(st)) {
          entry.activeCount += row.count;
        }
        statsMap.set(key, entry);
      }

      return docs.map((doc: any) => {
        const stats = statsMap.get(normalizeLast10(doc.phone)) || { activeCount: 0, deliveredCount: 0 };
        return {
          id: doc._id ? String(doc._id) : doc.id,
          name: doc.name,
          phone: doc.phone,
          vehicleNumber: doc.vehicleNumber || '',
          isActive: doc.isActive ?? true,
          activeCount: stats.activeCount,
          deliveredCount: stats.deliveredCount,
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        };
      });
    }
    return fallbackRidersStore.map((r) => {
      const key = normalizeLast10(r.phone);
      let activeCount = 0;
      let deliveredCount = 0;
      for (const d of fallbackDeliveriesStore) {
        if (normalizeLast10(d.riderPhone) !== key) continue;
        if (d.trackingStatus === 'delivered') deliveredCount += 1;
        else if (['assigned', 'picked_up', 'on_the_way'].includes(d.trackingStatus)) activeCount += 1;
      }
      return { ...r, activeCount, deliveredCount };
    });
  },

  /**
   * Save a delivery rider to the backend roster (enforces 10-digit Indian phone & duplicate guard)
   */
  async createRider(riderData: {
    name: string;
    phone: string;
    vehicleNumber?: string;
  }): Promise<IDeliveryRider> {
    const name = String(riderData?.name || '').trim();
    const rawDigits = String(riderData?.phone || '').replace(/\D/g, '');
    const phone = rawDigits.length > 10 ? rawDigits.slice(-10) : rawDigits;
    const vehicleNumber = String(riderData?.vehicleNumber || '').trim().toUpperCase();

    if (!name) {
      throw new BadRequestError('Rider name is required');
    }
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestError('Please enter a valid 10-digit Indian mobile number for the rider.');
    }

    if (mongoose.connection.readyState === 1) {
      const existing = await DeliveryRider.findOne({
        phone: { $regex: `${phone}$` },
      }).lean();
      if (existing) {
        throw new BadRequestError(`A rider with phone ${phone} is already saved.`);
      }
      const created = await DeliveryRider.create({
        name,
        phone,
        vehicleNumber,
        isActive: true,
      });
      return {
        id: String(created._id),
        name: created.name,
        phone: created.phone,
        vehicleNumber: created.vehicleNumber || '',
        isActive: created.isActive,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      };
    }

    if (fallbackRidersStore.some((r) => r.phone === phone)) {
      throw new BadRequestError(`A rider with phone ${phone} already exists.`);
    }
    const newRider: IDeliveryRider = {
      id: `rider_${Date.now()}`,
      name,
      phone,
      vehicleNumber,
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    fallbackRidersStore.unshift(newRider);
    return newRider;
  },

  /**
   * Remove a delivery rider from the backend roster
   */
  async deleteRider(id: string): Promise<{ id: string }> {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new BadRequestError('Rider ID is required');
    }

    if (mongoose.connection.readyState === 1) {
      if (!mongoose.Types.ObjectId.isValid(cleanId)) {
        throw new NotFoundError('Delivery rider not found');
      }
      const deleted = await DeliveryRider.findByIdAndDelete(cleanId).lean();
      if (!deleted) {
        throw new NotFoundError('Delivery rider not found');
      }
      return { id: cleanId };
    }

    const idx = fallbackRidersStore.findIndex((r) => r.id === cleanId);
    if (idx === -1) {
      throw new NotFoundError('Delivery rider not found');
    }
    fallbackRidersStore.splice(idx, 1);
    return { id: cleanId };
  },

  /**
   * Module health status
   */
  async getStatus() {
    return {
      module: 'delivery',
      status: 'operational',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'fallback-store',
      zonesCount: deliveryZones.length,
      timestamp: new Date().toISOString(),
    };
  },
};

export default deliveryService;
