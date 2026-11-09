import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { SymbolView, SFSymbol } from 'expo-symbols';
import { ComponentProps } from 'react';

type MaterialName = ComponentProps<typeof MaterialIcons>['name'];

// One icon family per platform: SF Symbols on iOS, Material Icons on Android and web.
const ICONS = {
  clean: { sf: 'bubbles.and.sparkles.fill', md: 'cleaning-services' },
  camera: { sf: 'camera.fill', md: 'photo-camera' },
  gallery: { sf: 'photo.on.rectangle', md: 'photo-library' },
  check: { sf: 'checkmark', md: 'check' },
  checkCircle: { sf: 'checkmark.circle.fill', md: 'check-circle' },
  eye: { sf: 'eye', md: 'visibility' },
  eyeOff: { sf: 'eye.slash', md: 'visibility-off' },
  plus: { sf: 'plus', md: 'add' },
  minus: { sf: 'minus', md: 'remove' },
  close: { sf: 'xmark', md: 'close' },
  edit: { sf: 'pencil', md: 'edit' },
  logout: { sf: 'rectangle.portrait.and.arrow.right', md: 'logout' },
  calendar: { sf: 'calendar', md: 'event' },
  clock: { sf: 'clock', md: 'schedule' },
  location: { sf: 'mappin.and.ellipse', md: 'location-on' },
  receipt: { sf: 'list.bullet.rectangle', md: 'receipt-long' },
  info: { sf: 'info.circle', md: 'info-outline' },
  repeat: { sf: 'arrow.triangle.2.circlepath', md: 'autorenew' },
  refresh: { sf: 'arrow.clockwise', md: 'refresh' },
  offline: { sf: 'wifi.slash', md: 'wifi-off' },
  warning: { sf: 'exclamationmark.circle', md: 'error-outline' },
  cash: { sf: 'banknote', md: 'payments' },
  card: { sf: 'creditcard', md: 'credit-card' },
  home: { sf: 'house.fill', md: 'home' },
  grid: { sf: 'square.grid.2x2.fill', md: 'grid-view' },
  phone: { sf: 'phone.fill', md: 'phone' },
  lock: { sf: 'lock.fill', md: 'lock' },
  star: { sf: 'star.fill', md: 'star' },
  heart: { sf: 'heart.fill', md: 'favorite' },
  heartEmpty: { sf: 'heart', md: 'favorite-border' },
  starEmpty: { sf: 'star', md: 'star-border' },
  search: { sf: 'magnifyingglass', md: 'search' },
  car: { sf: 'car.fill', md: 'directions-car' },
  person: { sf: 'person.fill', md: 'person' },
  timer: { sf: 'timer', md: 'timer' },
  cancel: { sf: 'xmark.circle', md: 'cancel' },
  chevronDown: { sf: 'chevron.down', md: 'expand-more' },
  chevronUp: { sf: 'chevron.up', md: 'expand-less' },
  chevronRight: { sf: 'chevron.right', md: 'chevron-right' },
  bolt: { sf: 'bolt.fill', md: 'bolt' },
  ruler: { sf: 'ruler', md: 'straighten' },
  // Add-ons
  deep: { sf: 'bubbles.and.sparkles.fill', md: 'cleaning-services' },
  windows: { sf: 'window.casement', md: 'window' },
  // Included services
  dust: { sf: 'wind', md: 'air' },
  floors: { sf: 'square.grid.3x3.fill', md: 'grid-view' },
  kitchen: { sf: 'fork.knife', md: 'countertops' },
  fridge: { sf: 'refrigerator', md: 'kitchen' },
  bathroom: { sf: 'shower.fill', md: 'bathtub' },
  glass: { sf: 'square.on.square', md: 'filter-none' },
  mirrors: { sf: 'sparkle', md: 'auto-awesome' },
  beds: { sf: 'bed.double', md: 'bed' },
  trash: { sf: 'trash.fill', md: 'delete-outline' },
} satisfies Record<string, { sf: SFSymbol; md: MaterialName }>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20, color }: { name: IconName; size?: number; color: string }) {
  const icon = ICONS[name];
  if (process.env.EXPO_OS === 'ios') {
    return <SymbolView name={icon.sf} tintColor={color} size={size} resizeMode="scaleAspectFit" />;
  }
  return <MaterialIcons name={icon.md} size={size} color={color} />;
}
