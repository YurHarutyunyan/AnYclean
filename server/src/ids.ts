import { HttpError } from './errors';

/** A positive integer id from a URL; anything else is a 404. */
export function positiveId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'not_found');
  return id;
}
