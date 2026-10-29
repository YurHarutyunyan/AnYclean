import { distanceKm, etaMinutes, POSITION_FRESH_MINUTES, ROAD_FACTOR } from '../geo';

const republicSquare = { lat: 40.1776, lng: 44.5126 };
const airport = { lat: 40.1473, lng: 44.3959 }; // Zvartnots

describe('distanceKm', () => {
  it('is zero for the same point and symmetric', () => {
    expect(distanceKm(republicSquare, republicSquare)).toBe(0);
    expect(distanceKm(republicSquare, airport)).toBeCloseTo(distanceKm(airport, republicSquare), 9);
  });

  it('measures Republic Square to Zvartnots at about 10.5 km', () => {
    expect(distanceKm(republicSquare, airport)).toBeGreaterThan(9.5);
    expect(distanceKm(republicSquare, airport)).toBeLessThan(11.5);
  });

  it('a degree of latitude is about 111 km', () => {
    expect(distanceKm({ lat: 40, lng: 44 }, { lat: 41, lng: 44 })).toBeCloseTo(111.19, 1);
  });

  it('a degree of longitude is shorter at Yerevan\'s latitude than at the equator', () => {
    const atYerevan = distanceKm({ lat: 40, lng: 44 }, { lat: 40, lng: 45 });
    const atEquator = distanceKm({ lat: 0, lng: 44 }, { lat: 0, lng: 45 });
    expect(atYerevan).toBeLessThan(atEquator * 0.8);
  });
});

describe('etaMinutes', () => {
  it('is at least one minute, even for the same spot', () => {
    expect(etaMinutes(0)).toBe(1);
    expect(etaMinutes(0.01)).toBe(1);
  });

  it('adds the road factor and rounds up', () => {
    // 5 km straight = 7 km by road = 16.8 min at 25 km/h
    expect(etaMinutes(5)).toBe(17);
    expect(ROAD_FACTOR).toBe(1.4);
    expect(etaMinutes(25 / 1.4)).toBe(60);
  });

  it('grows with the distance', () => {
    expect(etaMinutes(10)).toBeGreaterThan(etaMinutes(5));
  });
});

it('trusts a cleaner position for fifteen minutes', () => {
  expect(POSITION_FRESH_MINUTES).toBe(15);
});
