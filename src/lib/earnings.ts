import { calculatePrice, SERVICE_FEE, serviceFee } from '@shared/pricing';
import type { CleanerBalance, CleanerJob } from '@shared/types';

/** The fee as a whole percent, for display. */
export const FEE_PERCENT = Math.round(SERVICE_FEE * 100);

/** Upper case without spaces or dashes; null when it isn't an Armenian IBAN (AM and 18 digits), as the server checks. */
export function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/[\s-]/g, '').toUpperCase();
  return /^AM\d{18}$/.test(iban) ? iban : null;
}

/** The country and the last four digits: AM**************1234. */
export const maskIban = (iban: string) => `${iban.slice(0, 2)}${'*'.repeat(iban.length - 6)}${iban.slice(-4)}`;

export type WithdrawBlock = 'negative' | 'belowMinimum' | 'noAccount' | 'pending';

/** Why she can't withdraw right now (null: she can). */
export function withdrawBlock(b: CleanerBalance): WithdrawBlock | null {
  if (b.canWithdraw) return null;
  if (b.balance < 0) return 'negative';
  if (b.balance < b.minPayout) return 'belowMinimum';
  if (!b.payoutAccount) return 'noAccount';
  return 'pending';
}

/**
 * What a job pays her. Cash: the price is what she collects. Card: her share; `extraCash` is what she also collects
 * when the price was raised on site after the card paid. Older servers send no total: a card job's price is then
 * worked out from the size and add-ons (a promo code would make the real amount lower).
 */
export function jobEarnings(job: CleanerJob) {
  const price =
    job.total ??
    (job.cashToCollect > 0
      ? job.cashToCollect
      :
      calculatePrice({
        size: job.apartmentSize,
        areaM2: job.areaM2,
        addons: { deep: job.deep, windows: job.windows },
        scheduledAt: job.scheduledAt,
      }).total);
  const cash = job.cashToCollect > 0 && job.cashToCollect >= price;
  const extraCash = !cash ? job.cashToCollect : 0;
  const fee = serviceFee(price);
  return { cash, price, fee, share: price - fee, extraCash };
}
