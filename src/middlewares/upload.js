import multer from 'multer';
import { MAX_UPLOAD_BYTES, ALLOWED_MIME_TYPES } from '../modules/media/media.provider.js';

/**
 * In-memory single-file upload. Files are never written to the server's public
 * filesystem by multer; the media provider decides where private bytes live.
 */
export const uploadSingle = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      const err = new Error('Unsupported file type');
      err.code = 'UNSUPPORTED_FILE_TYPE';
      return cb(err);
    }
    return cb(null, true);
  },
}).single('file');
