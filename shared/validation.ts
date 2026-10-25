/** Normalizes an Armenian mobile number to +374XXXXXXXX, or returns null if it isn't one. */
export function normalizePhone(phone: string): string | null {
  const digits = phone.replace(/[\s()-]/g, '');
  const match = /^(?:\+374|0)(\d{8})$/.exec(digits);
  return match ? `+374${match[1]}` : null;
}

export function isValidPhone(phone: string): boolean {
  return normalizePhone(phone) !== null;
}

export const MIN_PASSWORD_LENGTH = 6;
export const MIN_ADDRESS_LENGTH = 5;
