import { Linking } from 'react-native';

import { OnTheWay } from '@/components/OnTheWay';
import { render } from '@/test/render';
import type { OrderDetail } from '@shared/types';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: { count?: number; ago?: string }) =>
      o?.ago !== undefined ? `${key}[${o.ago}]` : o?.count !== undefined ? `${key}:${o.count}` : key,
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.spyOn(Linking, 'openURL').mockResolvedValue();
const mockTrackMap = jest.fn((_props: unknown) => null);
jest.mock('@/components/TrackMap', () => ({ TrackMap: (props: unknown) => mockTrackMap(props) }));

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

const without = (cleanerEstimate: OrderDetail['cleanerEstimate']) =>
  ({ location: spot, cleanerOnTheWay: null, cleanerEstimate }) as unknown as OrderDetail;

describe('client on-the-way view', () => {
  beforeEach(() => mockTrackMap.mockClear());

  it('shows the estimate while the position is fresh', async () => {
    const screen = await render(<OnTheWay order={order(1)} />);
    expect(screen.text()).toContain('tracking.eta:9');
    expect(screen.text()).toContain('tracking.distance');
    expect(screen.text()).toContain('tracking.estimateNote');
    expect(screen.text()).not.toContain('tracking.stale');
  });

  it('keeps the last position and the old estimate, labelled, once it is 5 minutes old', async () => {
    const screen = await render(<OnTheWay order={order(6)} />);
    expect(screen.text()).toContain('tracking.stale');
    expect(screen.text()).toContain('tracking.lastSeen[tracking.ago.minutes:6]');
    expect(screen.text()).toContain('tracking.lastEta:9');
    expect(screen.text()).not.toContain('tracking.eta:9');
    expect(mockTrackMap).toHaveBeenCalledWith(expect.objectContaining({ cleaner: spot }));
  });

  it('shows the age in hours above 90 minutes and keeps the stale view up to 3 hours', async () => {
    const screen = await render(<OnTheWay order={order(150)} />);
    expect(screen.text()).toContain('tracking.lastSeen[tracking.ago.hours:3]');
    expect(screen.text()).toContain('tracking.lastEta:9');
    expect(mockTrackMap).toHaveBeenCalled();
  });

  it('past 3 hours hides the map and the old estimate and offers a call', async () => {
    const o = order(2 * 24 * 60);
    o.cleaner = { name: 'Ani', phone: '+37499000000' } as OrderDetail['cleaner'];
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.noRecent[tracking.ago.days:2]');
    expect(screen.text()).not.toContain('tracking.lastEta');
    expect(screen.text()).not.toContain('tracking.stale');
    expect(mockTrackMap).not.toHaveBeenCalled();
    await screen.press('status.call');
    expect(Linking.openURL).toHaveBeenCalledWith('tel:+37499000000');
  });

  it('treats the server stale flag as stale even when the clock disagrees', async () => {
    const o = order(1);
    o.cleanerOnTheWay!.stale = true;
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.stale');
  });

  it('is not stale just under 5 minutes', async () => {
    const screen = await render(<OnTheWay order={order(4)} />);
    expect(screen.text()).not.toContain('tracking.stale');
  });

  it('with no position yet, estimates from her usual starting point and marks it on the map', async () => {
    const start = { lat: 40.2, lng: 44.5 };
    const screen = await render(
      <OnTheWay order={without({ basis: 'home', start, distanceKm: 3, etaMinutes: 11, expectedAt: null })} />,
    );
    expect(screen.text()).toContain('tracking.estimatedHome:11');
    expect(screen.text()).toContain('tracking.estimatedHomeNote');
    expect(screen.text()).not.toContain('tracking.stale');
    expect(mockTrackMap).toHaveBeenCalledWith(expect.objectContaining({ home: spot, cleaner: start }));
  });

  it('with no position and no home pin, says when she is expected and shows just the address', async () => {
    const screen = await render(
      <OnTheWay
        order={without({ basis: 'schedule', start: null, distanceKm: null, etaMinutes: null, expectedAt: '2026-11-01T08:00:00.000Z' })}
      />,
    );
    expect(screen.text()).toContain('tracking.expected');
    expect(screen.text()).toContain('tracking.expectedNote');
    expect(mockTrackMap).toHaveBeenCalledWith(expect.objectContaining({ home: spot, cleaner: null }));
  });

  it('shows the Yandex time with its clock time and the by-road note', async () => {
    const o = order(1);
    o.eta = { minutes: 12, distanceM: 6300, source: 'yandex', updatedAt: '2026-11-01T10:05:00.000Z' };
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.eta:12');
    expect(screen.text()).not.toContain('tracking.eta:9');
    expect(screen.text()).toContain('tracking.etaUpdatedAt');
    expect(screen.text()).toContain('tracking.roadNote');
    expect(screen.text()).not.toContain('tracking.estimateNote');
  });

  it('shows the Yandex time from her home pin before her phone reports a position', async () => {
    const o = without({ basis: 'home', start: spot, distanceKm: 3, etaMinutes: 11, expectedAt: null });
    o.eta = { minutes: 14, distanceM: 4100, source: 'yandex', updatedAt: '2026-11-01T10:05:00.000Z' };
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.eta:14');
    expect(screen.text()).toContain('tracking.roadNote');
    expect(screen.text()).not.toContain('tracking.estimatedHome');
  });

  it('keeps the estimate wording when the stored time is only an estimate', async () => {
    const o = order(1);
    o.eta = { minutes: 20, distanceM: 5000, source: 'estimate', updatedAt: '2026-11-01T10:05:00.000Z' };
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.eta:9');
    expect(screen.text()).toContain('tracking.estimateNote');
    expect(screen.text()).not.toContain('tracking.roadNote');
  });

  it('marks a Yandex time as the last one when her phone went quiet', async () => {
    const o = order(6);
    o.eta = { minutes: 12, distanceM: 6300, source: 'yandex', updatedAt: '2026-11-01T10:05:00.000Z' };
    const screen = await render(<OnTheWay order={o} />);
    expect(screen.text()).toContain('tracking.lastEta:12');
    expect(screen.text()).toContain('tracking.stale');
    expect(screen.text()).not.toContain('tracking.roadNote');
  });

  it('still shows a card against an older server that sends no estimate', async () => {
    const screen = await render(<OnTheWay order={without(undefined)} />);
    expect(screen.text()).toContain('tracking.onTheWay');
    expect(screen.text()).toContain('tracking.waitingNote');
  });
});
