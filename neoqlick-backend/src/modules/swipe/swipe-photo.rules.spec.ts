import { describe, expect, it } from 'vitest';
import { isBlockedImage } from './swipe-image.js';
import {
  COPY_REASONS,
  hidesCopies,
  isRefusedImage,
  isSameImage,
  KEPT_PHOTO_MS,
  uploadsToday,
} from './swipe-photo.rules.js';

const A = '0000000000000000';
/** 6 bits away from A: the same image; 7: another one. */
const SIX = '000000000000003f';
const SEVEN = '000000000000007f';

describe('isSameImage', () => {
  it('takes up to 6 differing bits as the same image, 7 as another', () => {
    expect(isSameImage(A, A)).toBe(true);
    expect(isSameImage(A, SIX)).toBe(true);
    expect(isSameImage(A, SEVEN)).toBe(false);
  });
});

describe('isBlockedImage', () => {
  it('uses the same distance: 6 bits blocked, 7 not', () => {
    expect(isBlockedImage(A, [SIX])).toBe(true);
    expect(isBlockedImage(A, [SEVEN])).toBe(false);
  });
});

describe('hidesCopies', () => {
  it('is MINOR and NON_CONSENSUAL only', () => {
    expect(COPY_REASONS).toEqual(['MINOR', 'NON_CONSENSUAL']);
    expect(hidesCopies('MINOR')).toBe(true);
    expect(hidesCopies('NON_CONSENSUAL')).toBe(true);
    for (const reason of ['STOLEN', 'ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER'] as const) {
      expect(hidesCopies(reason)).toBe(false);
    }
  });
});

describe('isRefusedImage', () => {
  const none = { own: [], openCases: [], blocked: [] };

  it('refuses an image near any of the three lists, and only near them', () => {
    expect(isRefusedImage(A, none)).toBe(false);
    expect(isRefusedImage(A, { ...none, own: [SIX] })).toBe(true);
    expect(isRefusedImage(A, { ...none, openCases: [SIX] })).toBe(true);
    expect(isRefusedImage(A, { ...none, blocked: [SIX] })).toBe(true);
    expect(isRefusedImage(A, { own: [SEVEN], openCases: [SEVEN], blocked: [SEVEN] })).toBe(false);
  });
});

describe('KEPT_PHOTO_MS', () => {
  it('is 30 days', () => {
    expect(KEPT_PHOTO_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

describe('uploadsToday (the 10 a day counter)', () => {
  const NOW = new Date('2026-12-01T12:00:00Z');
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

  it('counts what is inside the 24 hours and keeps when the window started', () => {
    expect(uploadsToday(4, hoursAgo(5), NOW)).toEqual({ count: 4, since: hoursAgo(5) });
    expect(uploadsToday(4, new Date(NOW.getTime() - 24 * 60 * 60 * 1000 + 1), NOW).count).toBe(4);
  });

  it('is nothing at 24 hours exactly, and nothing without a counter', () => {
    expect(uploadsToday(9, hoursAgo(24), NOW)).toEqual({ count: 0, since: null });
    expect(uploadsToday(9, hoursAgo(30), NOW)).toEqual({ count: 0, since: null });
    expect(uploadsToday(null, null, NOW)).toEqual({ count: 0, since: null });
    expect(uploadsToday(3, null, NOW)).toEqual({ count: 0, since: null });
  });
});
