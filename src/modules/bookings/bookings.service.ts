import mongoose from 'mongoose';
import crypto from 'crypto';
import { Booking, type IBookingDocument } from './booking.model.js';
import { Customer } from '../customers/customer.model.js';
import { db } from '../../shared/config/store.js';
import { AppError } from '../../shared/utils/appError.js';
import { escapeRegex } from '../../shared/utils/index.js';
import { notificationsService } from '../notifications/notifications.service.js';
import { restaurantService } from '../restaurant/restaurant.service.js';
import { generateOrderAccessToken, verifyOrderAccessToken } from '../../sockets/socketServer.js';
import type { CreateBookingDTO, UpdateBookingStatusDTO, BookingConfirmationDTO } from './bookings.dto.js';

const RESTAURANT_PROFILE = {
  name: 'Hestiia Restaurant & Fine Dine',
  tagline: 'Pure Vegetarian Culinary Sanctuary',
  phone: '078808 40622',
  address: '1-B, Ram Puram, Shyam Nagar',
  city: 'Kanpur, Uttar Pradesh 208013',
  landmark: 'Opp. PAC Morh, Shyam Nagar',
  mapQuery: 'Hestiia+Restaurant+Shyam+Nagar+Kanpur',
  holdPolicy: 'Table is held for 15 minutes beyond your reserved time slot before release.',
};

function generateBookingRef(dateStr: string): string {
  const cleanDate = (dateStr || '').replace(/\D/g, '').slice(2, 6);
  const randomSuffix = crypto.randomInt(1000, 10000);
  return `HST-TB-${cleanDate || 'VIP'}-${randomSuffix}`;
}

