import { Router } from 'express';
import { protect, restrictTo } from '../../shared/middlewares/auth.middleware.js';
import { upload } from '../../shared/middlewares/upload.middleware.js';
import * as uploadController from './upload.controller.js';

const router = Router();

// Protected Admin routes (all upload & storage status endpoints require Admin role)
router.use(protect, restrictTo('ADMIN', 'SUPERADMIN', 'MANAGER'));

// Operational status check
router.get('/status', uploadController.getStatus);

// Single file upload (accepts field 'image')
router.post('/', upload.single('image'), uploadController.uploadImage);
router.post('/single', upload.single('image'), uploadController.uploadImage);

// Multi-file upload (up to 10 images)
router.post('/multiple', upload.array('images', 10), uploadController.uploadMultiple);

// Storage analytics
router.get('/stats', uploadController.getStorageStats);

// Delete uploaded asset
router.delete('/:filename', uploadController.deleteUploadedFile);

export default router;
export const uploadRouter = router;
