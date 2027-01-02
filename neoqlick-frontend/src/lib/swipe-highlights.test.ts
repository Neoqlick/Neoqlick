import { describe, expect, it, vi } from 'vitest';
import { PROTECTED_PATH } from './auth/constants';
import { isTooSmall, maxZoomFor } from './photo-crop';
import {
  ARCHIVE_DELETE_ALL_CALLS_MAX,
  archiveAgeDays,
  canHighlight,
  COVER_CROP,
  deleteWholeArchive,
  HIGHLIGHT_DEFAULT_TITLE,
  HIGHLIGHT_TITLE_MAX,
  highlightRefusal,
  idList,
  inChunks,
  isId,
  initialOf,
  titleOf,
  toggled,
} from './swipe-highlights';

describe('canHighlight: the Highlight button’s visibility rules', () => {
  const base = { own: true, once: false, termsNeeded: false };

  it('is drawn on the author’s own Flash', () => {
    expect(canHighlight(base)).toBe(true);
  });

  it('is not drawn on a Flash that is not the author’s own', () => {
    expect(canHighlight({ ...base, own: false })).toBe(false);
  });

  it('is not drawn on an ONCE Flash: the author promised once (the API answers 409)', () => {
    expect(canHighlight({ ...base, once: true })).toBe(false);
  });

  it('is not drawn on a video Flash: a video is not archived or highlighted in this release', () => {
    expect(canHighlight({ ...base, video: true })).toBe(false);
  });

  it('is not drawn once the API said the new rules are not accepted (409 ARCHIVE_TERMS)', () => {
    expect(canHighlight({ ...base, termsNeeded: true })).toBe(false);
  });
});

describe('highlightRefusal: the text of each refusal of the API', () => {
  it.each([
    [409, 'ARCHIVE_TERMS', 'terms'],
    [409, 'HIGHLIGHT_LIMIT', 'error'],
    [409, 'HIGHLIGHT_ONCE', 'once'],
    [409, 'HIGHLIGHT_VIDEO', 'video'],
    [409, 'HIGHLIGHT_NOT_KEPT', 'notKept'],
    [409, 'HIGHLIGHT_NOT_OWN', 'notOwn'],
    [409, 'HIGHLIGHT_COVER', 'notOwn'],
    [409, 'SOMETHING_ELSE', 'error'],
    [409, undefined, 'error'],
    [507, 'ARCHIVE_FULL', 'full'],
    [400, 'CROP_TOO_SMALL', 'cropTooSmall'],
    [429, undefined, 'busy'],
    [404, 'HIGHLIGHT_NOT_FOUND', 'error'],
    [503, undefined, 'error'],
  ] as const)('%s %s is %s', (status, code, expected) => {
    expect(highlightRefusal(status, code)).toBe(expected);
  });

  it('a 400 about the name is the contact-details text, any other 400 the generic one', () => {
    expect(highlightRefusal(400, undefined, { title: 'Do not include contact details' })).toBe(
      'contact',
    );
    expect(highlightRefusal(400, undefined, { flashIds: 'bad' })).toBe('error');
  });
});

describe('the name', () => {
  it('is trimmed, cut at 24 characters and "Highlights" when nothing is left', () => {
    expect(HIGHLIGHT_TITLE_MAX).toBe(24);
    expect(titleOf('  Trip  ')).toBe('Trip');
    expect(titleOf('x'.repeat(40))).toBe('x'.repeat(24));
    expect(titleOf('   ')).toBe(HIGHLIGHT_DEFAULT_TITLE);
    expect(titleOf('')).toBe('Highlights');
  });

  it('has an initial for the circle whose cover is not visible', () => {
    expect(initialOf('  trip')).toBe('T');
    expect(initialOf('Árbol')).toBe('Á');
    expect(initialOf('   ')).toBe('?');
    // One whole character, not half of an emoji.
    expect(initialOf('😀 fun')).toBe('😀');
  });
});

describe('what a Server Action takes from the browser', () => {
  const ID = '0b1f5c2e-3a4d-4e6f-8a9b-0c1d2e3f4a5b';
  it('idList: ids once each, or null for anything else (never a throw)', () => {
    expect(idList([ID, ID], 30)).toEqual([ID]);
    for (const bad of [
      undefined,
      null,
      'x',
      ID,
      {},
      5,
      [],
      [1],
      [ID, 'nope'],
      [{ toString: () => ID }],
    ]) {
      expect(idList(bad, 30), JSON.stringify(bad)).toBeNull();
    }
  });

  it('idList: at most the number given, counted before the repeats go', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => `${String(i).padStart(8, '0')}${ID.slice(8)}`);
    expect(idList(many(30), 30)).toHaveLength(30);
    expect(idList(many(31), 30)).toBeNull();
    expect(idList(many(50), 50)).toHaveLength(50);
    expect(idList(many(51), 50)).toBeNull();
    expect(
      idList(
        Array.from({ length: 51 }, () => ID),
        50,
      ),
    ).toBeNull();
  });

  it('isId and titleOf take any value', () => {
    expect(isId(ID)).toBe(true);
    expect(isId(undefined)).toBe(false);
    expect(isId(['a'])).toBe(false);
    expect(titleOf(undefined)).toBe('Highlights');
    expect(titleOf(42)).toBe('Highlights');
    expect(titleOf({})).toBe('Highlights');
  });
});

