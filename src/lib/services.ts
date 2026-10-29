// The services we offer, as a list: the Home and Services tabs draw one card per entry, so a new service is a new row
// here (plus its `services.<id>` texts) rather than new screens.
import type { Href } from 'expo-router';

import type { IconName } from '@/components/Icon';
import { ADDON_IDS, type AddonId, BASE_PRICES } from '@shared/pricing';

/** Numbered lines under `order.addonInfo.<add-on>` that say what the add-on includes. */
export const ADDON_INFO: Record<AddonId, number[]> = { deep: [1, 2, 3, 4, 5, 6], windows: [1, 2, 3, 4] };

export type Service = {
  id: string;
  icon: IconName;
  /** Short lines under `services.<id>.offer<n>`. */
  offers: number[];
  /** What a booking includes: `included.<key>`, with the icon of the same name. */
  included: (IconName & string)[];
  addons: readonly AddonId[];
  /** The lowest price, in AMD. */
  fromPrice: number;
  href: Href;
};

export const SERVICES: Service[] = [
  {
    id: 'cleaning',
    icon: 'sparkles',
    offers: [1, 2, 3, 4],
    included: ['dust', 'floors', 'kitchen', 'bathroom', 'glass', 'mirrors', 'beds', 'trash'],
    addons: ADDON_IDS,
    fromPrice: Math.min(...Object.values(BASE_PRICES)),
    href: '/order/new',
  },
];
