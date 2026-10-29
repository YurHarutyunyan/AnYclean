// Distances and a rough arrival time, used by dispatch (nearest cleaner) and by the client's "on the way" card.
import type { Location } from './districts';

/** Roads in Yerevan are about this much longer than the straight line. */
export const ROAD_FACTOR = 1.4;
/** Average speed across town, km/h, traffic included. */
export const CITY_SPEED_KMH = 25;

/** Straight-line distance in km. */
export function distanceKm(a: Location, b: Location): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Minutes to drive `km` of straight line, unrounded: an estimate, not a route. */
export function travelMinutes(km: number): number {
  return ((km * ROAD_FACTOR) / CITY_SPEED_KMH) * 60;
}

/** Minutes to drive `km` of straight line, rounded up, at least 1: an estimate, not a route. */
export function etaMinutes(km: number): number {
  return Math.max(1, Math.ceil(travelMinutes(km)));
}

/** The client sees the cleaner's position only while it is at most this old (her phone may have lost signal). */
export const POSITION_FRESH_MINUTES = 15;
