// The services we offer, as a list: the Home and Services tabs draw one card per entry, so a new service is a new row
// here (plus its `services.<id>` texts) rather than new screens.
import type { Href } from 'expo-router';

import type { IconName } from '@/components/Icon';
import { type AddonId, addonPrice, APARTMENT_SIZES, BASE_PRICES, snapPrice } from '@shared/pricing';

/** Numbered lines under `order.addonInfo.<add-on>` that say what the add-on includes (for `deep`: what a general
 * cleaning adds to a regular one). */
export const ADDON_INFO: Record<AddonId, number[]> = { deep: [1, 2, 3, 4, 5, 6, 7, 8], windows: [1, 2, 3, 4, 5] };

/** Numbered lines under `notIncluded.<service>`: what the booking does not cover. */
export const NOT_INCLUDED: Record<'cleaning' | 'general', number[]> = {
  cleaning: [1, 2, 3, 4, 5, 6],
  general: [1, 2, 3, 4, 5],
};

export type Service = {
  id: string;
  icon: IconName;
  /** Short lines under `services.<id>.offer<n>`. */
  offers: number[];
  /** What a booking includes: `included.<key>`, with the icon of the same name. */
  included: (IconName & string)[];
  /** A general cleaning: the order has `deep` set and the card lists what it adds. */
  deep: boolean;
  /** Optional extras the client can add to the booking. */
  addons: readonly AddonId[];
  /** The lowest price, in AMD. */
  fromPrice: number;
  href: Href;
};

export const SERVICES: Service[] = [
  {
    id: 'cleaning',
    icon: 'clean',
    offers: [1, 2, 3, 4],
    included: ['dust', 'floors', 'kitchen', 'fridge', 'bathroom', 'glass', 'mirrors', 'beds', 'trash'],
    deep: false,
    addons: ['windows'],
    fromPrice: Math.min(...Object.values(BASE_PRICES)),
    href: '/order/new',
  },
  {
    id: 'general',
    icon: 'deep',
    offers: [1, 2, 3],
    included: ['dust', 'floors', 'kitchen', 'fridge', 'bathroom', 'glass', 'mirrors', 'beds', 'trash'],
    deep: true,
    addons: ['windows'],
    fromPrice: Math.min(...APARTMENT_SIZES.map((size) => snapPrice(BASE_PRICES[size] + addonPrice('deep', size)))),
    href: '/order/new?service=general',
  },
];
