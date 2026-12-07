import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { UPLOADS_DIR } from '../config/utils.js';
import { AppError } from '../utils/appError.js';

const MIME_TO_EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/avif': ['.avif'],
};

const ALLOWED_EXTENSIONS = new Set(Object.values(MIME_TO_EXTENSIONS).flat());

/**
 * Verify binary file magic header matches an allowed raster image format.
 * Cleans up the uploaded temporary file if verification fails.
 */
export function assertValidImageMagicBytes(filePath: string): void {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new AppError('Uploaded file could not be verified.', 400);
  }

  let fd: number | null = null;
  let isValid = false;
  try {
    const buffer = Buffer.alloc(12);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
    if (bytesRead >= 4) {
      const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
      const isGif =
        buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38 &&
        (buffer[4] === 0x37 || buffer[4] === 0x39) &&
        buffer[5] === 0x61;
      const isWebp =
        bytesRead >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP';
      const isAvif =
        bytesRead >= 12 &&
        buffer.subarray(4, 8).toString('ascii') === 'ftyp' &&
        ['avif', 'avis', 'mif1'].includes(buffer.subarray(8, 12).toString('ascii'));

      isValid = isJpeg || isPng || isGif || isWebp || isAvif;
    }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }

  if (!isValid) {
    try {
      fs.unlinkSync(filePath);
    } catch {}
    throw new AppError('Invalid or corrupted image binary signature.', 400);
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.jpg';
    const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    cb(null, `${uniqueSuffix}${safeExt}`);
  },
});

export const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 10 }, // 5MB max per file, max 10 files
  fileFilter: (_req, file, cb) => {
    const allowedExts = MIME_TO_EXTENSIONS[file.mimetype];
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowedExts || !allowedExts.includes(ext)) {
      cb(new AppError('Invalid file type or extension. Only JPG, PNG, WEBP, GIF, and AVIF images are allowed.', 400));
      return;
    }
    cb(null, true);
  },
});

export default upload;
