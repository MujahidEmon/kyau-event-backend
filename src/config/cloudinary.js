import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Whether Cloudinary is fully configured. When it is not, the media module falls
 * back to a local development provider that records files on disk. The local
 * provider must NEVER be used in production.
 */
export function isCloudinaryConfigured() {
  return Boolean(
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET,
  );
}

let client = null;

/**
 * Lazily create a Cloudinary client. The SDK is imported dynamically so the app
 * boots even when `cloudinary` is not installed (development without media).
 */
export async function getCloudinary() {
  if (!isCloudinaryConfigured()) {
    return null;
  }
  if (client) return client;

  const { v2 } = await import('cloudinary');
  v2.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  client = v2;
  logger.info('cloudinary_configured');
  return client;
}

/**
 * Guard for production: media uploads must use real managed storage, never the
 * local fallback, because payment proof and participant documents are private.
 */
export function assertStorageAvailable() {
  if (env.isProduction && !isCloudinaryConfigured()) {
    throw new Error('Cloudinary credentials are required in production for private file storage');
  }
}
