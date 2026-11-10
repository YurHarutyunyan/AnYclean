import type { CleanerJob } from '@shared/types';
import { serviceFee } from '@shared/pricing';

import { jobEarnings } from '@/lib/earnings';

const job = (over: Partial<CleanerJob>) =>
  ({ apartmentSize: '2', deep: false, windows: false, scheduledAt: '2026-11-03T06:00:00.000Z', cashToCollect: 0, ...over }) as CleanerJob;

describe('jobEarnings', () => {
  it('takes the fee off the cash to collect', () => {
    const e = jobEarnings(job({ cashToCollect: 20_700 }));
    expect(e).toEqual({ cash: true, price: 20_700, fee: serviceFee(20_700), share: 20_700 - serviceFee(20_700), extraCash: 0 });
  });

  it('on a card job whose price was raised on site, counts the share of the whole price and the cash extra', () => {
    const e = jobEarnings(job({ total: 25_800, cashToCollect: 5_100 }));
    expect(e).toEqual({ cash: false, price: 25_800, fee: serviceFee(25_800), share: 25_800 - serviceFee(25_800), extraCash: 5_100 });
  });

  it('treats a cash job with its total as cash', () => {
    expect(jobEarnings(job({ total: 20_700, cashToCollect: 20_700 })).cash).toBe(true);
  });

  it('uses the order total for a card job, so a promo discount is counted', () => {
    const e = jobEarnings(job({ total: 15_800 }));
    expect(e.cash).toBe(false);
    expect(e.price).toBe(15_800);
    expect(e.share).toBe(15_800 - serviceFee(15_800));
  });

  it('estimates a card job from size and add-ons when an older server sends no total', () => {
    const e = jobEarnings(job({}));
    expect(e.price).toBeGreaterThan(0);
    expect(e.share + e.fee).toBe(e.price);
  });
});
