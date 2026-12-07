import crypto from 'crypto';
import mongoose from 'mongoose';
import Otp from './otp.model.js';
import { IOtp, IOtpDocument, IOtpRepository, OtpType } from './otp.interface.js';
import { AppError } from '../../shared/utils/appError.js';

// In-memory fallback store when MongoDB is unavailable
const memoryOtpStore = new Map<string, any>();

function wrapMemoryOtp(rec: any): IOtpDocument {
  return {
    ...rec,
    isExpired: () => new Date() > new Date(rec.expiresAt),
    compareOtp: async (candidate: string) => {
      const hashed = crypto.createHash('sha256').update(candidate.trim()).digest('hex');
      return rec.otpCode === hashed;
    },
    incrementAttempts: async () => {
      rec.attempts += 1;
      if (rec.attempts >= 5) {
        memoryOtpStore.delete(String(rec._id));
        throw new AppError('Too many incorrect OTP attempts. Please request a new verification code.', 429);
      }
    },
  } as IOtpDocument;
}

export class OtpRepository implements IOtpRepository {
  async createOtp(otpData: Partial<IOtp>): Promise<IOtpDocument> {
    if (mongoose.connection.readyState === 1) {
      const newOtp = new Otp(otpData);
      return await newOtp.save();
    }

    const id = 'otp_' + crypto.randomBytes(12).toString('hex');
    const hashed = otpData.otpCode
      ? crypto.createHash('sha256').update(String(otpData.otpCode)).digest('hex')
      : '';
    const record = {
      _id: id,
      userId: otpData.userId,
      email: String(otpData.email || '').toLowerCase().trim(),
      otpCode: hashed,
      otpType: otpData.otpType,
      isVerified: false,
      attempts: 0,
      expiresAt: otpData.expiresAt || new Date(Date.now() + 10 * 60 * 1000),
      createdAt: new Date(),
    };
    memoryOtpStore.set(id, record);
    return wrapMemoryOtp(record);
  }

  async findOtpRecord(email: string, otpType: OtpType): Promise<IOtpDocument | null> {
    const cleanEmail = email.toLowerCase().trim();
    if (mongoose.connection.readyState === 1) {
      return await Otp.findOne({
        email: cleanEmail,
        otpType,
      })
        .select('+otpCode')
        .sort({ createdAt: -1 })
        .exec();
    }

    let latest: any = null;
    for (const rec of memoryOtpStore.values()) {
      if (rec.email === cleanEmail && rec.otpType === otpType) {
        if (!latest || rec.createdAt > latest.createdAt) {
          latest = rec;
        }
      }
    }
    return latest ? wrapMemoryOtp(latest) : null;
  }

  async findOtpById(id: string): Promise<IOtpDocument | null> {
    if (mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(id)) {
      return await Otp.findById(id).select('+otpCode').exec();
    }
    const rec = memoryOtpStore.get(id);
    return rec ? wrapMemoryOtp(rec) : null;
  }

  async deleteExistingOtps(email: string, otpType: OtpType): Promise<void> {
    const cleanEmail = email.toLowerCase().trim();
    if (mongoose.connection.readyState === 1) {
      await Otp.deleteMany({
        email: cleanEmail,
        otpType,
      }).exec();
    }
    for (const [key, rec] of memoryOtpStore.entries()) {
      if (rec.email === cleanEmail && rec.otpType === otpType) {
        memoryOtpStore.delete(key);
      }
    }
  }

  async deleteOtpById(id: string): Promise<void> {
    if (mongoose.connection.readyState === 1 && mongoose.Types.ObjectId.isValid(id)) {
      await Otp.findByIdAndDelete(id).exec();
    }
    memoryOtpStore.delete(id);
  }
}

export const otpRepository = new OtpRepository();
export default otpRepository;
