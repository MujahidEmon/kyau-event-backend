import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { uploadSingle } from '../../middlewares/upload.js';
import { success, created } from '../../utils/response.js';
import { z } from 'zod';
import { uploadMedia } from './media.service.js';

export const mediaRouter = Router();

const uploadMetaSchema = z.object({
  purpose: z.enum(['EVENT_COVER', 'PAYMENT_PROOF', 'REGISTRATION_DOCUMENT', 'SPEAKER_PHOTO', 'OTHER']),
});

mediaRouter.post(
  '/uploads',
  authenticate(),
  uploadSingle,
  (req, res, next) => {
    // Surface multer errors (size limit, unsupported type) as validation errors.
    if (req.fileError) return next(req.fileError);
    return next();
  },
  (req, res, next) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No file uploaded',
        code: 'validation_error',
        errors: [{ field: 'file', code: 'required', message: 'A file is required' }],
      });
    }
    const parsed = uploadMetaSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        code: 'validation_error',
        errors: parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'purpose', code: i.code, message: i.message })),
      });
    }
    req.uploadMeta = parsed.data;
    return next();
  },
  async (req, res) => {
    const asset = await uploadMedia(req.auth.userId, req.file, req.uploadMeta);
    return created(res, { message: 'File uploaded', data: asset });
  },
);

mediaRouter.get('/:id', authenticate(), async (req, res) => {
  const { getOwnedMedia } = await import('./media.service.js');
  const asset = await getOwnedMedia(req.auth.userId, req.params.id);
  // Never expose a public URL; private files are served through an
  // access-checked pathway. Metadata only.
  return success(res, {
    message: 'OK',
    data: { id: asset.id, purpose: asset.purpose, isPrivate: asset.isPrivate, format: asset.format, bytes: asset.bytes },
  });
});
