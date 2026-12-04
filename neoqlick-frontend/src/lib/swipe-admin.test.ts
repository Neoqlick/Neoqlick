import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import {
  archiveLevel,
  archivePercent,
  canPublishPhoto,
  comparesWithVerification,
  photoConflict,
} from './swipe-admin';

describe('archiveLevel and archivePercent', () => {
  const max = 15 * 1024 ** 3;
  it('is normal below 90 %, near from 90 %, and paused whenever the API says so', () => {
    expect(archiveLevel({ usedBytes: 0.5 * max, maxBytes: max, paused: false })).toBe('normal');
    expect(archiveLevel({ usedBytes: 0.9 * max, maxBytes: max, paused: false })).toBe('near');
    expect(archiveLevel({ usedBytes: 0.1 * max, maxBytes: max, paused: true })).toBe('paused');
  });
  it('does not divide by a zero cap', () => {
    expect(archiveLevel({ usedBytes: 5, maxBytes: 0, paused: false })).toBe('normal');
    expect(archivePercent({ usedBytes: 5, maxBytes: 0 })).toBe(0);
  });
  it('rounds and clamps the bar', () => {
    expect(archivePercent({ usedBytes: max / 3, maxBytes: max })).toBe(33);
    expect(archivePercent({ usedBytes: 2 * max, maxBytes: max })).toBe(100);
  });
});

describe('comparesWithVerification', () => {
  it('only where seeing whether it is the same person helps', () => {
    for (const reason of ['MINOR', 'NON_CONSENSUAL', 'STOLEN'])
      expect(comparesWithVerification(reason)).toBe(true);
    for (const reason of ['ILLEGAL', 'HARASSMENT', 'SPAM', 'OTHER'])
      expect(comparesWithVerification(reason)).toBe(false);
  });
});

describe('canPublishPhoto', () => {
  it('offers Publish only on a hidden photo: there is no approving a new one', () => {
    expect(canPublishPhoto({ status: 'HIDDEN' })).toBe(true);
    // The API answers 409 to an approval of anything but HIDDEN (an old PENDING included).
    expect(canPublishPhoto({ status: 'PENDING', deletedAt: null })).toBe(false);
  });
  it('offers nothing on a photo its owner deleted (the API refuses it)', () => {
    expect(canPublishPhoto({ status: 'HIDDEN', deletedAt: '2026-12-01T10:00:00.000Z' })).toBe(
      false,
    );
  });
  it('offers nothing on live or removed photos', () => {
    expect(canPublishPhoto({ status: 'LIVE' })).toBe(false);
    expect(canPublishPhoto({ status: 'REJECTED' })).toBe(false);
  });
});

describe('photoConflict: the API 409s of a photo decision', () => {
  it.each([
    ['PHOTO_DELETED', 'deleted'],
    ['PHOTO_CASE_OPEN', 'case'],
    ['PHOTO_CHANGED', 'changed'],
    ['ANOTHER', 'changed'],
    [undefined, 'changed'],
  ])('%s is %s', (code, expected) => {
    expect(photoConflict(code)).toBe(expected);
  });

  it('has its own plain text in English and Spanish', () => {
    for (const messages of [en, es]) {
      const texts = Object.values(messages.AdminSwipe.conflicts);
      expect(texts).toHaveLength(3);
      expect(new Set(texts).size).toBe(3);
    }
  });
});

describe('the panel texts of the hidden-stays rule', () => {
  it('exist in both languages', () => {
    for (const messages of [en, es]) {
      const { marks, copies } = messages.AdminSwipe;
      expect(marks.deleted).toBeTruthy();
      expect(marks.team).toBeTruthy();
      expect(copies.lead).toBeTruthy();
      expect(copies.noNickname).toBeTruthy();
    }
  });
});
