import { describe, expect, it } from 'vitest';
import {
  canDelete,
  isLive,
  nextEnd,
  oldestLiveId,
  ownAgeHours,
  publishRefusal,
  shownStatus,
  type PublishRefusal,
} from './swipe-flash';

describe('what each answer of POST /swipe/flashes says', () => {
  it.each<[string, number, string | undefined, PublishRefusal]>([
    ['a refused image', 400, 'IMAGE_REFUSED', 'removedImage'],
    ['a file that is no image', 400, 'IMAGE_INVALID', 'notImage'],
    ['no file', 400, 'FILE_REQUIRED', 'notImage'],
    ['a crop under the minimum', 400, 'CROP_TOO_SMALL', 'cropTooSmall'],
    ['an overlay the API refuses', 400, 'OVERLAY_INVALID', 'overlayInvalid'],
    ['a filter the API does not know', 400, 'FILTER_INVALID', 'filterInvalid'],
    ['stickers the API refuses', 400, 'STICKERS_INVALID', 'stickersInvalid'],
    ['texts the API refuses', 400, 'TEXTS_INVALID', 'textsInvalid'],
    ['an alt text the API refuses', 400, 'ALT_TEXT_INVALID', 'altTextInvalid'],
    ['a way to contact someone', 400, 'CONTACT_SHARING', 'contactSharing'],
    ['a suspended account', 403, 'ACCOUNT_SUSPENDED', 'suspended'],
    ['an account with no username', 409, 'ACCOUNT_INCOMPLETE', 'accountIncomplete'],
    ['rules to accept again', 409, 'TERMS_NOT_ACCEPTED', 'rulesChanged'],
    ['three Flashes live', 409, 'FLASH_LIVE_FULL', 'liveFull'],
    ['five Flashes today', 429, 'FLASH_DAY_FULL', 'dayFull'],
    ['the server cap', 429, 'FLASH_SERVER_FULL', 'busy'],
    ['the full queue (503 with its code)', 503, 'FLASH_BUSY', 'flashBusy'],
  ])('%s is %s %s: its own text', (_name, status, code, expected) => {
    expect(publishRefusal(status, code)).toBe(expected);
  });

  it.each<[string, number, PublishRefusal]>([
    ['413 whoever sent it (Nginx, the route or the API)', 413, 'tooBig'],
    ['a 403 with no code is the one generic text', 403, 'cannotPublish'],
    ['a 429 with no code is the throttle', 429, 'slowDown'],
    ['507 is the disk', 507, 'diskFull'],
    ['a 503 with no code is the generic error: only FLASH_BUSY is busy for a moment', 503, 'error'],
    ['a 500', 500, 'error'],
    ['a network failure (status 0)', 0, 'error'],
  ])('without a code: %s', (_name, status, expected) => {
    expect(publishRefusal(status, undefined)).toBe(expected);
  });

  it("never reads English: the same status with an unknown code is the status's own text", () => {
    expect(publishRefusal(400, 'SOMETHING_NEW')).toBe('error');
    expect(publishRefusal(409, undefined)).toBe('error');
  });
});

describe('when a Flash is live', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const flash = (status: 'LIVE' | 'HIDDEN' | 'EXPIRED', expiresAt: string) => ({
    status,
    expiresAt,
  });

  it('needs the status and its time', () => {
    expect(isLive(flash('LIVE', '2026-12-01T12:00:01Z'), now)).toBe(true);
    expect(isLive(flash('LIVE', '2026-12-01T12:00:00Z'), now)).toBe(false);
    expect(isLive(flash('HIDDEN', '2026-12-02T12:00:00Z'), now)).toBe(false);
  });

  it('shows a live one past its time as ended, and the others as they are', () => {
    expect(shownStatus(flash('LIVE', '2026-12-01T11:00:00Z'), now)).toBe('EXPIRED');
    expect(shownStatus(flash('LIVE', '2026-12-02T11:00:00Z'), now)).toBe('LIVE');
    expect(shownStatus(flash('HIDDEN', '2026-11-01T11:00:00Z'), now)).toBe('HIDDEN');
  });

  it('lets the author end a live or a hidden one and no other', () => {
    expect(
      (['LIVE', 'HIDDEN', 'HELD', 'REMOVED', 'EXPIRED'] as const).filter((status) =>
        canDelete(status),
      ),
    ).toEqual(['LIVE', 'HIDDEN']);
  });

  it('finds the nearest end among the live ones only', () => {
    const list = [
      flash('LIVE', '2026-12-01T20:00:00Z'),
      flash('LIVE', '2026-12-01T15:00:00Z'),
      flash('HIDDEN', '2026-12-01T12:30:00Z'),
      flash('LIVE', '2026-12-01T10:00:00Z'),
    ];
    expect(nextEnd(list, now)).toBe(Date.parse('2026-12-01T15:00:00Z'));
    expect(nextEnd([flash('HIDDEN', '2026-12-01T12:30:00Z')], now)).toBeNull();
    expect(nextEnd([], now)).toBeNull();
  });

  it('opens the own circle of the tray on the oldest live Flash of the newest-first list', () => {
    const row = (id: string, status: 'LIVE' | 'HIDDEN' | 'EXPIRED', expiresAt: string) => ({
      id,
      status,
      expiresAt,
    });
    const list = [
      row('c', 'LIVE', '2026-12-02T10:00:00Z'),
      row('b', 'HIDDEN', '2026-12-02T09:00:00Z'),
      row('a', 'LIVE', '2026-12-02T08:00:00Z'),
      row('z', 'LIVE', '2026-12-01T11:00:00Z'),
    ];
    expect(oldestLiveId(list, now)).toBe('a');
    expect(oldestLiveId([row('x', 'EXPIRED', '2026-12-02T08:00:00Z')], now)).toBeNull();
    expect(oldestLiveId([], now)).toBeNull();
  });

  it('gives the age of an own Flash in whole hours from the time it ends (24 h after publishing)', () => {
    const at = Date.parse('2026-12-02T10:00:00Z');
    // Ends in 24 h: just published. Ends in 21 h 30 min: 2 whole hours old. Past its end: never negative.
    expect(ownAgeHours('2026-12-03T10:00:00Z', at)).toBe(0);
    expect(ownAgeHours('2026-12-03T07:30:00Z', at)).toBe(2);
    expect(ownAgeHours('2026-12-04T10:00:00Z', at)).toBe(0);
    expect(ownAgeHours('not a date', at)).toBe(0);
  });
});
