import mongoose from 'mongoose';
import { Contact, type IContactDocument } from './contact.model.js';
import type { IContactInquiry, ContactStatus, ContactFilterQuery } from './contact.interface.js';
import { BadRequestError, NotFoundError } from '../../shared/errors/index.js';
import { notificationsService } from '../notifications/notifications.service.js';
import { restaurantService } from '../restaurant/restaurant.service.js';
import { escapeRegex } from '../../shared/utils/index.js';

export interface ContactStoreItem {
  id: string;
  name: string;
  email: string;
  phone: string;
  subject: string;
  message: string;
  status: ContactStatus;
  responseNotes: string;
  respondedAt?: string;
  respondedBy?: string;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  updatedAt: string;
}

const contactStore: ContactStoreItem[] = [];

function sanitizePublicContact(doc: any) {
  if (!doc) return doc;
  const plain = typeof doc.toJSON === 'function' ? doc.toJSON() : doc;
  const { _id, __v: _v, ipAddress: _ip, userAgent: _ua, responseNotes: _rn, ...rest } = plain;
  return {
    ...rest,
    id: _id ? String(_id) : rest.id,
  };
}

function sanitizeAdminContact(doc: any) {
  if (!doc) return doc;
  const { _id, __v: _v, ...rest } = doc;
  return {
    ...rest,
    id: _id ? String(_id) : rest.id,
  };
}

