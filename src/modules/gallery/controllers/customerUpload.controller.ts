import { Request, Response } from 'express';
import fs from 'fs';
import { catchAsync } from '../../../shared/utils/index.js';
import { sendSuccess } from '../../../shared/responses/index.js';
import { AppError } from '../../../shared/utils/appError.js';
import { customerUploadService } from '../services/customerUpload.service.js';

function pickSingleUploadedFile(req: Request): Express.Multer.File | undefined {
  if (req.file) return req.file;
  if (Array.isArray(req.files)) return req.files[0];
  if (req.files && typeof req.files === 'object') {
    const map = req.files as Record<string, Express.Multer.File[]>;
    return map.photo?.[0] || map.image?.[0] || Object.values(map).flat()[0];
  }
  return undefined;
}

export const customerUploadController = {
  /**
   * POST /api/v1/gallery/uploads
   * Guest customer photo submission
   */
  submitPhoto: catchAsync(async (req: Request, res: Response) => {
    const file = pickSingleUploadedFile(req);
    const guestId = req.guestId;
    if (!guestId) {
      if (file?.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch {}
      }
      throw new AppError('Guest identity not initialized.', 401);
    }

    const { caption, sectionId } = req.body;
    try {
      const submission = await customerUploadService.submitCustomerPhoto(file as any, guestId, caption, sectionId);
      sendSuccess(res, { submission }, 201, 'Photograph submitted successfully for staff review');
    } catch (err) {
      if (file?.path && fs.existsSync(file.path)) {
        try { fs.unlinkSync(file.path); } catch {}
      }
      throw err;
    }
  }),

  /**
   * GET /api/v1/gallery/my-uploads
   * List photos uploaded by the current guest session
   */
  getMyUploads: catchAsync(async (req: Request, res: Response) => {
    const guestId = req.guestId;
    if (!guestId) {
      throw new AppError('Guest identity not initialized.', 401);
    }

    const uploads = await customerUploadService.getMyUploads(guestId);
    sendSuccess(res, { uploads });
  }),

  /**
   * DELETE /api/v1/gallery/my-uploads/:id
   * Delete customer's own uploaded photo
   */
  deleteMyUpload: catchAsync(async (req: Request, res: Response) => {
    const guestId = req.guestId;
    if (!guestId) {
      throw new AppError('Guest identity not initialized.', 401);
    }

    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const result = await customerUploadService.deleteMyUpload(guestId, id);
    sendSuccess(res, result, 200, result.message);
  }),
};

export default customerUploadController;
