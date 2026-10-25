import { create } from 'zustand';

import type { District, Location } from '@shared/districts';

export type PickedPlace = { location: Location; address: string; district: District | null };

/** Hands the place chosen on the map screen back to the order form. */
export const usePickedPlace = create<{
  place: PickedPlace | null;
  set: (place: PickedPlace | null) => void;
}>()((set) => ({ place: null, set: (place) => set({ place }) }));
