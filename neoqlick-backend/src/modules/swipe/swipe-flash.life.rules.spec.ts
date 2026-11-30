import { describe, expect, it } from 'vitest';
import {
  fileMayGo,
  planHold,
  FLASH_HELD_TERM_MS,
  FLASH_ROW_KEEP_MS,
  flashEnded,
  flashStatusNow,
  flashViews,
  planEnd,
  planRelease,
  rowMayGo,
  type FlashFacts,
} from './swipe-flash.rules.js';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-01T12:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

const facts = (extra: Partial<FlashFacts> = {}): FlashFacts => ({
  status: 'LIVE',
  hiddenCause: null,
  expiresAt: at(5),
  endedAt: null,
  endReason: null,
  storageKey: 'k.webp',
  fileKeepUntil: null,
  preserve: false,
  ...extra,
});

describe('planEnd: the transition table of 6.2.1.2', () => {
  it('ends a LIVE Flash with no open case as EXPIRED, with no term', () => {
    expect(planEnd(facts(), 'AUTHOR', false, NOW)).toEqual({
      status: 'EXPIRED',
      endedAt: NOW,
      endReason: 'AUTHOR',
      fileKeepUntil: null,
    });
    expect(planEnd(facts(), 'STANDING', false, NOW)?.endReason).toBe('STANDING');
  });

  it('holds a LIVE Flash with an open case, with no term while the case is undecided', () => {
    expect(planEnd(facts(), 'AUTHOR', true, NOW)).toEqual({
      status: 'HELD',
      endedAt: NOW,
      endReason: 'AUTHOR',
      fileKeepUntil: null,
    });
  });

  it('ends by time only when the time is up, and dates the end at its time', () => {
    expect(planEnd(facts(), 'TIME', false, NOW)).toBeNull();
    const late = planEnd(facts({ expiresAt: at(-3) }), 'TIME', false, NOW);
    expect(late).toMatchObject({ status: 'EXPIRED', endedAt: at(-3), endReason: 'TIME' });
    // The author who deletes a Flash whose time had already passed ends nothing early.
    expect(planEnd(facts({ expiresAt: at(-3) }), 'AUTHOR', false, NOW)?.endReason).toBe('TIME');
  });

  it.each(['REPORT', 'TAKEDOWN', 'TEAM'] as const)(
    'moves a HIDDEN Flash (cause %s) to HELD with the 30-day term, case or not',
    (hiddenCause) => {
      const change = planEnd(facts({ status: 'HIDDEN', hiddenCause }), 'AUTHOR', false, NOW);
      expect(change).toMatchObject({
        status: 'HELD',
        fileKeepUntil: new Date(NOW.getTime() + FLASH_HELD_TERM_MS),
      });
      expect(
        planEnd(facts({ status: 'HIDDEN', hiddenCause }), 'AUTHOR', true, NOW)?.fileKeepUntil,
      ).toBeNull();
    },
  );

  it('moves a HIDDEN Flash hidden by a suspension to EXPIRED, or HELD with an open case', () => {
    const hidden = facts({ status: 'HIDDEN', hiddenCause: 'SUSPENSION' });
    expect(planEnd(hidden, 'AUTHOR', false, NOW)?.status).toBe('EXPIRED');
    expect(planEnd(hidden, 'TIME', true, at(10))?.status).toBe('HELD');
  });

  it('holds a HIDDEN Flash whose cause is not known: the file is kept', () => {
    expect(planEnd(facts({ status: 'HIDDEN' }), 'AUTHOR', false, NOW)?.status).toBe('HELD');
  });

  it('never ends by standing a Flash that is not LIVE, and never ends one that is already over', () => {
    expect(
      planEnd(facts({ status: 'HIDDEN', hiddenCause: 'TEAM' }), 'STANDING', false, NOW),
    ).toBeNull();
    for (const status of ['EXPIRED', 'HELD', 'REMOVED'] as const) {
      expect(planEnd(facts({ status }), 'AUTHOR', false, NOW)).toBeNull();
    }
  });
});

const held = (extra: Partial<FlashFacts> = {}) =>
  facts({ status: 'HELD', fileKeepUntil: at(-1), endedAt: at(-800), ...extra });

