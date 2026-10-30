// Payment card input helpers. The number and CVC live only in component state while the form is open: they are
// sent once to the server and cleared, never stored on the phone or logged.

/** Digits only, in groups of four ("4242 4242 4242 4242"). */
export function formatCardNumber(raw: string): string {
  return (raw.replace(/\D/g, '').slice(0, 19).match(/.{1,4}/g) ?? []).join(' ');
}

/** "0829" becomes "08/29". */
export function formatExpiry(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

/** "08/29" gives month 8 and year 2029; null if it isn't MM/YY with a real month. */
export function parseExpiry(text: string): { expMonth: number; expYear: number } | null {
  const m = /^(\d{2})\/(\d{2})$/.exec(text);
  if (!m) return null;
  const expMonth = Number(m[1]);
  if (expMonth < 1 || expMonth > 12) return null;
  return { expMonth, expYear: 2000 + Number(m[2]) };
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  [...digits].reverse().forEach((ch, i) => {
    let d = Number(ch);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  });
  return sum % 10 === 0;
}

export type CardFormErrors = { number?: string; expiry?: string; cvc?: string };

/** The server's error codes, so the form shows the same texts before and after the request. */
export function validateCard(number: string, expiry: string, cvc: string, now = new Date()): CardFormErrors {
  const errors: CardFormErrors = {};
  const digits = number.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19 || !luhnValid(digits)) errors.number = 'invalid_card';
  const exp = parseExpiry(expiry);
  if (!exp) errors.expiry = 'invalid_card_expiry';
  else if (exp.expYear * 12 + exp.expMonth < now.getFullYear() * 12 + now.getMonth() + 1) errors.expiry = 'card_expired';
  if (!/^\d{3,4}$/.test(cvc)) errors.cvc = 'invalid_card_cvc';
  return errors;
}
