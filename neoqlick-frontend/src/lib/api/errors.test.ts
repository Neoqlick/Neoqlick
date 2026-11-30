import { describe, expect, it } from 'vitest';
import { ApiError, isAccountIncomplete, isBreachedPasswordError } from './errors';

function refused(path: string, message = 'breached', status = 400): ApiError {
  return new ApiError(status, { errors: [{ path, message }] });
}

describe('isBreachedPasswordError', () => {
  it('recognises the API refusing a breached password on the given field', () => {
    expect(isBreachedPasswordError(refused('password'))).toBe(true);
    expect(isBreachedPasswordError(refused('newPassword'), 'newPassword')).toBe(true);
  });

  it('ignores other fields, other messages, other statuses and other errors', () => {
    expect(isBreachedPasswordError(refused('newPassword'))).toBe(false);
    expect(isBreachedPasswordError(refused('password', 'required'))).toBe(false);
    expect(isBreachedPasswordError(refused('password', 'breached', 429))).toBe(false);
    expect(isBreachedPasswordError(new Error('breached'))).toBe(false);
  });
});

describe('isAccountIncomplete', () => {
  it('recognises the 409 that sends a person to complete their account', () => {
    expect(isAccountIncomplete(new ApiError(409, { code: 'ACCOUNT_INCOMPLETE' }))).toBe(true);
  });

  it('is not any other 409, another code or another error', () => {
    expect(isAccountIncomplete(new ApiError(409, { title: 'Conflict' }))).toBe(false);
    expect(isAccountIncomplete(new ApiError(409, { code: 'OTHER' }))).toBe(false);
    expect(isAccountIncomplete(new ApiError(403, { code: 'ACCOUNT_INCOMPLETE' }))).toBe(false);
    expect(isAccountIncomplete(new Error('ACCOUNT_INCOMPLETE'))).toBe(false);
  });

  it('is read from the problem details’ code', () => {
    expect(new ApiError(409, { code: 'ACCOUNT_INCOMPLETE' }).code).toBe('ACCOUNT_INCOMPLETE');
    expect(new ApiError(409, {}).code).toBeUndefined();
  });
});
