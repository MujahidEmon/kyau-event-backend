import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { storePrivate } from './media.provider.js';

const VALID_PURPOSES = ['EVENT_COVER', 'PAYMENT_PROOF', 'REGISTRATION_DOCUMENT', 'SPEAKER_PHOTO', 'OTHER'];

/**
 * Store an uploaded file privately and record a media asset owned by the caller.
 */
export async function uploadMedia(userId, file, { purpose }) {
  if (!VALID_PURPOSES.includes(purpose)) {
    const err = new Error('Invalid purpose');
    err.validationErrors = [
      { field: 'purpose', code: 'invalid_purpose', message: `Purpose must be one of: ${VALID_PURPOSES.join(', ')}` },
    ];
    throw err;
  }

  const stored = await storePrivate(userId, purpose, file.buffer, {
    mimetype: file.mimetype,
    originalname: file.originalname,
  });

  const prisma = getPrisma();
  const asset = await prisma.mediaAsset.create({
    data: {
      ownerUserId: userId,
      purpose,
      cloudinaryPublicId: stored.cloudinaryPublicId,
      resourceType: stored.resourceType,
      format: stored.format,
      bytes: stored.bytes,
      isPrivate: true,
    },
  });

  return {
    id: asset.id,
    purpose: asset.purpose,
    bytes: asset.bytes,
    format: asset.format,
    isPrivate: asset.isPrivate,
    storage: stored.storage,
  };
}

/**
 * Fetch a media asset the caller is allowed to see.
 *
 * Payment proof is restricted to the owner and authorized staff (verifiers);
 * this helper enforces ownership only — staff access is layered on by the
 * payments module. Never returns a public URL.
 */
export async function getOwnedMedia(userId, id) {
  const prisma = getPrisma();
  const asset = await prisma.mediaAsset.findUnique({ where: { id } });
  if (!asset) throw new NotFoundError('Media not found');
  if (asset.ownerUserId !== userId) throw new ForbiddenError('You do not have access to this file');
  return asset;
}

export { VALID_PURPOSES };
