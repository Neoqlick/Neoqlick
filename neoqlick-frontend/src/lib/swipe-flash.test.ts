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
  const published = (status: number, detail?: string, code?: string) =>
    publishRefusal(status, detail, code);

  it.each<[string, number, string | undefined, string | undefined, PublishRefusal]>([
    [
      '400 for a refused image',
      400,
      'This image was removed from Swipe and cannot be uploaded',
      undefined,
      'removedImage',
    ],
    [
      '400 for anything else in the body',
      400,
      'Only PNG, JPEG and WebP photos are accepted',
      undefined,
      'notImage',
    ],
    [
      '400 for a crop under the minimum',
      400,
      'The crop is too small',
      'CROP_TOO_SMALL',
      'cropTooSmall',
    ],
    ['413 for a file over the limit', 413, undefined, undefined, 'tooBig'],
    ['403 suspended', 403, 'Your account is suspended', undefined, 'suspended'],
    [
      '403 inactive or a MINOR report: one generic text',
      403,
      'Publishing is not available',
      undefined,
      'cannotPublish',
    ],
    ['403 with no detail', 403, undefined, undefined, 'cannotPublish'],
    [
      '409 account incomplete',
      409,
      'Complete your account first: your username',
      'ACCOUNT_INCOMPLETE',
      'accountIncomplete',
    ],
    [
      '409 the live limit',
      409,
      'You already have the most Flashes you can have live',
      undefined,
      'liveFull',
    ],
    ['409 the rules changed', 409, 'Accept the rules first', undefined, 'rulesChanged'],
    ['429 the day', 429, 'Too many Flashes today: try again tomorrow', undefined, 'dayFull'],
    ['429 the server cap', 429, 'Flash is busy right now: try again later', undefined, 'busy'],
    ['429 the route throttle', 429, 'ThrottlerException: Too Many Requests', undefined, 'slowDown'],
    ['507 no disk', 507, 'Uploads are paused for a while', undefined, 'diskFull'],
  ])('%s', (_name, status, detail, code, expected) => {
    expect(published(status, detail, code)).toBe(expected);
  });

  it('has no state of its own for 503, for the network or for anything unexpected', () => {
    for (const status of [0, 401, 404, 500, 502, 503]) {
      expect(published(status, 'Service unavailable', undefined), String(status)).toBe('error');
    }
  });

  it('never tells a suspension from the code of the account', () => {
    expect(published(403, 'Your account is suspended', 'ACCOUNT_INCOMPLETE')).toBe('suspended');
    expect(published(403, 'Publishing is not available', 'ACCOUNT_INCOMPLETE')).toBe(
      'cannotPublish',
    );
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