describe('planRelease and fileMayGo', () => {
  it('releases a HELD Flash only at the end of its term, with no case, not preserved', () => {
    expect(planRelease(held(), false, NOW)).toMatchObject({
      status: 'EXPIRED',
      fileKeepUntil: NOW,
      endedAt: at(-800),
    });
    expect(planRelease(held({ fileKeepUntil: at(1) }), false, NOW)).toBeNull();
    expect(planRelease(held({ fileKeepUntil: null }), false, NOW)).toBeNull();
    expect(planRelease(held(), true, NOW)).toBeNull();
    expect(planRelease(held({ preserve: true }), false, NOW)).toBeNull();
    expect(planRelease(facts({ status: 'HIDDEN' }), false, NOW)).toBeNull();
  });

  it('lets the file go only for EXPIRED or REMOVED, not preserved, once its keep date is over', () => {
    expect(fileMayGo(facts({ status: 'EXPIRED' }), false, NOW)).toBe(true);
    expect(fileMayGo(facts({ status: 'REMOVED', fileKeepUntil: at(-1) }), false, NOW)).toBe(true);
    expect(fileMayGo(facts({ status: 'REMOVED', fileKeepUntil: NOW }), false, NOW)).toBe(true);
    expect(fileMayGo(facts({ status: 'REMOVED', fileKeepUntil: at(1) }), false, NOW)).toBe(false);
    expect(fileMayGo(facts({ status: 'EXPIRED', preserve: true }), false, NOW)).toBe(false);
    expect(fileMayGo(facts({ status: 'EXPIRED', storageKey: null }), false, NOW)).toBe(false);
    for (const status of ['LIVE', 'HIDDEN', 'HELD'] as const) {
      expect(fileMayGo(facts({ status }), false, NOW)).toBe(false);
    }
  });

  it('never lets the file go while a report or a takedown is open', () => {
    expect(fileMayGo(facts({ status: 'EXPIRED' }), true, NOW)).toBe(false);
    expect(fileMayGo(facts({ status: 'REMOVED', fileKeepUntil: at(-1) }), true, NOW)).toBe(false);
  });

  it('holds an EXPIRED Flash that still has its file when a case is open', () => {
    expect(
      planHold(facts({ status: 'EXPIRED', endedAt: at(-2), endReason: 'AUTHOR' }), true),
    ).toEqual({
      status: 'HELD',
      endedAt: at(-2),
      endReason: 'AUTHOR',
      fileKeepUntil: null,
    });
    expect(planHold(facts({ status: 'EXPIRED' }), false)).toBeNull();
    expect(planHold(facts({ status: 'EXPIRED', storageKey: null }), true)).toBeNull();
    for (const status of ['LIVE', 'HIDDEN', 'HELD', 'REMOVED'] as const) {
      expect(planHold(facts({ status }), true)).toBeNull();
    }
  });

  it('deletes a row 30 days after the end, only with no file, no case and no preservation', () => {
    const old = facts({
      status: 'EXPIRED',
      storageKey: null,
      endedAt: new Date(NOW.getTime() - FLASH_ROW_KEEP_MS),
    });
    expect(rowMayGo(old, false, NOW)).toBe(true);
    expect(
      rowMayGo({ ...old, endedAt: new Date(NOW.getTime() - FLASH_ROW_KEEP_MS + 1) }, false, NOW),
    ).toBe(false);
    expect(rowMayGo(old, true, NOW)).toBe(false);
    expect(rowMayGo({ ...old, storageKey: 'k.webp' }, false, NOW)).toBe(false);
    expect(rowMayGo({ ...old, preserve: true }, false, NOW)).toBe(false);
    expect(rowMayGo({ ...old, status: 'HELD' }, false, NOW)).toBe(false);
    // With no end date the Flash's time counts.
    expect(
      rowMayGo(
        { ...old, endedAt: null, expiresAt: new Date(NOW.getTime() - FLASH_ROW_KEEP_MS) },
        false,
        NOW,
      ),
    ).toBe(true);
  });
});

describe('what the author sees', () => {
  it('has ended when it was ended or its time has passed, whatever the status', () => {
    expect(flashEnded({ endedAt: null, expiresAt: at(1) }, NOW)).toBe(false);
    expect(flashEnded({ endedAt: null, expiresAt: NOW }, NOW)).toBe(true);
    expect(flashEnded({ endedAt: at(-1), expiresAt: at(5) }, NOW)).toBe(true);
  });

  it('counts opens only after the end and from 3 on', () => {
    const ended = { endedAt: at(-1), expiresAt: at(5) };
    expect(flashViews({ ...ended, viewCount: 2 }, NOW)).toBeNull();
    expect(flashViews({ ...ended, viewCount: 3 }, NOW)).toBe(3);
    expect(flashViews({ endedAt: null, expiresAt: at(5), viewCount: 50 }, NOW)).toBeNull();
    expect(flashViews({ endedAt: null, expiresAt: at(-5), viewCount: 4 }, NOW)).toBe(4);
  });

  it('calls a LIVE Flash past its time EXPIRED, with no job involved', () => {
    expect(flashStatusNow({ status: 'LIVE', expiresAt: at(-1) }, NOW)).toBe('EXPIRED');
    expect(flashStatusNow({ status: 'LIVE', expiresAt: at(1) }, NOW)).toBe('LIVE');
    expect(flashStatusNow({ status: 'HIDDEN', expiresAt: at(-1) }, NOW)).toBe('HIDDEN');
  });
});
