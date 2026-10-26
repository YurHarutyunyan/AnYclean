// Where an order is and where cleaners work: one of Yerevan's 12 administrative districts, or one of the 10
// provinces (marzes) outside Yerevan. Both are called "district" in the code (orders.district, cleaners.districts).

export const YEREVAN_DISTRICTS = [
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

export const PROVINCES = [
  'aragatsotn',
  'ararat',
  'armavir',
  'gegharkunik',
  'kotayk',
  'lori',
  'shirak',
  'syunik',
  'tavush',
  'vayots_dzor',
] as const;

export const DISTRICTS = [...YEREVAN_DISTRICTS, ...PROVINCES] as const;
export type District = (typeof DISTRICTS)[number];
export type Province = (typeof PROVINCES)[number];

export const isProvince = (d: District): d is Province => (PROVINCES as readonly string[]).includes(d);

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
  aragatsotn: { en: 'Aragatsotn', hy: 'Արագածոտն', ru: 'Арагацотн' },
  ararat: { en: 'Ararat', hy: 'Արարատ', ru: 'Арарат' },
  armavir: { en: 'Armavir', hy: 'Արմավիր', ru: 'Армавир' },
  gegharkunik: { en: 'Gegharkunik', hy: 'Գեղարքունիք', ru: 'Гегаркуник' },
  kotayk: { en: 'Kotayk', hy: 'Կոտայք', ru: 'Котайк' },
  lori: { en: 'Lori', hy: 'Լոռի', ru: 'Лори' },
  shirak: { en: 'Shirak', hy: 'Շիրակ', ru: 'Ширак' },
  syunik: { en: 'Syunik', hy: 'Սյունիք', ru: 'Сюник' },
  tavush: { en: 'Tavush', hy: 'Տավուշ', ru: 'Тавуш' },
  vayots_dzor: { en: 'Vayots Dzor', hy: 'Վայոց ձոր', ru: 'Вайоц Дзор' },
};

const normalize = (s: string) => s.toLowerCase().replace(/[-‐–—]/g, ' ').replace(/\s+/g, ' ');

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Longest names first, so "Nor Nork" is not mistaken for "Nork-Marash" and vice versa.
// Whole words only ("Avan" is not "Avanesov"). JS \b only knows ASCII letters, so the word edges are
// lookarounds on any letter or digit, which also works for Armenian and Cyrillic.
const MATCHERS = YEREVAN_DISTRICTS.flatMap((d) =>
  [...Object.values(DISTRICT_NAMES[d]), d.replace('_', ' ')].map((name) => ({
    district: d,
    name: normalize(name),
    pattern: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escapeRegExp(normalize(name))}(?![\\p{L}\\p{M}\\p{N}])`, 'u'),
  })),
).sort((a, b) => b.name.length - a.name.length);

/** Finds the Yerevan district named in a geocoder's address text (any of the three languages), if any. */
export function districtFromText(text: string): District | null {
  const haystack = normalize(text);
  return MATCHERS.find((m) => m.pattern.test(haystack))?.district ?? null;
}

// Province names change their ending in a sentence ("Կոտայքի մարզ", "Котайкская область", "Lori Province", "Լոռու"),
// so these are word starts. Only the geocoder's province field is searched, never the street address.
const PROVINCE_STEMS: Record<Province, string[]> = {
  aragatsotn: ['aragatsotn', 'արագածոտն', 'арагацотн'],
  ararat: ['ararat', 'արարատ', 'арарат'],
  armavir: ['armavir', 'արմավիր', 'армавир'],
  gegharkunik: ['gegharkunik', 'գեղարքունիք', 'гегаркуник'],
  kotayk: ['kotayk', 'կոտայք', 'котайк'],
  lori: ['lori', 'լոռ', 'лори'],
  shirak: ['shirak', 'շիրակ', 'ширак'],
  syunik: ['syunik', 'սյունիք', 'сюник'],
  tavush: ['tavush', 'տավուշ', 'тавуш'],
  vayots_dzor: ['vayots', 'վայոց', 'вайоц'],
};
const PROVINCE_MATCHERS = PROVINCES.flatMap((p) =>
  PROVINCE_STEMS[p].map((stem) => ({ province: p, pattern: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${stem}`, 'u') })),
);

/** Finds the province (outside Yerevan) in a geocoder's province or region field, if any. */
export function provinceFromText(text: string): Province | null {
  const haystack = normalize(text);
  return PROVINCE_MATCHERS.find((m) => m.pattern.test(haystack))?.province ?? null;
}

export function isDistrict(value: unknown): value is District {
  return typeof value === 'string' && (DISTRICTS as readonly string[]).includes(value);
}

/** Rough box around Armenia: a pin outside it is certainly a mistake. */
export function isInArmenia(lat: number, lng: number): boolean {
  return lat >= 38.8 && lat <= 41.35 && lng >= 43.4 && lng <= 46.7;
}

export type Location = { lat: number; lng: number };
