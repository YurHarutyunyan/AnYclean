import type { ContentfulStatusCode } from 'hono/utils/http-status';

/** An expected failure; becomes `{ error: code }` with the given status. Codes map to app translations. */
export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
  ) {
    super(code);
  }
}
