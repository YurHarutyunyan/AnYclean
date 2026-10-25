// Yerevan's 12 administrative districts. Used to match orders with the cleaners who work there.

export const DISTRICTS = [
  'ajapnyak',
  'arabkir',
  'avan',
  'davtashen',
  'erebuni',
  'kanaker_zeytun',
  'kentron',
  'malatia_sebastia',
  'nor_nork',
  'nork_marash',
  'nubarashen',
  'shengavit',
] as const;
export type District = (typeof DISTRICTS)[number];

export const DISTRICT_NAMES: Record<District, { en: string; hy: string; ru: string }> = {
  ajapnyak: { en: 'Ajapnyak', hy: 'Աջափնյակ', ru: 'Аджапняк' },
  arabkir: { en: 'Arabkir', hy: 'Արաբկիր', ru: 'Арабкир' },
  avan: { en: 'Avan', hy: 'Ավան', ru: 'Аван' },
  davtashen: { en: 'Davtashen', hy: 'Դավթաշեն', ru: 'Давташен' },
  erebuni: { en: 'Erebuni', hy: 'Էրեբունի', ru: 'Эребуни' },
  kanaker_zeytun: { en: 'Kanaker-Zeytun', hy: 'Քանաքեռ-Զեյթուն', ru: 'Канакер-Зейтун' },
  kentron: { en: 'Kentron', hy: 'Կենտրոն', ru: 'Кентрон' },
  malatia_sebastia: { en: 'Malatia-Sebastia', hy: 'Մալաթիա-Սեբաստիա', ru: 'Малатия-Себастия' },
  nor_nork: { en: 'Nor Nork', hy: 'Նոր Նորք', ru: 'Нор-Норк' },
  nork_marash: { en: 'Nork-Marash', hy: 'Նորք-Մարաշ', ru: 'Норк-Мараш' },
  nubarashen: { en: 'Nubarashen', hy: 'Նուբարաշեն', ru: 'Нубарашен' },
  shengavit: { en: 'Shengavit', hy: 'Շենգավիթ', ru: 'Шенгавит' },
};

const normalize = (s: string) => s.toLowerCase().replace(/[-‐–—]/g, ' ').replace(/\s+/g, ' ');

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Longest names first, so "Nor Nork" is not mistaken for "Nork-Marash" and vice versa.
// Whole words only ("Avan" is not "Avanesov"). JS \b only knows ASCII letters, so the word edges are
// lookarounds on any letter or digit, which also works for Armenian and Cyrillic.
const MATCHERS = DISTRICTS.flatMap((d) =>
  [...Object.values(DISTRICT_NAMES[d]), d.replace('_', ' ')].map((name) => ({
    district: d,
    name: normalize(name),
    pattern: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(normalize(name))}(?![\\p{L}\\p{M}\\p{N}])`, 'u'),
  })),
).sort((a, b) => b.name.length - a.name.length);

/** Finds the district named in a geocoder's address text (any of the three languages), if any. */
export function districtFromText(text: string): District | null {
  const haystack = normalize(text);
  return MATCHERS.find((m) => m.pattern.test(haystack))?.district ?? null;
}

export function isDistrict(value: unknown): value is District {
  return typeof value === 'string' && (DISTRICTS as readonly string[]).includes(value);
}

/** Rough box around Armenia: a pin outside it is certainly a mistake. */
export function isInArmenia(lat: number, lng: number): boolean {
  return lat >= 38.8 && lat <= 41.35 && lng >= 43.4 && lng <= 46.7;
}

export type Location = { lat: number; lng: number };
