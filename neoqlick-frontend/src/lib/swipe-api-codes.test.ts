import { describe, expect, it } from 'vitest';
import { entryRefusal } from './adult-entry';
import { ApiError, isAccountIncomplete, isNowActive } from './api/errors';
import { isAlreadySet, usernameRefusal } from './account-profile';
import { linkResultFor } from './linked-profiles';
import { highlightRefusal } from './swipe-highlights';
import { photoConflict } from './swipe-admin';
import { publishRefusal, type PublishRefusal } from './swipe-flash';

/**
 * The API now puts a `code` on refusals that had none (the Flash publish, the one gate behind
 * every Swipe route, the profile photo upload). The English message stays. Readers that still
 * match on the message must give the same answer for a body with the new code as for the same body
 * without it; the Flash publish reads the code alone.
 */
const REFUSALS: { name: string; status: number; detail: string; code: string }[] = [
  {
    name: 'a mention of someone who is no match',
    status: 400,
    detail: 'You can only mention people you have a match with',
    code: 'MENTION_INVALID',
  },
  {
    name: 'image removed',
    status: 400,
    detail: 'This image was removed from Swipe and cannot be uploaded',
    code: 'IMAGE_REFUSED',
  },
  {
    name: 'not an image',
    status: 400,
    detail: 'Only PNG, JPEG and WebP photos are accepted',
    code: 'IMAGE_INVALID',
  },
  {
    name: 'no file',
    status: 400,
    detail: 'Send the image in a multipart field called "file"',
    code: 'FILE_REQUIRED',
  },
  {
    name: 'terms',
    status: 409,
    detail: 'Confirm your age and accept the rules first',
    code: 'TERMS_NOT_ACCEPTED',
  },
  {
    name: 'suspended',
    status: 403,
    detail: 'Your account is suspended',
    code: 'ACCOUNT_SUSPENDED',
  },
  {
    name: 'live full',
    status: 409,
    detail: 'You already have the most Flashes you can have live',
    code: 'FLASH_LIVE_FULL',
  },
  {
    name: 'day full',
    status: 429,
    detail: 'Too many Flashes today: try again tomorrow',
    code: 'FLASH_DAY_FULL',
  },
  {
    name: 'server full',
    status: 429,
    detail: 'Flash is busy right now: try again later',
    code: 'FLASH_SERVER_FULL',
  },
];

const error = (status: number, detail: string, code?: string) =>
  new ApiError(status, { title: 'x', detail, ...(code ? { code } : {}) });

describe('a new code changes no answer of the website that matches on the message', () => {
  it.each(REFUSALS)('$name: every reader answers as it did without the code', (r) => {
    const withCode = error(r.status, r.detail, r.code);
    const without = error(r.status, r.detail);
    expect(withCode.code).toBe(r.code);
    expect(withCode.detail).toBe(r.detail);
    expect(withCode.message).toBe(without.message);
    expect(highlightRefusal(r.status, withCode.code)).toBe(highlightRefusal(r.status, undefined));
    expect(photoConflict(withCode.code)).toBe(photoConflict(undefined));
    expect(linkResultFor(withCode)).toBe(linkResultFor(without));
    expect(isAccountIncomplete(withCode)).toBe(false);
    expect(isNowActive(withCode)).toBe(false);
    expect(isAlreadySet(withCode)).toBe(false);
    expect(usernameRefusal(withCode)).toBe(usernameRefusal(without));
    const t = (key: 'notAllowed' | 'underage') => key;
    expect(entryRefusal(withCode, t)).toBe(entryRefusal(without, t));
  });

  it.each<[string, PublishRefusal]>([
    ['IMAGE_REFUSED', 'removedImage'],
    ['IMAGE_INVALID', 'notImage'],
    ['FILE_REQUIRED', 'notImage'],
    ['TERMS_NOT_ACCEPTED', 'rulesChanged'],
    ['ACCOUNT_SUSPENDED', 'suspended'],
    ['MENTION_INVALID', 'mentionInvalid'],
    ['FLASH_LIVE_FULL', 'liveFull'],
    ['FLASH_DAY_FULL', 'dayFull'],
    ['FLASH_SERVER_FULL', 'busy'],
  ])('%s keeps the text the page already shows (%s)', (code, expected) => {
    const r = REFUSALS.find((x) => x.code === code)!;
    expect(publishRefusal(r.status, code)).toBe(expected);
  });

  it('the new codes of the gate send the Destacados to the same defaults', () => {
    expect(highlightRefusal(409, 'TERMS_NOT_ACCEPTED')).toBe('error');
    expect(highlightRefusal(403, 'ACCOUNT_SUSPENDED')).toBe('error');
    expect(highlightRefusal(400, 'IMAGE_REFUSED')).toBe('error');
    expect(highlightRefusal(400, 'IMAGE_INVALID')).toBe('error');
    expect(highlightRefusal(400, 'FILE_REQUIRED')).toBe('error');
  });
});
