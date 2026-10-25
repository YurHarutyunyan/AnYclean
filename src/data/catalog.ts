// App-only constants. Prices and hours live in shared/pricing.ts (used by the server too).

// What every cleaning includes. Window washing is an add-on (+1 h), so only glass surfaces are here.
export const INCLUDED_SERVICES = [
  'dust',
  'floors',
  'kitchen',
  'bathroom',
  'glass',
  'mirrors',
  'beds',
  'trash',
] as const;
export type IncludedService = (typeof INCLUDED_SERVICES)[number];

export const TIME_SLOTS = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00'];

// Earliest bookable slot today is this many hours from now.
export const MIN_LEAD_HOURS = 2;

export const BOOKING_DAYS_AHEAD = 14;
