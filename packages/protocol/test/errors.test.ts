import { describe, expect, it } from 'vitest';
import { ErrorEnvelope, StaleBaseConflict } from '../src/index.js';
import { OBJ_PROTO, REV_2, REV_3 } from './fixtures.js';

const conflict = {
  type: 'conflict',
  status: 409,
  code: 'stale-base-revision',
  objectId: OBJ_PROTO,
  baseRevisionId: REV_2,
  currentRevisionId: REV_3,
  message: 'The revision you approved is no longer current.',
};

describe('stale approval conflict envelope', () => {
  it('parses a stale-base 409 conflict', () => {
    const parsed = StaleBaseConflict.parse(conflict);
    expect(parsed.currentRevisionId).toBe(REV_3);
    expect(ErrorEnvelope.parse(conflict).type).toBe('conflict');
  });

  it('rejects a 409 conflict that omits the current revision', () => {
    expect(
      StaleBaseConflict.safeParse({ ...conflict, currentRevisionId: undefined }).success,
    ).toBe(false);
  });

  it('rejects a generic error envelope carrying a success status', () => {
    expect(
      ErrorEnvelope.safeParse({
        type: 'error',
        status: 200,
        code: 'invalid',
        message: 'nope',
        retryable: false,
      }).success,
    ).toBe(false);
  });

  it('parses a generic error envelope with a real failure status', () => {
    const parsed = ErrorEnvelope.parse({
      type: 'error',
      status: 403,
      code: 'forbidden',
      message: 'agents cannot approve revisions',
      retryable: false,
    });
    expect(parsed.code).toBe('forbidden');
  });
});
