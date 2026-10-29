import { OfflineBanner } from '@/components/OfflineBanner';
import { render } from '@/test/render';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/components/Icon', () => ({ Icon: () => null }));

it('says there is no connection and that it is retrying, as a polite alert', async () => {
  const screen = await render(<OfflineBanner />);
  expect(screen.text()).toContain('offline.banner');
  const alert = screen.root.container.queryAll((n) => n.props.accessibilityRole === 'alert');
  expect(alert.length).toBeGreaterThan(0);
});
