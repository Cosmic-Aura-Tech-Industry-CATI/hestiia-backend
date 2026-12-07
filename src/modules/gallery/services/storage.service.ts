import fs from 'fs';
import path from 'path';
import { UPLOADS_DIR, QUARANTINE_UPLOADS_DIR } from '../../../shared/config/utils.js';
import { assertValidImageMagicBytes } from '../../../shared/middlewares/upload.middleware.js';
import { isCloudinaryConfigured, uploadToCloudinary, deleteFromCloudinary } from '../../../shared/config/cloudinary.js';
import { AppError } from '../../../shared/utils/appError.js';

export interface StorageUploadResult {
  imageUrl: string;
  publicId: string;
  storageProvider: 'cloudinary' | 'local';
  mimeType: string;
  fileSize: number;
  format?: string;
  width?: number;
  height?: number;
}

function ensureDir(dirPath: string): void {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } catch {
    throw new AppError('File storage initialization failed.', 500);
  }
}

export const storageService = {
  /**
   * Upload an image file to Cloudinary with local storage (or private quarantine) fallback
   */
  async uploadFile(
    file: Express.Multer.File,
    folder = 'restaurant/gallery',
    options: { quarantineLocal?: boolean } = {}
  ): Promise<StorageUploadResult> {
    if (!file || !file.path) {
      throw new AppError('No image file provided for upload.', 400);
    }

    assertValidImageMagicBytes(file.path);

    const fileSize = file.size || 0;
    const mimeType = file.mimetype || 'image/jpeg';
    let imageUrl = `/uploads/${file.filename}`;
    let publicId = `local_${file.filename}`;
    let storageProvider: 'cloudinary' | 'local' = 'local';
    let format = file.mimetype ? file.mimetype.split('/')[1] : 'jpeg';
    let width: number | undefined;
    let height: number | undefined;

    // Check if Cloudinary is active and temp file exists on disk
    if (isCloudinaryConfigured() && file.path && fs.existsSync(file.path)) {
      try {
        const cloudResult = await uploadToCloudinary(file.path, {
          folder,
          quality: 'auto',
          tags: ['restaurant_gallery', folder.replace('/', '_')],
        });

        imageUrl = cloudResult.secure_url;
        publicId = cloudResult.public_id;
        storageProvider = 'cloudinary';
        format = cloudResult.format || format;
        width = cloudResult.width;
        height = cloudResult.height;

        try {
          fs.unlinkSync(file.path);
        } catch {}

        return {
          imageUrl,
          publicId,
          storageProvider,
          mimeType,
          fileSize,
          format,
          width,
          height,
        };
      } catch (err: any) {
        console.warn('[StorageService] Cloudinary upload notice, using local path:', err?.message);
      }
    }

    // Move unapproved guest uploads out of static /uploads into private quarantine directory
    if (options.quarantineLocal && file.path && fs.existsSync(file.path)) {
      ensureDir(QUARANTINE_UPLOADS_DIR);
      const safeName = path.basename(file.filename);
      const quarantinePath = path.join(QUARANTINE_UPLOADS_DIR, safeName);
      try {
        fs.renameSync(file.path, quarantinePath);
      } catch {
        throw new AppError('File quarantine storage failed.', 500);
      }
      imageUrl = `/private/quarantine/${safeName}`;
      publicId = `quarantine_${safeName}`;
    }

    return {
      imageUrl,
      publicId,
      storageProvider,
      mimeType,
      fileSize,
      format,
      width,
      height,
    };
  },

  /**
   * Move an approved local upload from private quarantine to public /uploads
   */
  promoteFromQuarantine(publicId: string): { imageUrl: string; publicId: string } | null {
    if (!publicId || !publicId.startsWith('quarantine_')) return null;
    const cleanName = path.basename(publicId.replace(/^quarantine_/, ''));
    const srcPath = path.join(QUARANTINE_UPLOADS_DIR, cleanName);
    const destPath = path.join(UPLOADS_DIR, cleanName);
    ensureDir(UPLOADS_DIR);
    try {
      if (fs.existsSync(srcPath)) {
        fs.renameSync(srcPath, destPath);
      }
    } catch {
      throw new AppError('Failed to promote approved image file.', 500);
    }
    return {
      imageUrl: `/uploads/${cleanName}`,
      publicId: `local_${cleanName}`,
    };
  },

  /**
   * Move a rejected/removed local upload back into private quarantine
   */
  moveToQuarantine(publicId: string): { imageUrl: string; publicId: string } | null {
    if (!publicId || !publicId.startsWith('local_')) return null;
    const cleanName = path.basename(publicId.replace(/^local_/, ''));
    const srcPath = path.join(UPLOADS_DIR, cleanName);
    const destPath = path.join(QUARANTINE_UPLOADS_DIR, cleanName);
    ensureDir(QUARANTINE_UPLOADS_DIR);
    try {
      if (fs.existsSync(srcPath)) {
        fs.renameSync(srcPath, destPath);
      }
    } catch {
      throw new AppError('Failed to quarantine rejected image file.', 500);
    }
    return {
      imageUrl: `/private/quarantine/${cleanName}`,
      publicId: `quarantine_${cleanName}`,
    };
  },

  /**
   * Delete an asset from Cloudinary, public local storage, or private quarantine storage
   */
  async deleteFile(publicId: string, storageProvider: 'cloudinary' | 'local'): Promise<void> {
    if (!publicId) return;

    if (publicId.startsWith('quarantine_')) {
      const cleanName = path.basename(publicId.replace(/^quarantine_/, ''));
      const quarantinePath = path.join(QUARANTINE_UPLOADS_DIR, cleanName);
      try {
        if (fs.existsSync(quarantinePath)) {
          fs.unlinkSync(quarantinePath);
        }
      } catch (err: any) {
        console.warn('[StorageService] Quarantine file deletion notice:', err?.message);
      }
      return;
    }

    if (publicId.startsWith('local_') || storageProvider === 'local') {
      const cleanName = path.basename(publicId.replace(/^local_/, ''));
      const localPath = path.join(UPLOADS_DIR, cleanName);
      try {
        if (fs.existsSync(localPath)) {
          fs.unlinkSync(localPath);
        }
      } catch (err: any) {
        console.warn('[StorageService] Local file deletion notice:', err?.message);
      }
      return;
    }

    try {
      await deleteFromCloudinary(publicId);
    } catch (err: any) {
      console.warn('[StorageService] Asset deletion notice:', err?.message);
    }
  },
};

export default storageService;
