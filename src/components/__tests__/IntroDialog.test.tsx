import { router } from 'expo-router';

import { IntroDialog } from '@/components/IntroDialog';
import { loadIntroSeen, saveIntroSeen } from '@/lib/introStorage';
import { flush, render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@/lib/introStorage', () => ({ loadIntroSeen: jest.fn(), saveIntroSeen: jest.fn() }));

const seen = loadIntroSeen as jest.Mock;
const save = saveIntroSeen as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  save.mockResolvedValue(undefined);
});

describe('IntroDialog', () => {
  it('shows the welcome page and a page for each order step the first time', async () => {
    seen.mockResolvedValue(false);
    const screen = await render(<IntroDialog />);
    await flush();
    const text = screen.text();
    for (const key of ['intro.title', 'intro.lead', 'intro.verified']) expect(text).toContain(key);
    for (const step of ['size', 'when', 'cleaner', 'pay']) {
      expect(text).toContain(`intro.steps.${step}.title`);
      expect(text).toContain(`intro.steps.${step}.body`);
    }
  });

  it('closes on "Skip" from the first page and remembers it', async () => {
    seen.mockResolvedValue(false);
    const screen = await render(<IntroDialog />);
    await flush();
    await screen.press('intro.skip');
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.text()).not.toContain('intro.title');
  });

  it('stays closed once it was seen', async () => {
    seen.mockResolvedValue(true);
    const screen = await render(<IntroDialog />);
    await flush();
    expect(screen.text()).not.toContain('intro.title');
  });

  it('closes on "Got it" and remembers it', async () => {
    seen.mockResolvedValue(false);
    const screen = await render(<IntroDialog />);
    await flush();
    for (let i = 0; i < 4; i++) await screen.press('intro.next');
    await screen.press('intro.close');
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.text()).not.toContain('intro.title');
  });

  it('opens the order form from the order button and remembers it', async () => {
    seen.mockResolvedValue(false);
    const screen = await render(<IntroDialog />);
    await flush();
    for (let i = 0; i < 4; i++) await screen.press('intro.next');
    expect(screen.text()).not.toContain('intro.next');
    await screen.press('home.cta');
    expect(save).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith('/order/new');
  });
});
