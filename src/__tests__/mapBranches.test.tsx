// The map screen's other branches: outside Armenia, the district found for a pin, "use my location", the cleaner's
// home pin and a slow lookup for an earlier spot.
import { act } from 'react';
import * as ExpoLocation from 'expo-location';
import { router } from 'expo-router';

import MapScreen from '@/app/order/map';
import { YEREVAN_CENTER } from '@/lib/mapHtml';
import { usePickedPlace } from '@/store/pickedPlace';
import { render } from '@/test/render';

let mockParams: Record<string, string> = {};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('expo-router', () => ({
  router: { back: jest.fn() },
  Stack: { Screen: () => null },
  useFocusEffect: (cb: () => void) => {
    jest.requireActual('react').useEffect(cb, []);
  },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  Accuracy: { High: 4 },
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual('react-native');
  return { SafeAreaView: View };
});
jest.mock('@/components/Icon', () => ({ Icon: () => null }));

let send: (m: object) => void;
let recenter: unknown;
jest.mock('@/components/MapPicker', () => ({
  MapPicker: ({ onMessage, recenter: r }: { onMessage: (m: object) => void; recenter: unknown }) => {
    send = onMessage;
    recenter = r;
    return null;
  },
}));

const location = ExpoLocation as unknown as {
  requestForegroundPermissionsAsync: jest.Mock;
  getCurrentPositionAsync: jest.Mock;
};
const spot = YEREVAN_CENTER;
const found = (over: object = {}, at: object = spot) =>
  act(async () => {
    send({ type: 'address', ...at, address: '', area: '', province: '', city: '', ...over });
  });
const moveTo = (lat: number, lng: number) =>
  act(async () => {
    send({ type: 'move', lat, lng });
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  recenter = null;
  usePickedPlace.setState({ place: null, home: null });
});

describe('map screen: where the pin is', () => {
  it('refuses a pin outside Armenia and says so', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Abovyan 1' });
    expect(screen.isDisabled('map.confirm')).toBe(false);

    await moveTo(51.5, -0.12); // London
    await found({ address: '10 Downing Street' }, { lat: 51.5, lng: -0.12 });
    expect(screen.text()).toContain('map.outside');
    expect(screen.isDisabled('map.confirm')).toBe(true);
    expect(usePickedPlace.getState().place).toBeNull();

    await moveTo(spot.lat, spot.lng);
    await found({ address: 'Abovyan 1' });
    expect(screen.text()).not.toContain('map.outside');
    expect(screen.isDisabled('map.confirm')).toBe(false);
  });

  it('cannot confirm while the address is still being looked up', async () => {
    const screen = await render(<MapScreen />);
    expect(screen.text()).toContain('map.finding');
    expect(screen.isDisabled('map.confirm')).toBe(true);
    await found({ address: 'Abovyan 1' });
    await moveTo(spot.lat + 0.001, spot.lng);
    expect(screen.isDisabled('map.confirm')).toBe(true);
  });

  it('ignores a slow answer for a spot the pin has already left', async () => {
    const screen = await render(<MapScreen />);
    await moveTo(40.2, 44.5);
    await found({ address: 'Old spot street' }, spot); // answer for the earlier position
    expect(screen.text()).not.toContain('Old spot street');
    expect(screen.isDisabled('map.confirm')).toBe(true);

    await found({ address: 'New spot street' }, { lat: 40.2, lng: 44.5 });
    expect(screen.text()).toContain('New spot street');
  });

  it('says nothing was found under the pin and asks for a typed address', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: '' });
    expect(screen.text()).toContain('map.noAddress');
    expect(screen.has('map.street')).toBe(true);
    expect(screen.isDisabled('map.confirm')).toBe(true);
  });
});

describe('map screen: district and town', () => {
  it('saves the Yerevan district found in the area text, with the town', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Tumanyan 5', area: 'Kentron District', city: 'Yerevan' });
    expect(screen.text()).toContain('Kentron');
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place).toMatchObject({
      address: 'Tumanyan 5',
      district: 'kentron',
      city: 'Yerevan',
      location: spot,
    });
  });

  it('falls back to a district named in the address itself', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Arabkir, Komitas 10' });
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place?.district).toBe('arabkir');
  });

  it('uses the province as the area outside Yerevan, ahead of any district words', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Main street 2', province: 'Kotayk Province', area: 'Kentron', city: 'Abovyan' });
    expect(screen.text()).toContain('Kotayk · Abovyan');
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place).toMatchObject({ district: 'kotayk', city: 'Abovyan' });
  });

  it('keeps no district when none is recognised', async () => {
    const screen = await render(<MapScreen />);
    await found({ address: 'Somewhere 3' });
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().place).toMatchObject({ district: null, city: null });
  });
});

describe('map screen: use my location', () => {
  it('moves the map to the phone when permission is given', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true });
    location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: 40.15, longitude: 44.45 } });
    const screen = await render(<MapScreen />);
    await screen.press('map.myLocation');
    expect(recenter).toEqual({ lat: 40.15, lng: 44.45 });
    expect(screen.text()).not.toContain('map.locationDenied');
  });

  it('says so when permission is denied, and does not ask for a position', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValue({ granted: false });
    const screen = await render(<MapScreen />);
    await screen.press('map.myLocation');
    expect(screen.text()).toContain('map.locationDenied');
    expect(location.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(recenter).toBeNull();
  });

  it('says so when the position cannot be read', async () => {
    location.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true });
    location.getCurrentPositionAsync.mockRejectedValue(new Error('no gps'));
    const screen = await render(<MapScreen />);
    await screen.press('map.myLocation');
    expect(screen.text()).toContain('map.locationFailed');
  });

  it('looks for the phone by itself, once, when opened with ?locate=1', async () => {
    mockParams = { locate: '1' };
    location.requestForegroundPermissionsAsync.mockResolvedValue({ granted: true });
    location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: 40.1, longitude: 44.4 } });
    await render(<MapScreen />);
    expect(location.getCurrentPositionAsync).toHaveBeenCalledTimes(1);
    expect(recenter).toEqual({ lat: 40.1, lng: 44.4 });
  });

  it('does not look for the phone unasked', async () => {
    await render(<MapScreen />);
    expect(location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('map screen: home pin for a cleaner (?target=home)', () => {
  it('saves to the home pin and leaves the order form place alone', async () => {
    mockParams = { target: 'home' };
    const screen = await render(<MapScreen />);
    await found({ address: 'Komitas 10', area: 'Arabkir', city: 'Yerevan' });
    await screen.press('map.confirm');
    expect(usePickedPlace.getState().home).toMatchObject({ address: 'Komitas 10', district: 'arabkir' });
    expect(usePickedPlace.getState().place).toBeNull();
    expect(router.back).toHaveBeenCalled();
  });

  it('starts from the earlier pin: its address and district show before any lookup', async () => {
    mockParams = { target: 'home' };
    usePickedPlace.setState({
      home: { location: { lat: 40.2, lng: 44.5 }, address: 'Saved street 9', district: 'shengavit', city: 'Yerevan' },
    });
    const screen = await render(<MapScreen />);
    expect(screen.text()).toContain('Saved street 9');
    expect(screen.text()).toContain('Shengavit');
  });

  it('the order form pin does not start from the home pin', async () => {
    usePickedPlace.setState({
      home: { location: { lat: 40.2, lng: 44.5 }, address: 'Saved street 9', district: 'shengavit', city: null },
    });
    const screen = await render(<MapScreen />);
    expect(screen.text()).not.toContain('Saved street 9');
  });
});
