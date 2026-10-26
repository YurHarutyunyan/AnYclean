import { create } from 'zustand';

import type { District, Location } from '@shared/districts';

/** `city`: the town or village the map found under the pin (null if none). */
export type PickedPlace = { location: Location; address: string; district: District | null; city: string | null };

/**
 * Hands the place chosen on the map screen back: `place` to the order form, `home` (map opened with
 * ?target=home) to the Cleaner screen, which saves it as her home pin.
 */
export const usePickedPlace = create<{
  place: PickedPlace | null;
  set: (place: PickedPlace | null) => void;
  home: PickedPlace | null;
  setHome: (home: PickedPlace | null) => void;
}>()((set) => ({
  place: null,
  set: (place) => set({ place }),
  home: null,
  setHome: (home) => set({ home }),
}));