function normalizePhoneTail(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export const bookingsService = {
  /**
   * Helper to format booking document for clean API response
   */
  formatBooking(doc: any) {
    const id = doc?._id ? doc._id.toString() : (doc?.id || '');
    return {
      id,
      _id: doc?._id || id,
      bookingRef: doc?.bookingRef || '',
      customerName: doc?.customerName || '',
      phone: doc?.phone || '',
      email: doc?.email || undefined,
      date: doc?.date || '',
      time: doc?.time || '',
      guests: doc?.guests || '2 Guests',
      occasion: doc?.occasion || 'Dining',
      specialRequests: doc?.specialRequests || undefined,
      status: doc?.status || 'new',
      allocatedTable: doc?.allocatedTable || undefined,
      staffNotes: doc?.staffNotes || '',
      confirmationMethod: doc?.confirmationMethod || 'on-screen',
      holdPolicy: doc?.holdPolicy || RESTAURANT_PROFILE.holdPolicy,
      confirmedAt: doc?.confirmedAt || undefined,
      createdAt: doc?.createdAt || new Date(),
      updatedAt: doc?.updatedAt || new Date(),
    };
  },

  /**
   * Lookup helper: by ObjectId or bookingRef
   */
  async findBookingDoc(idOrRef: string, lean = false) {
    const clean = idOrRef.trim();
    if (mongoose.Types.ObjectId.isValid(clean)) {
      const q = Booking.findById(clean);
      const byId = lean ? await q.lean() : await q;
      if (byId) return byId;
    }
    const q = Booking.findOne({
      $or: [
        { bookingRef: clean.toUpperCase() },
        { phone: clean },
      ],
    });
    return lean ? q.lean() : q;
  },

  /**
   * 1. Public Table Reservation Request (Persists in MongoDB Atlas)
   */
  async createBooking(data: CreateBookingDTO, actorUser?: { role?: string }) {
    const name = (data.name || data.customerName || '')?.trim();
    const phone = (data.phone || '')?.trim();
    const email = data.email ? String(data.email).trim().toLowerCase() : '';
    const date = (data.date || '')?.trim();
    const time = (data.time || '')?.trim();
    const guests = data.guests ? String(data.guests).trim() : '2 Guests';
    const occasion = data.occasion ? String(data.occasion).trim() : 'Dining';
    const requests = (data.requests || data.specialRequests) ? String(data.requests || data.specialRequests).trim() : '';

    if (!name || !phone || !date || !time) {
      throw new AppError('Name, phone number, date, and preferred time slot are required.', 400);
    }

    const liveSettings = await restaurantService.getInfo();
    const isStaffOrAdmin = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(
      String(actorUser?.role || '').toUpperCase()
    );
    if (!isStaffOrAdmin && !liveSettings.tableReservationEnabled) {
      throw new AppError('Table reservations are currently paused. Please call our front desk directly.', 403);
    }
    const closureCheck = restaurantService.isClosedForScheduledDate(liveSettings, date);
    if (closureCheck.closed) {
      throw new AppError(closureCheck.message, 403);
    }

    // Auto-generate unique booking reference
    let bookingRef = generateBookingRef(date);
    while (await Booking.findOne({ bookingRef }).select('_id').lean()) {
      bookingRef = generateBookingRef(date);
    }

    const created = await Booking.create({
      bookingRef,
      customerName: name,
      phone,
      email,
      date,
      time,
      guests,
      occasion,
      specialRequests: requests,
      status: 'new',
      holdPolicy: RESTAURANT_PROFILE.holdPolicy,
      staffNotes: '',
      confirmationMethod: 'on-screen',
    });

    const formatted = this.formatBooking(created.toJSON());

    // Synchronize customer profile directly in MongoDB Atlas
    Customer.findOneAndUpdate(
      {
        $or: [{ phone }, { phone: phone.replace(/\D/g, '') }],
      },
      {
        $setOnInsert: {
          name,
          phone,
          email: email || '',
          createdAt: new Date(),
        },
      },
      { upsert: true }
    ).catch(() => {});

    // Sync in-memory store for backward compatibility
    db.updateState((s) => s.bookings.unshift(formatted as any));
    db.logAudit('TABLE_BOOKING_REQUESTED', 'Public Customer', `Reservation inquiry #${bookingRef} by ${name} for ${date} ${time}`);

    notificationsService.notifyBookingCreated(formatted).catch((err: any) => {
      console.warn(`[BookingsService] Notification dispatch failed: ${err?.message}`);
    });

    const confirmation: BookingConfirmationDTO = {
      id: formatted.id,
      bookingRef,
      customerName: name,
      phone,
      email: email || undefined,
      date,
      time,
      guests,
      occasion,
      specialRequests: requests || undefined,
      status: 'new',
      allocatedTable: undefined,
      holdPolicy: RESTAURANT_PROFILE.holdPolicy,
      restaurantDetails: RESTAURANT_PROFILE,
      createdAt: formatted.createdAt.toString(),
    };

    const { _id: _omitId, staffNotes: _omitStaffNotes, ...publicBooking } = formatted;

    return {
      bookingId: formatted.id,
      bookingRef,
      trackingToken: generateOrderAccessToken(bookingRef),
      booking: publicBooking,
      confirmation,
    };
  },

  /**
   * 2. Public Reservation Lookup & Verification Voucher (Authorized by phone, HMAC token, or Staff/Admin role)
   */
  async getBookingByRef(
    ref: string,
    ctx?: { user?: { role?: string; phone?: string }; phone?: string; trackingToken?: string }
  ): Promise<BookingConfirmationDTO> {
    const cleanRef = String(ref || '').trim().replace(/^#/, '').trim();
    let found: any = null;

    if (mongoose.Types.ObjectId.isValid(cleanRef)) {
      found = await Booking.findById(cleanRef).lean();
    }

    if (!found) {
      found = await Booking.findOne({
        bookingRef: cleanRef.toUpperCase(),
      }).lean();
    }

    if (!found) {
      throw new AppError('Booking confirmation not found with reference: ' + ref, 404);
    }

    const role = String(ctx?.user?.role || '').toUpperCase();
    const isStaffOrAdmin = ['ADMIN', 'SUPERADMIN', 'MANAGER', 'STAFF'].includes(role);
    const refCode = found.bookingRef || `HST-TB-RES-${found._id.toString().slice(-4)}`;

    if (ctx && !isStaffOrAdmin) {
      const tokenValid = Boolean(ctx.trackingToken && verifyOrderAccessToken(refCode, ctx.trackingToken));
      const suppliedPhone = normalizePhoneTail(ctx.phone || ctx.user?.phone);
      const bookingPhone = normalizePhoneTail(found.phone);
      const phoneValid = Boolean(suppliedPhone && suppliedPhone.length >= 8 && bookingPhone && suppliedPhone === bookingPhone);
      if (!tokenValid && !phoneValid) {
        throw new AppError('Booking verification required. Provide your matching phone number or confirmation token.', 403);
      }
    }

    return {
      id: found._id.toString(),
      bookingRef: refCode,
      customerName: found.customerName,
      phone: found.phone,
      email: isStaffOrAdmin ? (found.email || undefined) : undefined,
      date: found.date,
      time: found.time,
      guests: found.guests,
      occasion: found.occasion,
      specialRequests: found.specialRequests || undefined,
      status: found.status,
      allocatedTable: found.allocatedTable || undefined,
      holdPolicy: found.holdPolicy || RESTAURANT_PROFILE.holdPolicy,
      restaurantDetails: RESTAURANT_PROFILE,
      confirmedAt: found.confirmedAt ? found.confirmedAt.toISOString() : undefined,
      createdAt: found.createdAt.toISOString(),
    };
  },

  /**
   * 2b. Public Lookup by Phone Number (returns latest 5 bookings — safe public fields only, no internal staff notes)
   */
  async getBookingsByPhone(rawPhone: string): Promise<BookingConfirmationDTO[]> {
    const tail = normalizePhoneTail(rawPhone);
    if (!tail || tail.length < 10) {
      throw new AppError('Please enter a valid 10-digit mobile number.', 400);
    }

    const docs = await Booking.find({
      phone: { $regex: `${escapeRegex(tail)}$` },
    })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();

    return docs.map((found: any) => ({
      id: found._id.toString(),
      bookingRef: found.bookingRef || `HST-TB-RES-${found._id.toString().slice(-4)}`,
      customerName: found.customerName,
      phone: found.phone,
      date: found.date,
      time: found.time,
      guests: found.guests,
      occasion: found.occasion,
      specialRequests: found.specialRequests || undefined,
      status: found.status,
      allocatedTable: found.allocatedTable || undefined,
      holdPolicy: found.holdPolicy || RESTAURANT_PROFILE.holdPolicy,
      restaurantDetails: RESTAURANT_PROFILE,
      confirmedAt: found.confirmedAt ? found.confirmedAt.toISOString() : undefined,
      createdAt: found.createdAt ? found.createdAt.toISOString() : new Date().toISOString(),
    }));
  },

  /**
   * 3. Admin Bookings Listing (Optimized query with pagination, search, and filtering)
   */
  async getAdminBookings(query: any) {
    const { search, status, date, page = '1', limit = '20' } = query;

    const filter: any = {};

    if (search && String(search).trim()) {
      const q = escapeRegex(String(search).trim());
      filter.$or = [
        { customerName: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
        { bookingRef: { $regex: q, $options: 'i' } },
        { allocatedTable: { $regex: q, $options: 'i' } },
        { staffNotes: { $regex: q, $options: 'i' } },
      ];
    }

    if (status && status !== 'all') {
      filter.status = status;
    }

    if (date && String(date).trim()) {
      filter.date = String(date).trim();
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(String(limit), 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const [total, bookings] = await Promise.all([
      Object.keys(filter).length === 0
        ? Booking.estimatedDocumentCount()
        : Booking.countDocuments(filter),
      Booking.find(filter)
        .select('-__v')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    return {
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum) || 1,
      bookings: bookings.map((b) => this.formatBooking(b)),
    };
  },

  /**
   * 4. Single Booking Details by ID
   */
  async getBookingById(id: string) {
    const doc = await this.findBookingDoc(id, true);
    if (!doc) {
      throw new AppError('Table booking not found.', 404);
    }
    return this.formatBooking(doc);
  },

  /**
   * 5. Update Booking Status, Allocated Table, & Staff Notes
   */
  async updateBookingStatus(bookingId: string, payload: UpdateBookingStatusDTO, actor = 'Staff') {
    const { status, staffNotes, allocatedTable, confirmationMethod } = payload;

    const doc = await this.findBookingDoc(bookingId);
    if (!doc) {
      throw new AppError('Table booking not found.', 404);
    }

    const updateFields: any = {};

    if (status) {
      updateFields.status = status;
      if (status === 'confirmed' && !doc.confirmedAt) {
        updateFields.confirmedAt = new Date();
      }
    }

    if (staffNotes !== undefined) {
      updateFields.staffNotes = String(staffNotes).trim();
    }

    if (allocatedTable !== undefined) {
      updateFields.allocatedTable = String(allocatedTable).trim();
    }

    if (confirmationMethod !== undefined) {
      updateFields.confirmationMethod = confirmationMethod;
    }

    const updated = await Booking.findByIdAndUpdate(
      doc._id,
      { $set: updateFields },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      throw new AppError('Failed to update table booking.', 500);
    }

    const formatted = this.formatBooking(updated);

    // Sync in-memory store
    db.updateState((s) => {
      const target = s.bookings.find((b) => b.id === formatted.id || b.bookingRef === formatted.bookingRef);
      if (target) {
        if (status) target.status = status as any;
        if (staffNotes !== undefined) target.staffNotes = String(staffNotes).trim();
        if (allocatedTable !== undefined) target.allocatedTable = String(allocatedTable).trim();
        if (confirmationMethod !== undefined) target.confirmationMethod = confirmationMethod;
        target.updatedAt = new Date().toISOString();
      }
    });

    db.logAudit(
      'BOOKING_STATUS_CHANGED',
      actor,
      `Booking #${formatted.bookingRef} status updated to ${status}${allocatedTable ? ` (Table: ${allocatedTable})` : ''}`
    );

    return formatted;
  },

  /**
   * 6. Delete Table Booking
   */
  async deleteBooking(bookingId: string, actor = 'Staff') {
    const doc = await this.findBookingDoc(bookingId);
    if (!doc) {
      throw new AppError('Table booking not found.', 404);
    }

    await Booking.findByIdAndDelete(doc._id).lean();

    // Sync in-memory store
    db.updateState((s) => {
      s.bookings = s.bookings.filter((b) => b.id !== doc._id.toString() && b.bookingRef !== doc.bookingRef);
    });

    db.logAudit('BOOKING_DELETED', actor, `Booking #${doc.bookingRef} was removed`);
    return { id: doc._id.toString(), bookingRef: doc.bookingRef, message: 'Booking removed successfully.' };
  },
};
