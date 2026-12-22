import { RESEND_API_KEY, EMAIL_FROM, CURRENCY_SYMBOL } from '../config/utils.js';

export interface SendOtpOptions {
  to: string;
  recipientName?: string;
  otp: string;
  purpose: 'LOGIN_2FA' | 'FORGOT_PASSWORD' | 'PASSWORD_RESET';
  expiresInMinutes?: number;
}

export interface SendOrderEmailOptions {
  to: string;
  customerName: string;
  orderNumber: string;
  invoiceNumber: string;
  fulfillmentType: string;
  paymentMethod: string;
  paymentStatus: string;
  items: Array<{ name: string; quantity: number; price: number; total: number }>;
  subtotal: number;
  taxAmount: number;
  deliveryCharge: number;
  discountAmount: number;
  grandTotal: number;
  deliveryAddress?: string;
  upiUri?: string;
}

export interface SendRiderAssignedEmailOptions {
  to: string;
  customerName: string;
  orderNumber: string;
  invoiceNumber?: string;
  riderName: string;
  riderPhone: string;
  vehicleNumber?: string;
  estimatedArrival?: Date | string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  items: Array<{ name: string; quantity: number; price: number; total: number }>;
  grandTotal: number;
  paymentMethod?: string;
  paymentStatus?: string;
}

