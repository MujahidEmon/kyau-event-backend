import { getPrisma } from '../../config/prisma.js';
import { ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { can } from '../access-control/access-control.service.js';
import { PROFILE_PHOTO_EDGE, detectFileType, storePrivate, readPrivate } from './media.provider.js';

const VALID_PURPOSES = ['EVENT_COVER', 'PAYMENT_PROOF', 'REGISTRATION_DOCUMENT', 'SPEAKER_PHOTO', 'PROFILE_PHOTO', 'OTHER'];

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

  if (purpose === 'PROFILE_PHOTO' && !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
    const err = new Error('Invalid profile picture');
    err.validationErrors = [
      { field: 'file', code: 'unsupported_file_type', message: 'Profile picture must be a JPEG, PNG or WebP image' },
    ];
    throw err;
  }

  // The browser-supplied type and file name can say anything; check the bytes.
  if (detectFileType(file.buffer) !== file.mimetype) {
    const err = new Error('File content does not match its type');
    err.validationErrors = [
      {
        field: 'file',
        code: 'invalid_file_content',
        message: 'The file is damaged or is not really a JPEG, PNG, WebP or PDF',
      },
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

async function canReviewDocument(prisma, principal, mediaId) {
  const links = await prisma.registrationDocument.findMany({
    where: { mediaId },
    select: { registration: { select: { eventId: true, event: { select: { departmentId: true } } } } },
  });
  return links.some(({ registration }) =>
    can(principal, 'registration:read_participant_data', {
      eventId: registration.eventId,
      departmentId: registration.event.departmentId,
    }),
  );
}

/**
 * Read the bytes of a private media file for inline preview.
 *
 * The owner may always read their own file. Event covers are readable by any
 * signed-in user. A registration document is also readable by staff who may read
 * participant data for the event it was submitted to. Payment proofs stay
 * owner-only here; verifiers use the payments module.
 */
export async function getMediaContent(principal, id) {
  const prisma = getPrisma();
  const asset = await prisma.mediaAsset.findUnique({ where: { id } });
  if (!asset) throw new NotFoundError('Media not found');
  const allowed =
    asset.ownerUserId === principal.userId ||
    asset.purpose === 'EVENT_COVER' ||
    (asset.purpose === 'REGISTRATION_DOCUMENT' && (await canReviewDocument(prisma, principal, id)));
  if (!allowed) throw new ForbiddenError('You do not have access to this file');
  try {
    return await readPrivate(
      asset,
      asset.purpose === 'PROFILE_PHOTO' ? { maxEdge: PROFILE_PHOTO_EDGE } : {},
    );
  } catch {
    throw new NotFoundError('Media file not found');
  }
}

export { VALID_PURPOSES };
