import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { canPublishPhoto, photoConflict } from './swipe-admin';

describe('canPublishPhoto', () => {
  it('offers Publish on a hidden or pending photo', () => {
    expect(canPublishPhoto({ status: 'HIDDEN' })).toBe(true);
    expect(canPublishPhoto({ status: 'PENDING', deletedAt: null })).toBe(true);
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
    ['Its owner deleted this photo', 'deleted'],
    ['Decide the reports and removal requests about it first', 'case'],
    ['The photo changed meanwhile: look at it again', 'changed'],
    ['Only live photos can be hidden', 'changed'],
    [undefined, 'changed'],
  ])('%s is %s', (detail, expected) => {
    expect(photoConflict(detail)).toBe(expected);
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