function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class EmailService {
  private apiKey: string;
  private fromAddress: string;

  constructor() {
    this.apiKey = process.env.RESEND_API_KEY || RESEND_API_KEY || '';
    this.fromAddress = process.env.EMAIL_FROM || process.env.RESEND_FROM || EMAIL_FROM || 'Hestiia Restaurant <onboarding@resend.dev>';

    if (this.apiKey) {
      console.log(`[EmailService] Resend API initialized successfully with from: ${this.fromAddress}`);
    } else {
      console.warn('[EmailService] RESEND_API_KEY not configured. Email dispatch disabled (console fallback).');
    }
  }

  private async dispatchViaResend(payload: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ sent: boolean; method: 'resend' | 'console'; id?: string; error?: string }> {
    if (!this.apiKey) {
      return { sent: true, method: 'console' };
    }

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.fromAddress,
          to: [payload.to],
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        }),
        // Prevent Resend DNS/network stalls from hanging backend auth requests
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(8000)
          : undefined,
      });

      const data = (await response.json()) as any;

      if (!response.ok) {
        console.warn(`[EmailService] Resend API responded with status ${response.status}:`, data?.message || data);
        return { sent: false, method: 'console', error: data?.message || 'Resend API error' };
      }

      console.log(`[EmailService] Email dispatched successfully via Resend. ID: ${data?.id}`);
      return { sent: true, method: 'resend', id: data?.id };
    } catch (err: any) {
      console.warn(`[EmailService] Network delivery via Resend failed: ${err?.message}`);
      return { sent: false, method: 'console', error: err?.message };
    }
  }

  /**
   * 1. Login / Recovery OTP Email
   */
  async sendOtpEmail(options: SendOtpOptions): Promise<{ sent: boolean; method: 'resend' | 'console'; id?: string; error?: string }> {
    const { to, recipientName = 'Hestiia User', otp, purpose, expiresInMinutes = 2 } = options;

    const isLogin = purpose === 'LOGIN_2FA';
    const title = isLogin ? 'Hestiia Portal — Sign-In OTP Verification' : 'Hestiia Portal — Password Reset Code';
    const subtitle = isLogin
      ? 'A sign-in request was initiated for your Hestiia Restaurant account.'
      : 'A password reset was requested for your Hestiia Restaurant account.';

    const safeName = escapeHtml(recipientName);
    const safeOtp = escapeHtml(otp);

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0d0c0b; color: #f4efe6; margin: 0; padding: 24px; }
          .container { max-width: 520px; margin: 0 auto; background: #181614; border: 1px solid #d4af37; border-radius: 16px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
          .header { text-align: center; border-bottom: 1px solid rgba(212,175,55,0.25); padding-bottom: 20px; margin-bottom: 24px; }
          .logo-text { font-size: 22px; font-weight: bold; letter-spacing: 2px; color: #d4af37; text-transform: uppercase; margin: 0; }
          .sub-logo { font-size: 11px; color: #b8aba0; letter-spacing: 1.5px; text-transform: uppercase; margin-top: 4px; }
          .content { text-align: center; }
          .otp-box { background: #100f0e; border: 2px dashed #d4af37; border-radius: 12px; padding: 18px 24px; font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #ffd700; margin: 24px 0; display: inline-block; }
          .note { font-size: 12px; color: #9c8e82; line-height: 1.6; margin-top: 20px; }
          .footer { text-align: center; font-size: 10px; color: #6e645c; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 16px; margin-top: 28px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1 class="logo-text">Hestiia Restaurant</h1>
            <div class="sub-logo">DIMISI Technologies Portal</div>
          </div>
          <div class="content">
            <h2 style="color: #f4efe6; font-size: 18px; margin-bottom: 8px;">${title}</h2>
            <p style="color: #b8aba0; font-size: 13px; line-height: 1.5;">Hello ${safeName}, ${subtitle}</p>
            <p style="color: #f4efe6; font-size: 13px;">Use this single-use verification code to complete login:</p>
            <div>
              <div class="otp-box">${safeOtp}</div>
            </div>
            <p class="note">
              This code will expire in <strong>${expiresInMinutes} minutes</strong>.<br>
              If you did not initiate this request, ignore this email or contact your administrator.
            </p>
          </div>
          <div class="footer">
            &copy; ${new Date().getFullYear()} Hestiia Restaurant &bull; DIMISI Technologies.
          </div>
        </div>
      </body>
      </html>
    `;

    return this.dispatchViaResend({
      to,
      subject: `[Hestiia] ${isLogin ? 'Login Verification OTP' : 'Password Reset OTP'}: ${otp}`,
      text: `${title}\n\nHello ${recipientName},\nYour verification code is: ${otp}\nThis code will expire in ${expiresInMinutes} minutes.\n\nHestiia Restaurant`,
      html: htmlContent,
    });
  }

  /**
   * 2. Customer Food Order Confirmation Email
   */
  async sendOrderConfirmationEmail(options: SendOrderEmailOptions): Promise<{ sent: boolean; method: 'resend' | 'console'; id?: string; error?: string }> {
    const safeName = escapeHtml(options.customerName);
    const safeOrderNo = escapeHtml(options.orderNumber);
    const safeInvoiceNo = escapeHtml(options.invoiceNumber);
    const safeFulfillment = escapeHtml(options.fulfillmentType.toUpperCase());
    const safeMethod = escapeHtml(options.paymentMethod.toUpperCase());
    const safeAddress = escapeHtml(options.deliveryAddress || '');
    const sym = CURRENCY_SYMBOL || '₹';

    const itemsRowsHtml = options.items
      .map(
        (item) => `
          <tr>
            <td style="padding: 8px 0; border-bottom: 1px solid #2b2622; color: #f4efe6;">${escapeHtml(item.name)} &times; ${Number(item.quantity)}</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #2b2622; text-align: right; color: #f4efe6;">${sym}${Number(item.total).toFixed(2)}</td>
          </tr>`
      )
      .join('');

    const itemsText = options.items
      .map((i) => `- ${i.name} x${i.quantity}: ${sym}${Number(i.total).toFixed(2)}`)
      .join('\n');

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0d0c0b; color: #f4efe6; margin: 0; padding: 24px; }
          .container { max-width: 560px; margin: 0 auto; background: #181614; border: 1px solid #d4af37; border-radius: 16px; padding: 28px; }
          .header { text-align: center; border-bottom: 1px solid rgba(212,175,55,0.25); padding-bottom: 16px; margin-bottom: 20px; }
          .logo-text { font-size: 22px; font-weight: bold; letter-spacing: 2px; color: #d4af37; margin: 0; }
          table { width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0; }
          .total-row { font-size: 16px; font-weight: bold; color: #ffd700; border-top: 1px solid #d4af37; }
          .meta { background: #100f0e; border-radius: 10px; padding: 12px 16px; font-size: 13px; color: #d6cbc0; margin-bottom: 16px; }
          .footer { text-align: center; font-size: 11px; color: #8c7f72; margin-top: 24px; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1 class="logo-text">HESTIIA RESTAURANT</h1>
            <p style="margin: 6px 0 0; color: #b8aba0; font-size: 13px;">Food Order Confirmation</p>
          </div>
          <p style="font-size: 14px; color: #f4efe6;">Namaste <strong>${safeName}</strong>,</p>
          <p style="font-size: 14px; color: #d6cbc0;">Thank you for ordering from Hestiia Restaurant! Your food order has been received by our kitchen.</p>
          <div class="meta">
            <div><strong>Order Number:</strong> ${safeOrderNo}</div>
            <div><strong>Invoice Number:</strong> ${safeInvoiceNo}</div>
            <div><strong>Order Type:</strong> ${safeFulfillment}</div>
            <div><strong>Payment Method:</strong> ${safeMethod} (${escapeHtml(options.paymentStatus)})</div>
            ${safeAddress ? `<div><strong>Address:</strong> ${safeAddress}</div>` : ''}
          </div>
          <table>
            ${itemsRowsHtml}
            <tr><td style="padding: 6px 0; color: #b8aba0;">Subtotal</td><td style="text-align: right;">${sym}${options.subtotal.toFixed(2)}</td></tr>
            <tr><td style="padding: 6px 0; color: #b8aba0;">Tax (GST)</td><td style="text-align: right;">${sym}${options.taxAmount.toFixed(2)}</td></tr>
            ${options.deliveryCharge > 0 ? `<tr><td style="padding: 6px 0; color: #b8aba0;">Delivery Fee</td><td style="text-align: right;">${sym}${options.deliveryCharge.toFixed(2)}</td></tr>` : ''}
            ${options.discountAmount > 0 ? `<tr><td style="padding: 6px 0; color: #10b981;">Discount</td><td style="text-align: right; color: #10b981;">-${sym}${options.discountAmount.toFixed(2)}</td></tr>` : ''}
            <tr class="total-row"><td style="padding: 10px 0;">Grand Total</td><td style="padding: 10px 0; text-align: right;">${sym}${options.grandTotal.toFixed(2)}</td></tr>
          </table>
          ${options.paymentMethod.toLowerCase() === 'upi' && options.paymentStatus !== 'paid'
        ? `<p style="font-size: 13px; color: #f4efe6; background: #100f0e; padding: 10px 14px; border-radius: 8px;">Scan the Hestiia UPI QR code and submit your UTR reference to confirm payment for Order <strong>${safeOrderNo}</strong>.</p>`
        : ''
      }
          <div class="footer">
            &copy; ${new Date().getFullYear()} Hestiia Restaurant &bull; We appreciate your dining order!
          </div>
        </div>
      </body>
      </html>
    `;

    return this.dispatchViaResend({
      to: options.to,
      subject: `Hestiia Food Order Confirmed — #${options.orderNumber}`,
      text: `Namaste ${options.customerName},\n\nYour Hestiia food order #${options.orderNumber} (Invoice: ${options.invoiceNumber}) has been received!\n\nItems:\n${itemsText}\n\nSubtotal: ${sym}${options.subtotal.toFixed(2)}\nTax: ${sym}${options.taxAmount.toFixed(2)}\nDelivery: ${sym}${options.deliveryCharge.toFixed(2)}\nDiscount: -${sym}${options.discountAmount.toFixed(2)}\nGrand Total: ${sym}${options.grandTotal.toFixed(2)}\nPayment: ${options.paymentMethod.toUpperCase()} (${options.paymentStatus})\n\nThank you for ordering from Hestiia Restaurant!`,
      html: htmlContent,
    });
  }

  /**
   * 3. Customer Delivery Rider Assignment Email (Rider Details + Order Details)
   */
  async sendRiderAssignedEmail(
    options: SendRiderAssignedEmailOptions
  ): Promise<{ sent: boolean; method: 'resend' | 'console'; id?: string; error?: string }> {
    const safeName = escapeHtml(options.customerName || 'Guest');
    const safeOrderNo = escapeHtml(options.orderNumber);
    const safeInvoiceNo = escapeHtml(options.invoiceNumber || '');
    const safeRiderName = escapeHtml(options.riderName);
    const safeRiderPhone = escapeHtml(options.riderPhone);
    const safeVehicle = escapeHtml(options.vehicleNumber || '');
    const safeAddress = escapeHtml(options.deliveryAddress || '');
    const safeNotes = escapeHtml(options.deliveryNotes || '');
    const safeMethod = escapeHtml((options.paymentMethod || '').toUpperCase());
    const safePayStatus = escapeHtml(options.paymentStatus || '');
    const sym = CURRENCY_SYMBOL || '₹';

    let etaFormatted = '';
    if (options.estimatedArrival) {
      const etaDate = new Date(options.estimatedArrival);
      if (!isNaN(etaDate.getTime())) {
        etaFormatted = etaDate.toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
        });
      }
    }

    const itemsRowsHtml = (options.items || [])
      .map(
        (item) => `
          <tr>
            <td style="padding: 8px 0; border-bottom: 1px solid #2b2622; color: #f4efe6;">${escapeHtml(item.name)} &times; ${Number(item.quantity)}</td>
            <td style="padding: 8px 0; border-bottom: 1px solid #2b2622; text-align: right; color: #f4efe6;">${sym}${Number(item.total).toFixed(2)}</td>
          </tr>`
      )
      .join('');

    const itemsText = (options.items || [])
      .map((i) => `- ${i.name} x${i.quantity}: ${sym}${Number(i.total).toFixed(2)}`)
      .join('\n');

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0d0c0b; color: #f4efe6; margin: 0; padding: 24px; }
          .container { max-width: 560px; margin: 0 auto; background: #181614; border: 1px solid #d4af37; border-radius: 16px; padding: 28px; }
          .header { text-align: center; border-bottom: 1px solid rgba(212,175,55,0.25); padding-bottom: 16px; margin-bottom: 20px; }
          .logo-text { font-size: 22px; font-weight: bold; letter-spacing: 2px; color: #d4af37; margin: 0; }
          .card { background: #100f0e; border: 1px solid rgba(212,175,55,0.25); border-radius: 10px; padding: 14px 16px; font-size: 13px; color: #d6cbc0; margin-bottom: 16px; line-height: 1.6; }
          .card-title { font-size: 11px; text-transform: uppercase; letter-spacing: 1.2px; color: #d4af37; font-weight: bold; margin: 0 0 8px; }
          table { width: 100%; border-collapse: collapse; font-size: 14px; margin: 14px 0; }
          .total-row { font-size: 16px; font-weight: bold; color: #ffd700; border-top: 1px solid #d4af37; }
          .footer { text-align: center; font-size: 11px; color: #8c7f72; margin-top: 24px; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1 class="logo-text">HESTIIA RESTAURANT</h1>
            <p style="margin: 6px 0 0; color: #b8aba0; font-size: 13px;">Delivery Partner Assigned</p>
          </div>
          <p style="font-size: 14px; color: #f4efe6;">Namaste <strong>${safeName}</strong>,</p>
          <p style="font-size: 14px; color: #d6cbc0;">A delivery partner has been assigned to your Hestiia order <strong>#${safeOrderNo}</strong>.</p>

          <div class="card">
            <div class="card-title">Rider Details</div>
            <div><strong>Rider Name:</strong> ${safeRiderName}</div>
            <div><strong>Rider Phone:</strong> <a href="tel:${safeRiderPhone}" style="color: #ffd700; text-decoration: none;">${safeRiderPhone}</a></div>
            ${safeVehicle ? `<div><strong>Vehicle Number:</strong> ${safeVehicle}</div>` : ''}
            ${etaFormatted ? `<div><strong>Estimated Arrival:</strong> ${escapeHtml(etaFormatted)}</div>` : ''}
            ${safeNotes ? `<div><strong>Dispatch Notes:</strong> ${safeNotes}</div>` : ''}
          </div>

          <div class="card">
            <div class="card-title">Order Details</div>
            <div><strong>Order Number:</strong> ${safeOrderNo}</div>
            ${safeInvoiceNo ? `<div><strong>Invoice Number:</strong> ${safeInvoiceNo}</div>` : ''}
            ${safeMethod ? `<div><strong>Payment:</strong> ${safeMethod}${safePayStatus ? ` (${safePayStatus})` : ''}</div>` : ''}
            ${safeAddress ? `<div><strong>Delivery Address:</strong> ${safeAddress}</div>` : ''}
          </div>

          <table>
            ${itemsRowsHtml}
            <tr class="total-row"><td style="padding: 10px 0;">Grand Total</td><td style="padding: 10px 0; text-align: right;">${sym}${Number(options.grandTotal || 0).toFixed(2)}</td></tr>
          </table>

          <div class="footer">
            &copy; ${new Date().getFullYear()} Hestiia Restaurant &bull; Pure Vegetarian Culinary Sanctuary
          </div>
        </div>
      </body>
      </html>
    `;

    return this.dispatchViaResend({
      to: options.to,
      subject: `Hestiia Delivery Update — Rider Assigned for Order #${options.orderNumber}`,
      text: `Namaste ${options.customerName || 'Guest'},\n\nA delivery partner has been assigned to your order #${options.orderNumber}.\n\nRider Details:\n- Name: ${options.riderName}\n- Phone: ${options.riderPhone}${options.vehicleNumber ? `\n- Vehicle: ${options.vehicleNumber}` : ''}${etaFormatted ? `\n- Estimated Arrival: ${etaFormatted}` : ''}\n\nOrder Details:\n${itemsText}\nGrand Total: ${sym}${Number(options.grandTotal || 0).toFixed(2)}${options.deliveryAddress ? `\nDelivery Address: ${options.deliveryAddress}` : ''}\n\nThank you for ordering from Hestiia Restaurant!`,
      html: htmlContent,
    });
  }
}

export const emailService = new EmailService();
export default emailService;
