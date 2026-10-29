import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { HttpError } from '../src/errors';
import { positiveId } from '../src/ids';

describe('positiveId', () => {
  it('parses positive integers', () => {
    assert.equal(positiveId('7'), 7);
  });

  it('answers 404 for anything else', () => {
    for (const raw of ['0', '-1', '1.5', 'abc', '', ' ', 'NaN', 'Infinity']) {
      assert.throws(
        () => positiveId(raw),
        (err) => err instanceof HttpError && err.status === 404 && err.code === 'not_found',
        raw,
      );
    }
  });
});
