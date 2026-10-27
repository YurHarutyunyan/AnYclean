import { OnTheWay } from '@/components/OnTheWay';
import { render } from '@/test/render';
import type { OrderDetail } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number }) => (o?.count !== undefined ? `${key}:${o.count}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/components/TrackMap', () => ({ TrackMap: () => null }));

const spot = { lat: 40.18, lng: 44.51 };
const order = (minutesAgo: number) =>
  ({
    location: spot,
    cleanerOnTheWay: {
      location: spot,
      updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
      distanceKm: 2.5,
      etaMinutes: 9,
    },
  }) as unknown as OrderDetail;

describe('client on-the-way view', () => {
  it('shows the estimate while the position is fresh', async () => {
    const screen = await render(<OnTheWay order={order(1)} />);
    expect(screen.text()).toContain('tracking.eta:9');
    expect(screen.text()).toContain('tracking.distance');
    expect(screen.text()).toContain('tracking.estimateNote');
    expect(screen.text()).not.toContain('tracking.stale');
  });

  it('says the location is not updating once it is 5 minutes old, and drops the estimate', async () => {
    const screen = await render(<OnTheWay order={order(6)} />);
    expect(screen.text()).toContain('tracking.stale');
    expect(screen.text()).toContain('tracking.updatedAgo:6');
    expect(screen.text()).not.toContain('tracking.eta');
    expect(screen.text()).not.toContain('tracking.distance');
  });

  it('is not stale just under 5 minutes', async () => {
    const screen = await render(<OnTheWay order={order(4)} />);
    expect(screen.text()).not.toContain('tracking.stale');
  });
});
