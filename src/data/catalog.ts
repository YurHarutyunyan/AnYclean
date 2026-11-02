// App-only constants. Prices and hours live in shared/pricing.ts, time slots in shared/booking.ts (used by the server too).

// What every cleaning includes. Window washing is an add-on (+1 h), so only glass surfaces are here.
export const INCLUDED_SERVICES = [
  'dust',
  'floors',
  'kitchen',
  'fridge',
  'bathroom',
  'glass',
  'mirrors',
  'beds',
  'trash',
] as const;
export type IncludedService = (typeof INCLUDED_SERVICES)[number];
