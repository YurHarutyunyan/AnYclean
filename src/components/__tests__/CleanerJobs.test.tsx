import type { CleanerJob, JobOffer } from '@shared/types';
import { CleanerJobs } from '@/components/CleanerJobs';
import { api } from '@/lib/api';
import { flush, render } from '@/test/render';

// Keys stand in for texts; the values are appended so the numbers can be checked.
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${Object.values(o).join(' ')}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/WorkPhotoSection', () => ({ WorkPhotoSection: () => null }));
jest.mock('@/lib/haptics', () => ({ successFeedback: jest.fn(), selectionFeedback: jest.fn() }));
jest.mock('@/lib/tracking', () => ({ syncTracking: jest.fn().mockResolvedValue('off') }));
// Loads once instead of polling.
jest.mock('@/lib/usePolling', () => ({
  usePolling: (load: () => void) => jest.requireActual('react').useEffect(() => void load(), []),
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  api: { cleanerOffers: jest.fn(), cleanerJobs: jest.fn() },
}));

const mocked = api as unknown as Record<string, jest.Mock>;
const job: CleanerJob = {
  id: 1,
  status: 'assigned',
  scheduledAt: '2026-10-06T08:00:00Z',
  hours: 2,
  address: 'Abovyan 1',
  district: null,
  location: null,
  apartmentSize: '1',
  deep: false,
  windows: false,
  confirmation: 'confirmed',
  cashToCollect: 20_000,
  startedAt: null,
  finishedAt: null,
  clientConfirmation: null,
  photos: { before: [], after: [] },
};

describe('job cards', () => {
  it('tells a cash job what to collect and what fee comes off her balance', async () => {
    mocked.cleanerOffers.mockResolvedValue({ offers: [] });
    mocked.cleanerJobs.mockResolvedValue({ jobs: [job] });
    const screen = await render(<CleanerJobs />);
    await flush();
    expect(screen.text()).toContain('jobs.collectCashFee 20 000 ֏ 4 000 ֏ 20');
  });

  it('tells a card job what she earns, on an offer too', async () => {
    const offer: JobOffer = { offerId: 5, expiresAt: '2099-01-01T00:00:00Z', distanceKm: 1, job: { ...job, id: 2, cashToCollect: 0 } };
    mocked.cleanerOffers.mockResolvedValue({ offers: [offer] });
    mocked.cleanerJobs.mockResolvedValue({ jobs: [] });
    const screen = await render(<CleanerJobs />);
    await flush();
    expect(screen.text()).toMatch(/jobs\.cardEarn \d[\d ]* ֏ 80/);
  });
});
