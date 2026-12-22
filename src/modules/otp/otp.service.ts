import crypto from 'crypto';
import { AppError } from '../../shared/utils/appError.js';
import { emailService } from '../../shared/services/email.service.js';
import { maskEmail } from '../../shared/utils/index.js';
import { IOtpRepository, IOtpService, OtpType } from './otp.interface.js';
import { otpRepository as defaultOtpRepository } from './otp.repository.js';

export class OtpService implements IOtpService {
  constructor(private readonly otpRepo: IOtpRepository = defaultOtpRepository) { }

  async generateAndSendOtp(
    userId: string,
    email: string,
    otpType: OtpType,
    recipientName = 'Manager',
    options?: { asyncDispatch?: boolean }
  ): Promise<{
    otpSessionId: string;
    maskedEmail: string;
    expiresInSeconds: number;
    message: string;
  }> {
    const normalizedEmail = email.toLowerCase().trim();

    // 1. Remove previously active OTPs for this email and type to prevent race conditions
    try {
      await this.otpRepo.deleteExistingOtps(normalizedEmail, otpType);
    } catch (err: any) {
      console.warn(`[OtpService] Warning during cleanup of old OTPs:`, err?.message);
    }

    // 2. Generate a secure 6-digit cryptographic random OTP
    const plainOtp = crypto.randomInt(100000, 1000000).toString();

    // 3. Save to MongoDB Atlas (Pre-save hook in Otp model will SHA-256 hash it)
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
    let createdRecordId = '';
    try {
      const created = await this.otpRepo.createOtp({
        userId,
        email: normalizedEmail,
        otpCode: plainOtp,
        otpType,
        isVerified: false,
        attempts: 0,
        expiresAt,
      });
      createdRecordId = created._id ? String(created._id) : '';
    } catch (dbErr: any) {
      console.error('[OtpService] Failed to persist OTP to database:', dbErr);
      throw new AppError('Unable to generate authentication code. Database error.', 500);
    }

    // 4. Dispatch OTP via Resend email service (never leak OTP via API response)
    // For primary login, asyncDispatch returns immediately (<400ms) while email sends in background.
    // For resendOtp, we await delivery and surface real errors instead of silently faking success.
    const emailPayload = {
      to: normalizedEmail,
      recipientName,
      otp: plainOtp,
      purpose: otpType,
      expiresInMinutes: 10,
    };

    if (options?.asyncDispatch) {
      void emailService
        .sendOtpEmail(emailPayload)
        .then((res) => {
          if (!res.sent) {
            console.error('[OtpService] Background OTP email dispatch failed:', res.error || 'Unknown error');
          }
        })
        .catch((err) => {
          console.error('[OtpService] Background OTP email error:', err?.message || err);
        });
    } else {
      try {
        const mailRes = await emailService.sendOtpEmail(emailPayload);
        if (!mailRes.sent) {
          if (createdRecordId) {
            await this.otpRepo.deleteOtpById(createdRecordId).catch(() => { });
          }
          console.error('[OtpService] OTP email dispatch returned sent=false:', mailRes.error);
          throw new AppError('Could not deliver the verification email right now. Please try again shortly.', 502);
        }
      } catch (emailErr: any) {
        if (emailErr instanceof AppError) throw emailErr;
        if (createdRecordId) {
          await this.otpRepo.deleteOtpById(createdRecordId).catch(() => { });
        }
        console.error('[OtpService] Failed to dispatch OTP email:', emailErr);
        throw new AppError('Failed to dispatch verification code. Please try again.', 500);
      }
    }

    const masked = maskEmail(normalizedEmail);

    return {
      otpSessionId: createdRecordId || `otp_${Date.now()}`,
      maskedEmail: masked,
      expiresInSeconds: 600,
      message: `A 6-digit verification code has been dispatched to ${masked}.`,
    };
  }

  async resolveEmailBySessionId(otpSessionId: string): Promise<string | null> {
    if (!otpSessionId || !this.otpRepo.findOtpById) return null;
    const record = await this.otpRepo.findOtpById(otpSessionId.trim());
    return record?.email || null;
  }

  async hasActiveLoginSession(
    email: string,
    otpSessionId?: string,
    requireSessionIdMatch = false
  ): Promise<boolean> {
    const normalizedEmail = email.toLowerCase().trim();
    if (otpSessionId && this.otpRepo.findOtpById) {
      const byId = await this.otpRepo.findOtpById(otpSessionId.trim());
      if (byId && byId.email === normalizedEmail && byId.otpType === 'LOGIN_2FA' && !byId.isExpired()) {
        return true;
      }
      if (requireSessionIdMatch) {
        return false;
      }
    }
    if (requireSessionIdMatch) {
      return false;
    }
    const existing = await this.otpRepo.findOtpRecord(normalizedEmail, 'LOGIN_2FA');
    return Boolean(existing && !existing.isExpired());
  }

  async verifyOtp(email: string, otpCode: string, otpType: OtpType): Promise<boolean> {
    if (!email || !otpCode) {
      throw new AppError('Email and OTP code are required.', 400);
    }

    const normalizedEmail = email.toLowerCase().trim();
    const cleanCode = otpCode.trim();

    // 1. Retrieve the latest OTP document
    const otpRecord = await this.otpRepo.findOtpRecord(normalizedEmail, otpType);

    if (!otpRecord) {
      throw new AppError('Invalid or expired verification code. Please sign in again.', 400);
    }

    // 2. Enforce attempt limit BEFORE checking code
    if (otpRecord.attempts >= 5) {
      await this.otpRepo.deleteOtpById(String(otpRecord._id));
      throw new AppError('Too many incorrect OTP attempts. Please request a new verification code.', 429);
    }

    // 3. Check if expired
    if (otpRecord.isExpired()) {
      await this.otpRepo.deleteOtpById(String(otpRecord._id));
      throw new AppError('Invalid or expired verification code. Please sign in again.', 400);
    }

    // 4. Compare candidate code with hashed code
    const isMatch = await otpRecord.compareOtp(cleanCode);

    if (!isMatch) {
      await otpRecord.incrementAttempts();
      const remaining = Math.max(0, 5 - otpRecord.attempts);
      throw new AppError(`Incorrect verification code. ${remaining} attempt(s) remaining.`, 400);
    }

    // 5. Mark verified and delete OTP document to prevent replay attacks
    await this.otpRepo.deleteOtpById(String(otpRecord._id));

    return true;
  }
}

export const otpService = new OtpService();
export default otpService;