export const contactService = {
  /**
   * Submit a new contact inquiry (Public Guest or Registered Customer)
   */
  async createInquiry(
    data: Partial<IContactInquiry>,
    meta?: { ip?: string; userAgent?: string }
  ): Promise<any> {
    const name = String(data.name || '').trim();
    const email = String(data.email || '').trim().toLowerCase();
    const phone = String(data.phone || '').trim();
    const subject = String(data.subject || 'general').trim();
    const message = String(data.message || '').trim();

    if (!name) {
      throw new BadRequestError('Full name is required');
    }
    if (!email) {
      throw new BadRequestError('Email address is required');
    }
    const emailRegex = /^\S+@\S+\.\S+$/;
    if (!emailRegex.test(email)) {
      throw new BadRequestError('Invalid email address format');
    }
    if (!message) {
      throw new BadRequestError('Message text is required');
    }
    if (message.length > 2000) {
      throw new BadRequestError('Message exceeds maximum limit of 2000 characters');
    }

    const liveSettings = await restaurantService.getInfo();
    const closureCheck = restaurantService.isClosedForScheduledDate(liveSettings);
    if (closureCheck.closed) {
      throw new BadRequestError(closureCheck.message);
    }

    const payload: Partial<IContactInquiry> = {
      name,
      email,
      phone,
      subject,
      message,
      status: 'new',
      responseNotes: '',
      ipAddress: meta?.ip || '',
      userAgent: meta?.userAgent || '',
    };

    let dbInquiry: any = null;
    if (mongoose.connection.readyState === 1) {
      try {
        dbInquiry = await Contact.create(payload);
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB create failed: ${err?.message}`);
      }
    }

    const memoryItem: ContactStoreItem = {
      id: dbInquiry?._id ? String(dbInquiry._id) : 'cnt_' + Date.now(),
      name,
      email,
      phone,
      subject,
      message,
      status: 'new',
      responseNotes: '',
      ipAddress: meta?.ip || '',
      userAgent: meta?.userAgent || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    contactStore.unshift(memoryItem);

    // Create full-detail customer contact inquiry notification (without client IP/user-agent fingerprint)
    const publicContact = sanitizePublicContact(dbInquiry || memoryItem);
    notificationsService.notifyContactInquiryCreated(publicContact).catch((err: any) => {
      console.warn(`[ContactService] Notification dispatch failed: ${err?.message}`);
    });

    return publicContact;
  },

  /**
   * Retrieve contact inquiries with filtering, search, and pagination
   */
  async getInquiries(query: ContactFilterQuery = {}): Promise<{
    inquiries: any[];
    pagination: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    };
    countsByStatus: Record<string, number>;
  }> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    if (mongoose.connection.readyState === 1) {
      try {
        const filter: any = {};
        if (query.status) {
          filter.status = query.status;
        }
        if (query.subject) {
          filter.subject = { $regex: new RegExp(escapeRegex(String(query.subject)), 'i') };
        }
        if (query.search) {
          const searchRegex = new RegExp(escapeRegex(query.search.trim()), 'i');
          filter.$or = [
            { name: searchRegex },
            { email: searchRegex },
            { phone: searchRegex },
            { subject: searchRegex },
            { message: searchRegex },
          ];
        }

        const [facet] = await Contact.aggregate([
          {
            $facet: {
              inquiries: [
                { $match: filter },
                { $sort: { createdAt: -1 } },
                { $skip: skip },
                { $limit: limit },
              ],
              filteredCount: [{ $match: filter }, { $count: 'count' }],
              statusCounts: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            },
          },
        ]);

        const inquiries = (facet?.inquiries || []).map(sanitizeAdminContact);
        const total = facet?.filteredCount?.[0]?.count ?? 0;
        const countMap: Record<string, number> = {};
        for (const row of facet?.statusCounts || []) {
          countMap[row._id] = row.count;
        }
        const newCount = countMap.new || 0;
        const inProgressCount = countMap.in_progress || 0;
        const respondedCount = countMap.responded || 0;
        const archivedCount = countMap.archived || 0;

        return {
          inquiries,
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1,
          },
          countsByStatus: {
            total: newCount + inProgressCount + respondedCount + archivedCount,
            new: newCount,
            in_progress: inProgressCount,
            responded: respondedCount,
            archived: archivedCount,
          },
        };
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB getInquiries failed: ${err?.message}`);
      }
    }

    // In-memory fallback
    let filtered = [...contactStore];
    if (query.status) {
      filtered = filtered.filter((i) => i.status === query.status);
    }
    if (query.subject) {
      filtered = filtered.filter((i) =>
        i.subject.toLowerCase().includes((query.subject as string).toLowerCase())
      );
    }
    if (query.search) {
      const q = query.search.toLowerCase();
      filtered = filtered.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.email.toLowerCase().includes(q) ||
          i.subject.toLowerCase().includes(q) ||
          i.message.toLowerCase().includes(q)
      );
    }

    const total = filtered.length;
    const paginated = filtered.slice(skip, skip + limit);

    return {
      inquiries: paginated,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
      countsByStatus: {
        total: contactStore.length,
        new: contactStore.filter((i) => i.status === 'new').length,
        in_progress: contactStore.filter((i) => i.status === 'in_progress').length,
        responded: contactStore.filter((i) => i.status === 'responded').length,
        archived: contactStore.filter((i) => i.status === 'archived').length,
      },
    };
  },

  /**
   * Retrieve a single inquiry by its ID
   */
  async getInquiryById(id: string): Promise<any> {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new BadRequestError('Inquiry ID is required');
    }

    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(cleanId)) {
      try {
        const item = await Contact.findById(cleanId).lean();
        if (item) return sanitizeAdminContact(item);
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB findById failed: ${err?.message}`);
      }
    }

    const memoryItem = contactStore.find((i) => i.id === cleanId);
    if (!memoryItem) {
      throw new NotFoundError(`Contact inquiry #${cleanId} not found`);
    }
    return memoryItem;
  },

  /**
   * Update status or response notes for an inquiry
   */
  async updateInquiryStatus(
    id: string,
    updateData: { status?: ContactStatus; responseNotes?: string },
    user?: any
  ): Promise<any> {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new BadRequestError('Inquiry ID is required');
    }

    const validStatuses: ContactStatus[] = ['new', 'in_progress', 'responded', 'archived'];
    if (updateData.status && !validStatuses.includes(updateData.status)) {
      throw new BadRequestError(`Invalid status. Allowed values: ${validStatuses.join(', ')}`);
    }

    const updateFields: any = {};
    if (updateData.status !== undefined) updateFields.status = updateData.status;
    if (updateData.responseNotes !== undefined) updateFields.responseNotes = String(updateData.responseNotes).trim();
    if (updateData.status === 'responded') {
      updateFields.respondedAt = new Date();
      updateFields.respondedBy = user?.name || user?.email || user?.id || 'Admin';
    }

    let updatedDoc: any = null;
    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(cleanId)) {
      try {
        updatedDoc = await Contact.findByIdAndUpdate(
          cleanId,
          { $set: updateFields },
          { new: true, runValidators: true }
        ).lean();
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB update failed: ${err?.message}`);
      }
    }

    // In-memory fallback sync
    const memoryIdx = contactStore.findIndex((i) => i.id === cleanId);
    if (memoryIdx !== -1) {
      contactStore[memoryIdx] = {
        ...contactStore[memoryIdx],
        ...updateFields,
        updatedAt: new Date().toISOString(),
      };
      if (!updatedDoc) updatedDoc = contactStore[memoryIdx];
    }

    if (!updatedDoc) {
      throw new NotFoundError(`Contact inquiry #${cleanId} not found`);
    }

    return updatedDoc;
  },

  /**
   * Delete an inquiry (Superadmin Only)
   */
  async deleteInquiry(id: string): Promise<boolean> {
    const cleanId = String(id || '').trim();
    if (!cleanId) {
      throw new BadRequestError('Inquiry ID is required');
    }

    let deleted = false;
    if (mongoose.connection.readyState === 1 && mongoose.isValidObjectId(cleanId)) {
      try {
        const res = await Contact.findByIdAndDelete(cleanId);
        if (res) deleted = true;
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB delete failed: ${err?.message}`);
      }
    }

    const memoryIdx = contactStore.findIndex((i) => i.id === cleanId);
    if (memoryIdx !== -1) {
      contactStore.splice(memoryIdx, 1);
      deleted = true;
    }

    if (!deleted) {
      throw new NotFoundError(`Contact inquiry #${cleanId} not found`);
    }

    return true;
  },

  /**
   * Get analytical overview of contact inquiries for admin dashboard
   */
  async getContactStats(): Promise<{
    total: number;
    new: number;
    in_progress: number;
    responded: number;
    archived: number;
    recentWeekCount: number;
  }> {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    if (mongoose.connection.readyState === 1) {
      try {
        const [facet] = await Contact.aggregate([
          {
            $facet: {
              statusCounts: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
              recentWeek: [
                { $match: { createdAt: { $gte: sevenDaysAgo } } },
                { $count: 'count' },
              ],
            },
          },
        ]);

        const countMap: Record<string, number> = {};
        let total = 0;
        for (const row of facet?.statusCounts || []) {
          countMap[row._id] = row.count;
          total += row.count;
        }

        return {
          total,
          new: countMap.new || 0,
          in_progress: countMap.in_progress || 0,
          responded: countMap.responded || 0,
          archived: countMap.archived || 0,
          recentWeekCount: facet?.recentWeek?.[0]?.count ?? 0,
        };
      } catch (err: any) {
        console.warn(`[ContactService] MongoDB stats failed: ${err?.message}`);
      }
    }

    return {
      total: contactStore.length,
      new: contactStore.filter((i) => i.status === 'new').length,
      in_progress: contactStore.filter((i) => i.status === 'in_progress').length,
      responded: contactStore.filter((i) => i.status === 'responded').length,
      archived: contactStore.filter((i) => i.status === 'archived').length,
      recentWeekCount: contactStore.filter(
        (i) => new Date(i.createdAt).getTime() >= sevenDaysAgo.getTime()
      ).length,
    };
  },

  /**
   * Module health status
   */
  async getStatus() {
    return {
      module: 'contact',
      status: 'operational',
      database: mongoose.connection.readyState === 1 ? 'connected' : 'fallback-store',
      timestamp: new Date().toISOString(),
    };
  },
};

export default contactService;
