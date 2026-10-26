// The kit every cleaner brings to each address (same for all, so quality stays the same). Applicants tick what they
// have and photograph it; the dispatcher checks it before approving. Full list: vault note "Cleaning service - cleaner kit".

export const KIT_ITEMS = [
  'caddy',
  'broom',
  'floor_mop',
  'bucket',
  'microfiber',
  'sponges',
  'window_tools',
  'duster',
  'gloves',
  'trash_bags',
  'sprays',
] as const;
export type KitItem = (typeof KIT_ITEMS)[number];

/** For the panel (the app has its own translations). */
export const KIT_NAMES_EN: Record<KitItem, string> = {
  caddy: 'Cleaning caddy and shoulder bag',
  broom: 'Folding broom and dustpan',
  floor_mop: 'Floor stick and 3 floor cloths',
  bucket: 'Folding bucket, ~10 L',
  microfiber: 'Microfiber cloths in 4 colours (12)',
  sponges: 'Sponges, scrub brush, grout brush',
  window_tools: 'Window squeegee and glass scraper',
  duster: 'Extendable duster',
  gloves: '2 pairs of rubber gloves',
  trash_bags: 'Trash bags',
  sprays: 'Spray bottles: all-purpose, bathroom, kitchen, glass, floor, toilet gel, polish',
};

export const isKitItem = (v: unknown): v is KitItem => typeof v === 'string' && (KIT_ITEMS as readonly string[]).includes(v);
