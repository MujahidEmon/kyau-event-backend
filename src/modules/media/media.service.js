import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { storePrivate, readPrivate } from './media.provider.js';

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

/**
 * Fetch a media asset the caller owns AND that was uploaded for the expected
 * purpose. Attaching another user's file (or a file uploaded for a different
 * purpose, e.g. a payment proof reused as a registration document) is rejected
 * with 422 so the attempt is visible rather than silently accepted.
 */
export async function getOwnedMediaForPurpose(userId, id, purpose) {
  const asset = await getOwnedMedia(userId, id);
  if (asset.purpose !== purpose) {
    const err = new Error('Media purpose mismatch');
    err.validationErrors = [
      {
        field: 'documentMediaIds',
        code: 'invalid_purpose',
        message: `File ${id} was not uploaded as ${purpose}`,
      },
    ];
    throw err;
  }
  return asset;
}

/**
 * Read the bytes of a private media file for inline preview.
 *
 * The owner may always read their own file. EVENT_COVER images are also
 * readable by authenticated staff so event covers can be previewed. Payment
 * proofs and registration documents stay owner-only through this route.
 */
export async function getMediaContent(userId, id) {
  const prisma = getPrisma();
  const asset = await prisma.mediaAsset.findUnique({ where: { id } });
  if (!asset) throw new NotFoundError('Media not found');
  const allowed = asset.ownerUserId === userId || asset.purpose === 'EVENT_COVER';
  if (!allowed) throw new ForbiddenError('You do not have access to this file');
  try {
    return await readPrivate(asset);
  } catch {
    throw new NotFoundError('Media file not found');
  }
}

export { VALID_PURPOSES };
