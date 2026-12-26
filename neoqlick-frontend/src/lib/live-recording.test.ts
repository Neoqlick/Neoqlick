// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  daysLeft,
  LIVE_RECORD_STORAGE_KEY,
  readRecordChoice,
  recordingFileHref,
  recordingLength,
  recordSent,
  recordSentence,
  subscribeRecordChoice,
  writeRecordChoice,
} from './live-recording';

beforeEach(() => window.localStorage.clear());

describe('which sentence the page shows, and what it sends', () => {
  it.each([
    [true, true, 'recorded', true],
    [false, true, 'notChosen', false],
    [true, false, 'cannot', false],
    [false, false, 'cannot', false],
  ] as const)('chosen %s, can %s: %s and record %s', (chosen, can, sentence, sent) => {
    expect(recordSentence(chosen, can)).toBe(sentence);
    expect(recordSent(recordSentence(chosen, can))).toBe(sent);
  });
});

describe('the host’s choice, kept in this browser', () => {
  it('is to record, until the host says not to', () => {
    expect(readRecordChoice()).toBe(true);
    writeRecordChoice(false);
    expect(window.localStorage.getItem(LIVE_RECORD_STORAGE_KEY)).toBe('off');
    expect(readRecordChoice()).toBe(false);
    writeRecordChoice(true);
    expect(window.localStorage.getItem(LIVE_RECORD_STORAGE_KEY)).toBeNull();
    expect(readRecordChoice()).toBe(true);
  });

  it('is to record, and says so, in a browser that keeps nothing', () => {
    const broken = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readRecordChoice()).toBe(true);
    broken.mockRestore();
    const refusing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => writeRecordChoice(false)).not.toThrow();
    refusing.mockRestore();
  });

  it('tells a page that listens, in this tab and in another', () => {
    const changed = vi.fn();
    const stop = subscribeRecordChoice(changed);
    writeRecordChoice(false);
    expect(changed).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('storage'));
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    writeRecordChoice(true);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('what the list of recordings shows', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');

  it('counts the days left, a started day counting, never below nothing', () => {
    expect(daysLeft('2027-01-25T12:00:00Z', now)).toBe(30);
    expect(daysLeft('2026-12-27T00:00:00Z', now)).toBe(1);
    expect(daysLeft('2026-12-26T11:00:00Z', now)).toBe(0);
    expect(daysLeft(null, now)).toBeNull();
    expect(daysLeft('not a date', now)).toBeNull();
  });

  it('says how long a recording lasts', () => {
    expect(recordingLength(0)).toBe('0:00');
    expect(recordingLength(65)).toBe('1:05');
    expect(recordingLength(3723)).toBe('1:02:03');
    expect(recordingLength(-4)).toBe('0:00');
  });

  it('gives the route of the website, never the API’s address', () => {
    expect(recordingFileHref('es', 'abc')).toBe('/es/swipe/recording/abc');
    expect(recordingFileHref('es', 'abc', true)).toBe('/es/swipe/recording/abc?download=1');
  });
});
