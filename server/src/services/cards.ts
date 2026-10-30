// The client's saved card (mock). Only the brand, last four digits, expiry and the provider's opaque token are kept.
// The number and CVC exist only inside one tokenize call and are never stored or logged. When a real provider is
// connected, its hosted card page replaces the number form, so the number never reaches this server at all.
import type { CardBrand, SavedCard } from '../../../shared/types';
import type { DB } from '../db';
import { HttpError } from '../errors';

export type CardInput = { number: string; expMonth: number; expYear: number; cvc: string };
export type TokenizedCard = SavedCard & { token: string };

/** The only numbers test mode takes: Visa, Mastercard and an Arca-style one (all pass the Luhn check). */
export const TEST_CARD_NUMBERS = new Set(['4242424242424242', '5555555555554444', '9051111111111112']);

function luhn(digits: string): boolean {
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

export function cardBrand(number: string): CardBrand {
  if (number.startsWith('4')) return 'visa';
  if (/^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/.test(number)) return 'mastercard';
  if (/^905[12]/.test(number)) return 'arca';
  return 'other';
}

/** Checks the number (Luhn), expiry (this month or later) and CVC; returns the clean number and brand. */
export function checkCard(card: CardInput, now = new Date()): CardInput & { brand: CardBrand } {
  const number = String(card.number).replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(number) || !luhn(number)) throw new HttpError(400, 'invalid_card');
  const { expMonth, expYear } = card;
  if (!Number.isInteger(expMonth) || !Number.isInteger(expYear) || expMonth < 1 || expMonth > 12 || expYear < 2000 || expYear > 2100) {
    throw new HttpError(400, 'invalid_card_expiry');
  }
  if (expYear * 12 + expMonth < now.getFullYear() * 12 + now.getMonth() + 1) throw new HttpError(400, 'card_expired');
  if (!/^\d{3,4}$/.test(String(card.cvc))) throw new HttpError(400, 'invalid_card_cvc');
  return { number, expMonth, expYear, cvc: String(card.cvc), brand: cardBrand(number) };
}

export function getCard(db: DB, userId: number): SavedCard | null {
  const r = db
    .prepare('SELECT brand, last4, exp_month AS expMonth, exp_year AS expYear FROM saved_cards WHERE user_id = ?')
    .get(userId) as SavedCard | undefined;
  return r ?? null;
}

export function getCardToken(db: DB, userId: number): string | null {
  const r = db.prepare('SELECT provider_token FROM saved_cards WHERE user_id = ?').get(userId) as
    | { provider_token: string }
    | undefined;
  return r?.provider_token ?? null;
}

/** Replaces the account's card with the tokenized one. Nothing but the token's fields is written. */
export function saveCard(db: DB, userId: number, card: TokenizedCard): SavedCard {
  db.prepare(
    `INSERT INTO saved_cards (user_id, brand, last4, exp_month, exp_year, provider_token) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET brand = excluded.brand, last4 = excluded.last4, exp_month = excluded.exp_month,
       exp_year = excluded.exp_year, provider_token = excluded.provider_token,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
  ).run(userId, card.brand, card.last4, card.expMonth, card.expYear, card.token);
  return { brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear };
}

export function removeCard(db: DB, userId: number) {
  db.prepare('DELETE FROM saved_cards WHERE user_id = ?').run(userId);
}
