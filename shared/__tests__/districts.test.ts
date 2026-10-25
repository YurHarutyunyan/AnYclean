import { districtFromText, isInArmenia } from '../districts';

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

describe('isInArmenia', () => {
  it('accepts Yerevan and rejects Paris', () => {
    expect(isInArmenia(40.18, 44.51)).toBe(true);
    expect(isInArmenia(48.85, 2.35)).toBe(false);
  });
});
