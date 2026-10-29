import { AboutEditor } from '@/components/AboutEditor';
import { CleanerCard } from '@/components/CleanerCard';
import { api } from '@/lib/api';
import { render } from '@/test/render';

// Keys stand in for texts; counts and months are appended so the numbers can be checked.
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${Object.values(o).join(' ')}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));
jest.mock('@/lib/haptics', () => ({ successFeedback: jest.fn() }));
jest.mock('@/lib/api', () => ({ api: { setCleanerAbout: jest.fn() } }));

const anna = {
  id: 1,
  name: 'Anna',
  phone: '+37491000002',
  rating: 4.8,
  verified: true,
  jobsDone: 12,
  since: '2026-03',
  about: 'I love clean floors',
};

describe('CleanerCard', () => {
  it('shows the badge, jobs done, member since and the bio', async () => {
    const screen = await render(<CleanerCard cleaner={anna} canCall />);
    const text = screen.text();
    expect(text).toContain('Anna');
    expect(text).toContain('cleanerCard.verified');
    expect(text).toContain('cleanerCard.jobs 12');
    expect(text).toContain('cleanerCard.since cleanerCard.months.3 2026');
    expect(text).toContain('I love clean floors');
    expect(screen.has('status.call Anna')).toBe(true);
  });

  it('shows no badge, facts or bio for a cleaner without them, and no call button on a finished order', async () => {
    const bare = { ...anna, verified: false, jobsDone: 0, since: null, about: '' };
    const screen = await render(<CleanerCard cleaner={bare} canCall={false} />);
    const text = screen.text();
    expect(text).not.toContain('cleanerCard.verified');
    expect(text).not.toContain('cleanerCard.jobs');
    expect(text).not.toContain('cleanerCard.since');
    expect(screen.has('status.call Anna')).toBe(false);
  });

  it('still renders for an older server that sends only the name, rating and phone', async () => {
    const old = { id: 1, name: 'Anna', phone: '+37491000002', rating: 5 } as typeof anna;
    const screen = await render(<CleanerCard cleaner={old} canCall />);
    expect(screen.text()).toContain('Anna');
    expect(screen.text()).not.toContain('cleanerCard.verified');
  });
});

describe('AboutEditor', () => {
  const self = { about: 'Hello' } as never;

  it('counts the characters and saves the trimmed bio', async () => {
    (api.setCleanerAbout as jest.Mock).mockResolvedValue({ cleaner: { about: 'Hello there' } });
    const onChange = jest.fn();
    const screen = await render(<AboutEditor cleaner={self} onChange={onChange} />);
    expect(screen.text()).toContain('5 / 200');
    await screen.type('cleaner.aboutTitle', '  Hello there ');
    expect(screen.text()).toContain('14 / 200');
    await screen.press('cleaner.aboutSave');
    expect(api.setCleanerAbout).toHaveBeenCalledWith('Hello there');
    expect(onChange).toHaveBeenCalledWith({ about: 'Hello there' });
    expect(screen.text()).toContain('cleaner.aboutSaved');
  });
});
