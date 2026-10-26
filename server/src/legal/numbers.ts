// Numbers from shared/policy.ts written into the legal texts, so the pages follow the rules the server applies.
export { FREE_CANCEL_HOURS, REPEAT_CREATE_DAYS_AHEAD } from '../../../shared/policy';

const ruRules = new Intl.PluralRules('ru');

/** "24 часа", "48 часов", "1 час": the Russian form that goes with `n`. */
export function ru(n: number, one: string, few: string, many: string): string {
  const form = ruRules.select(n);
  return `${n} ${form === 'one' ? one : form === 'few' ? few : many}`;
}

/** "1 hour", "24 hours". */
export function en(n: number, one: string, other: string): string {
  return `${n} ${n === 1 ? one : other}`;
}
