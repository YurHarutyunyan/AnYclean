import { act } from 'react';
import { router } from 'expo-router';

import MapScreen from '@/app/order/map';
import { YEREVAN_CENTER } from '@/lib/mapHtml';
import { usePickedPlace } from '@/store/pickedPlace';
import { render } from '@/test/render';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  Stack: { Screen: () => null },
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
}));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/components/Icon', () => ({ Icon: () => null }));

// The real map is a WebView; the test plays its messages.
let send: (m: object) => void;
jest.mock('@/components/MapPicker', () => ({
  MapPicker: ({ onMessage }: { onMessage: (m: object) => void }) => {
    send = onMessage;
    return null;
  },
}));

const spot = YEREVAN_CENTER;
const found = (over: object = {}) =>
  act(async () => {
    send({ type: 'address', ...spot, address: '', area: '', province: '', city: '', ...over });
  });

beforeEach(() => {
  jest.clearAllMocks();
  usePickedPlace.setState({ place: null });
});

describe('map screen: address lookup', () => {
  it('saves the found address', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Abovyan 1', city: 'Yerevan' });
    expect(screen.has('map.street')).toBe(false);
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place?.address).toBe('Abovyan 1');
    expect(router.back).toHaveBeenCalled();
  });

  it('does not save an empty address when the lookup failed: the pin stays, the address is typed', async () => {
    const screen = await render(<MapScreen />);
    await found({ failed: true });
    expect(screen.text()).toContain('map.lookupFailed');
    expect(screen.isDisabled('map.confirm')).toBe(true);

    await screen.type('map.street', 'Ab');
    expect(screen.isDisabled('map.confirm')).toBe(true);

    await screen.type('map.street', '  Abovyan 1  ');
    expect(screen.isDisabled('map.confirm')).toBe(false);
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place).toMatchObject({ location: spot, address: 'Abovyan 1' });
  });
});
