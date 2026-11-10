import { create } from 'zustand';

import type { RepeatEvery } from '@shared/policy';
import type { AreaRange } from '@/components/FlatAreaPicker';
import type { ApartmentSize } from '@shared/pricing';
import type { PaymentMethod } from '@shared/types';
import type { PickedPlace } from '@/store/pickedPlace';

/** What a guest had filled in on the order form when they pressed Book and were sent to sign in. */
export type OrderDraft = {
  address: string;
  details: string;
  payment: PaymentMethod;
  asap: boolean;
  date: string;
  time: string | null;
  repeat: RepeatEvery | null;
  size: ApartmentSize | null;
  /** The area as typed (m²); older drafts have none. */
  area?: string;
  /** The picked area range (older drafts have none). */
  areaRange?: AreaRange | null;
  general: boolean;
  windows: boolean;
  notes: string;
  phone: string;
  preferred: number | null;
  place: PickedPlace | null;
};

/** A draft older than this is forgotten (the guest wandered off). */
const DRAFT_MAX_AGE_MS = 30 * 60_000;

export const useOrderDraft = create<{
  draft: (OrderDraft & { savedAt: number }) | null;
  save: (draft: OrderDraft) => void;
  clear: () => void;
  /** The saved draft, if it is still recent. */
  fresh: () => OrderDraft | null;
}>()((set, get) => ({
  draft: null,
  save: (draft) => set({ draft: { ...draft, savedAt: Date.now() } }),
  clear: () => set({ draft: null }),
  fresh: () => {
    const draft = get().draft;
    return draft && Date.now() - draft.savedAt < DRAFT_MAX_AGE_MS ? draft : null;
  },
}));
