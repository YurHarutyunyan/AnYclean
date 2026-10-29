import {
  DISTRICT_NAMES,
  DISTRICTS,
  districtFromText,
  isDistrict,
  isInArmenia,
  isProvince,
  PROVINCES,
  provinceFromText,
  YEREVAN_DISTRICTS,
} from '../districts';

describe('districtFromText', () => {
  it('finds the district in geocoder text in any language', () => {
    expect(districtFromText('Armenia, Yerevan, Kentron district')).toBe('kentron');
    expect(districtFromText('Армения, Ереван, административный район Арабкир')).toBe('arabkir');
    expect(districtFromText('Երևան, Շենգավիթ վարչական շրջան')).toBe('shengavit');
  });

  it('tells Nor Nork and Nork-Marash apart', () => {
    expect(districtFromText('Yerevan, Nor Nork district')).toBe('nor_nork');
    expect(districtFromText('Ереван, Норк-Мараш')).toBe('nork_marash');
    expect(districtFromText('Yerevan, Nork Marash')).toBe('nork_marash');
  });

  it('matches whole words only', () => {
    expect(districtFromText('Yerevan, Avanesov street 5')).toBeNull();
    expect(districtFromText('Ереван, улица Аванесова 5')).toBeNull();
    expect(districtFromText('Yerevan, Avanesov street, Arabkir')).toBe('arabkir');
    expect(districtFromText('Yerevan, Avan district')).toBe('avan');
    expect(districtFromText('Երևան, Ավան')).toBe('avan');
  });

  it('returns null when no district is named', () => {
    expect(districtFromText('Republic Square')).toBeNull();
  });
});

describe('provinceFromText', () => {
  it('finds the province in any language and grammatical form', () => {
    expect(provinceFromText('Kotayk Province')).toBe('kotayk');
    expect(provinceFromText('Армения, Котайкская область')).toBe('kotayk');
    expect(provinceFromText('Կոտայքի մարզ')).toBe('kotayk');
    expect(provinceFromText('Լոռու մարզ')).toBe('lori');
    expect(provinceFromText('Вайоцдзорская область')).toBe('vayots_dzor');
    expect(provinceFromText('Shirak')).toBe('shirak');
  });

  it('finds nothing for Yerevan', () => {
    expect(provinceFromText('Yerevan')).toBeNull();
    expect(provinceFromText('Армения, Ереван')).toBeNull();
    expect(provinceFromText('')).toBeNull();
  });
});

describe('isInArmenia', () => {
  it('accepts Yerevan and rejects Paris', () => {
    expect(isInArmenia(40.18, 44.51)).toBe(true);
    expect(isInArmenia(48.85, 2.35)).toBe(false);
  });
});

describe('district tables', () => {
  it('names every district in all three languages', () => {
    for (const d of DISTRICTS) {
      for (const lang of ['en', 'hy', 'ru'] as const) expect(DISTRICT_NAMES[d][lang].length).toBeGreaterThan(1);
    }
    expect(YEREVAN_DISTRICTS).toHaveLength(12);
    expect(PROVINCES).toHaveLength(10);
  });

  it('tells provinces from Yerevan districts and rejects unknown values', () => {
    expect(isProvince('kotayk')).toBe(true);
    expect(isProvince('kentron')).toBe(false);
    expect(isDistrict('kentron')).toBe(true);
    expect(isDistrict('kotayk')).toBe(true);
    expect(isDistrict('atlantis')).toBe(false);
    expect(isDistrict(5)).toBe(false);
    expect(isDistrict(null)).toBe(false);
  });

  it('finds every Yerevan district by each of its own names', () => {
    for (const d of YEREVAN_DISTRICTS) {
      for (const lang of ['en', 'hy', 'ru'] as const) expect(districtFromText(DISTRICT_NAMES[d][lang])).toBe(d);
    }
  });

  it('finds every province by its names in the three languages', () => {
    for (const p of PROVINCES) {
      for (const lang of ['en', 'hy', 'ru'] as const) expect(provinceFromText(DISTRICT_NAMES[p][lang])).toBe(p);
    }
  });

  it('does not take a province name for a street or the other way round', () => {
    expect(provinceFromText('Kotayk Province')).toBe('kotayk');
    expect(districtFromText('Kotayk Province')).toBeNull();
    expect(provinceFromText('Lorem ipsum')).toBeNull(); // not "Lori"
  });

  it('keeps the Armenia box inclusive at its edges', () => {
    expect(isInArmenia(38.8, 43.4)).toBe(true);
    expect(isInArmenia(41.35, 46.7)).toBe(true);
    expect(isInArmenia(41.36, 44.5)).toBe(false);
    expect(isInArmenia(40.18, 47)).toBe(false);
  });
});
