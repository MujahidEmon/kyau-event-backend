import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { validate } from '../../middlewares/validate.js';
import { uploadSingle } from '../../middlewares/upload.js';
import { success, created } from '../../utils/response.js';
import { z } from 'zod';
import { uploadMedia, getMediaContent, getOwnedMedia } from './media.service.js';

export const mediaRouter = Router();

const uploadMetaSchema = z.object({
  purpose: z.enum(['EVENT_COVER', 'PAYMENT_PROOF', 'REGISTRATION_DOCUMENT', 'SPEAKER_PHOTO', 'PROFILE_PHOTO', 'OTHER']),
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

const mediaIdParams = validate({ params: z.object({ id: z.string().uuid() }) });

mediaRouter.get('/:id/content', authenticate(), mediaIdParams, async (req, res) => {
  const file = await getMediaContent(req.principal, req.validated.params.id);
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Length', String(file.buffer.length));
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Disposition', 'inline');
  return res.status(200).send(file.buffer);
});

mediaRouter.get('/:id', authenticate(), mediaIdParams, async (req, res) => {
  const asset = await getOwnedMedia(req.auth.userId, req.validated.params.id);
  // Never expose a public URL; private files are served through an
  // access-checked pathway. Metadata only.
  return success(res, {
    message: 'OK',
    data: { id: asset.id, purpose: asset.purpose, isPrivate: asset.isPrivate, format: asset.format, bytes: asset.bytes },
  });
});
