import { env } from '../config/env.js';

/** The web app's public verification page, or null when no base URL is set. */
export function certificateVerifyUrl(verificationCode) {
  const base = env.CERTIFICATE_VERIFY_BASE_URL || env.PUBLIC_APP_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/certifications/verify/${encodeURIComponent(verificationCode)}`;
}
