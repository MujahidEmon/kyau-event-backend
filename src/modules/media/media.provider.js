import { randomUUID, createHash } from 'node:crypto';
import { mkdir, writeFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { env } from '../../config/env.js';
import { getCloudinary, isCloudinaryConfigured } from '../../config/cloudinary.js';

export const ALLOWED_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

/** MIME type according to the file's own signature bytes, or null. */
export function detectFileType(buffer) {
  if (!buffer?.length) return null;
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  // PDF readers accept a little leading data before the header.
  if (buffer.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
  return null;
}

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

/** Longest side, in pixels, of a profile photo. It is only ever shown small. */
export const PROFILE_PHOTO_EDGE = 512;
// Files this small are already quick to load, so they are sent as stored.
const SMALL_ENOUGH_BYTES = 200 * 1024;

/**
 * Validate a file before storage. Rejects on MIME type, extension, and size.
 * Returns a normalized descriptor or throws a ValidationError-shaped error.
 */
export function validateUpload({ mimetype, originalname, size }) {
  const errors = [];

  if (!ALLOWED_MIME_TYPES.includes(mimetype)) {
    errors.push({
      field: 'file',
      code: 'unsupported_file_type',
      message: `Unsupported file type: ${mimetype || 'unknown'}. Allowed: JPEG, PNG, WebP, PDF.`,
    });
  }

  const ext = String(originalname || '').toLowerCase().split('.').pop();
  const allowedExt = ['jpg', 'jpeg', 'png', 'webp', 'pdf'];
  if (!allowedExt.includes(ext)) {
    errors.push({
      field: 'file',
      code: 'unsupported_extension',
      message: `Unsupported file extension: .${ext || 'none'}`,
    });
  }

  if (typeof size !== 'number' || size <= 0) {
    errors.push({ field: 'file', code: 'empty_file', message: 'File is empty' });
  } else if (size > MAX_UPLOAD_BYTES) {
    errors.push({
      field: 'file',
      code: 'file_too_large',
      message: `File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB limit`,
    });
  }

  if (errors.length > 0) {
    const err = new Error('Invalid upload');
    err.validationErrors = errors;
    throw err;
  }

  return { ext, size };
}

/**
 * Store a file privately and record its metadata.
 *
 * - With Cloudinary configured: uploads to a private, authenticated asset.
 * - Without it (development/test only): writes to an isolated temp directory and
 *   returns a `local:` public id. Production refuses to use this path.
 *
 * Returns { cloudinaryPublicId, resourceType, format, bytes, storage }.
 */
export async function storePrivate(ownerUserId, purpose, buffer, { mimetype, originalname } = {}) {
  const { size } = validateUpload({ mimetype, originalname, size: buffer?.length });

  // Tests must never depend on an external provider. Even if Cloudinary env
  // values are present (as they are in CI), use the local private fallback.
  if (!env.isTest && isCloudinaryConfigured()) {
    const cloudinary = await getCloudinary();
    const uploaded = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: `kyau-events/${purpose.toLowerCase()}/${ownerUserId}`,
          type: 'private',
          access_mode: 'authenticated',
          ...(purpose === 'PROFILE_PHOTO'
            ? {
                resource_type: 'image',
                // Turn the photo upright first: shrinking drops its rotation tag.
                transformation: [
                  { angle: 'exif' },
                  { width: PROFILE_PHOTO_EDGE, height: PROFILE_PHOTO_EDGE, crop: 'limit' },
                ],
              }
            : { resource_type: 'auto' }),
        },
        (error, result) => (error ? reject(error) : resolve(result)),
      );
      stream.end(buffer);
    });
    return {
      cloudinaryPublicId: uploaded.public_id,
      resourceType: uploaded.resource_type,
      format: uploaded.format ?? null,
      bytes: uploaded.bytes ?? size,
      storage: 'cloudinary',
    };
  }

  if (env.isProduction) {
    throw new Error('Private file storage is not configured (Cloudinary required in production)');
  }

  // Development fallback. Files live outside the repo and are never served
  // publicly — content is addressed by an opaque id and only returned through an
  // access-checked download endpoint.
  const id = `local:${randomUUID()}`;
  const dir = join(tmpdir(), 'kyau-events-private');
  await mkdir(dir, { recursive: true });
  const digest = createHash('sha256').update(buffer).digest('hex').slice(0, 16);
  await writeFile(join(dir, `${id.replace('local:', '')}-${digest}.bin`), buffer);

  return {
    cloudinaryPublicId: id,
    resourceType: mimetype?.startsWith('image/') ? 'image' : 'raw',
    format: String(originalname || '').split('.').pop() ?? null,
    bytes: size,
    storage: 'local-dev',
  };
}

const MIME_BY_FORMAT = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
});

export function contentTypeForFormat(format) {
  return MIME_BY_FORMAT[String(format || '').toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Read a privately stored file through the server (never a public URL).
 * Development files live in the local temp fallback; production files are
 * fetched through a signed Cloudinary private-download URL.
 *
 * `maxEdge` asks for an image scaled down to that many pixels. If the smaller
 * version is not available, the stored file is returned instead.
 */
export async function readPrivate(asset, { maxEdge } = {}) {
  const contentType = contentTypeForFormat(asset.format);
  const publicId = String(asset.cloudinaryPublicId ?? '');

  if (publicId.startsWith('local:')) {
    const token = publicId.slice(6);
    const dir = join(tmpdir(), 'kyau-events-private');
    let names = [];
    try {
      names = await readdir(dir);
    } catch {
      names = [];
    }
    const name = names.find((entry) => entry.startsWith(`${token}-`) && entry.endsWith('.bin'));
    if (!name) throw new Error('Stored file not found');
    const buffer = await readFile(join(dir, name));
    return { buffer, contentType };
  }

  if (!isCloudinaryConfigured()) {
    throw new Error('Private file storage is not configured');
  }
  const cloudinary = await getCloudinary();
  if (maxEdge && asset.resourceType === 'image' && !(asset.bytes <= SMALL_ENOUGH_BYTES)) {
    const smallUrl = cloudinary.url(publicId, {
      resource_type: 'image',
      type: 'private',
      format: asset.format || undefined,
      secure: true,
      sign_url: true,
      transformation: [{ width: maxEdge, height: maxEdge, crop: 'limit' }],
    });
    const small = await fetch(smallUrl).catch(() => null);
    if (small?.ok) {
      return {
        buffer: Buffer.from(await small.arrayBuffer()),
        contentType: small.headers.get('content-type') || contentType,
      };
    }
  }
  const url = cloudinary.utils.private_download_url(publicId, asset.format || '', {
    resource_type: asset.resourceType || 'image',
    type: 'private',
  });
  const response = await fetch(url);
  if (!response.ok) throw new Error('Stored file could not be fetched');
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    buffer,
    contentType: response.headers.get('content-type') || contentType,
  };
}
