import bcrypt from 'bcryptjs';

// bcryptjs v2 is CommonJS; use the default import so this works under Node's
// real ESM loader (named imports only work via bundler interop).
const { hash, compare } = bcrypt;

// bcrypt cost. 12 is a reasonable default for 2026-era hardware.
const DEFAULT_ROUNDS = 12;

export async function hashPassword(plain, rounds = DEFAULT_ROUNDS) {
  return hash(plain, rounds);
}

export async function verifyPassword(plain, passwordHash) {
  if (!passwordHash) return false;
  return compare(plain, passwordHash);
}
