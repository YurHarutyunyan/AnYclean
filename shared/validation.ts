/**
 * Normalizes an Armenian mobile number to +374XXXXXXXX, or returns null if it isn't one.
 * Accepts +374…, 0… and a bare 374… (SMS gateways often drop the +).
 */
export function normalizePhone(phone: string): string | null {
  const digits = phone.replace(/[\s()-]/g, '');
  const match = /^(?:\+?374|0)(\d{8})$/.exec(digits);
  return match ? `+374${match[1]}` : null;
}

export function isValidPhone(phone: string): boolean {
  return normalizePhone(phone) !== null;
}

export const MIN_ADDRESS_LENGTH = 5;

/** Client account passwords: at least this long (no other rules), at most MAX_PASSWORD_LENGTH. */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/** Login names: 2 to 40 characters. */
export const MIN_USERNAME_LENGTH = 2;
export const MAX_USERNAME_LENGTH = 40;

/**
 * A login name as shown (`name`: NFC, trimmed, runs of spaces collapsed) and as compared (`key`: lower-cased), or null
 * if it can't be one: letters of any script, digits, space, dot, dash and underscore only (so never an `@`).
 */
export function normalizeUsername(raw: string): { name: string; key: string } | null {
  const name = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (name.length < MIN_USERNAME_LENGTH || name.length > MAX_USERNAME_LENGTH) return null;
  if (!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(name)) return null;
  return { name, key: name.toLowerCase().normalize('NFC') };
}

/** An email address as stored: trimmed and lower-case, or null if it can't be one. Deliberately loose: a typo is caught by the reset code never arriving. */
export function normalizeEmail(email: string): string | null {
  const value = email.trim().toLowerCase();
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) ? value : null;
}

export function isValidEmail(email: string): boolean {
  return normalizeEmail(email) !== null;
}