describe('toggled: the archive’s selection', () => {
  it('adds and removes, with no most', () => {
    expect(toggled([], 'a')).toEqual(['a']);
    expect(toggled(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggled(['a', 'b'], 'c')).toEqual(['a', 'b', 'c']);
    expect(toggled(['a', 'b'], 'a')).toEqual(['b']);
    const long = Array.from({ length: 500 }, (_, i) => `id${i}`);
    expect(toggled(long, 'more')).toHaveLength(501);
  });
});

describe('inChunks: a list in runs of at most a size', () => {
  it('keeps the order, fills each run but the last and makes none for nothing', () => {
    expect(inChunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(inChunks([1, 2], 2)).toEqual([[1, 2]]);
    expect(inChunks([], 2)).toEqual([]);
    expect(
      inChunks(
        Array.from({ length: 401 }, (_, i) => i),
        200,
      ).map((run) => run.length),
    ).toEqual([200, 200, 1]);
  });
});

describe('deleteWholeArchive: the loop of "Delete my whole archive"', () => {
  it('asks again while the API says there is more, and stops at the first that says there is not', async () => {
    const step = vi
      .fn()
      .mockResolvedValueOnce({ deleted: 200, more: true })
      .mockResolvedValueOnce({ deleted: 200, more: true })
      .mockResolvedValueOnce({ deleted: 7, more: false });
    const progress = vi.fn();
    expect(await deleteWholeArchive(step, progress)).toEqual({
      deleted: 407,
      done: true,
      failed: false,
    });
    expect(step).toHaveBeenCalledTimes(3);
    expect(progress.mock.calls.map(([count]) => count)).toEqual([200, 400, 407]);
  });

  it('one call is enough when nothing more is left, even when nothing was there', async () => {
    const step = vi.fn().mockResolvedValue({ deleted: 0, more: false });
    expect(await deleteWholeArchive(step)).toEqual({ deleted: 0, done: true, failed: false });
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('stops at a failure and keeps what was counted', async () => {
    const step = vi
      .fn()
      .mockResolvedValueOnce({ deleted: 200, more: true })
      .mockResolvedValueOnce(null);
    expect(await deleteWholeArchive(step)).toEqual({ deleted: 200, done: false, failed: true });
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('never loops for ever: it stops at the call cap and says it is not done', async () => {
    const step = vi.fn().mockResolvedValue({ deleted: 200, more: true });
    const result = await deleteWholeArchive(step, undefined, 3);
    expect(step).toHaveBeenCalledTimes(3);
    expect(result).toEqual({ deleted: 600, done: false, failed: false });
    expect(ARCHIVE_DELETE_ALL_CALLS_MAX).toBeGreaterThan(3);
  });
});

describe('archiveAgeDays', () => {
  it('counts whole days since publishing: a Flash ends 24 hours after', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    // Ended an hour from now: published 23 hours ago.
    expect(archiveAgeDays('2026-12-10T13:00:00Z', now)).toBe(0);
    // Published 25 hours ago (ended an hour ago).
    expect(archiveAgeDays('2026-12-10T11:00:00Z', now)).toBe(1);
    expect(archiveAgeDays('2026-12-09T12:00:00Z', now)).toBe(2);
    expect(archiveAgeDays('2026-12-05T12:00:00Z', now)).toBe(6);
    expect(archiveAgeDays('not a date', now)).toBeNull();
    // Never negative, whatever the clock says.
    expect(archiveAgeDays('2026-12-30T12:00:00Z', now)).toBe(0);
  });
});

describe('the cover’s crop', () => {
  it('is a square, at least 200 px of the stored picture', () => {
    expect(COVER_CROP).toMatchObject({ w: 1, h: 1, minWidth: 200, minHeight: 200 });
    // A 9:16 Flash of 900x1600 gives a 900x900 square and can zoom in to about 200 px.
    expect(isTooSmall({ width: 900, height: 1600 }, { width: 900, height: 1600 }, COVER_CROP)).toBe(
      false,
    );
    expect(
      maxZoomFor({ width: 900, height: 1600 }, { width: 900, height: 1600 }, COVER_CROP),
    ).toBeCloseTo(4.41, 2);
    expect(isTooSmall({ width: 150, height: 150 }, { width: 150, height: 150 }, COVER_CROP)).toBe(
      true,
    );
  });
});

describe('the paths of the archive and the Destacados need a session', () => {
  it.each([
    '/en/swipe/archive',
    '/es/swipe/archive/3f1a2b4c-0000-4000-8000-000000000000',
    '/en/swipe/archive-file/3f1a2b4c-0000-4000-8000-000000000000',
    '/es/swipe/highlight/3f1a2b4c-0000-4000-8000-000000000000',
    '/en/swipe/highlight-file/3f1a2b4c-0000-4000-8000-000000000000/3f1a2b4c-0000-4000-8000-000000000001',
    '/en/swipe/highlight-cover/3f1a2b4c-0000-4000-8000-000000000000',
  ])('%s', (path) => {
    expect(PROTECTED_PATH.test(path)).toBe(true);
  });
});
