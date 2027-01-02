import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_TERMS_FROM_DEFAULT,
  archiveVerdict,
  coverRect,
  endsIntoArchive,
  fitsCapacity,
  highlightRefusal,
  nextPosition,
  orderIsComplete,
  termsAtLeast,
  type ArchiveFacts,
} from './swipe-archive.rules.js';
import {
  createHighlightSchema,
  patchHighlightSchema,
  reportItemSchema,
} from './swipe-highlight.schemas.js';
import { blockPersonSchema, SWIPE_TERMS_VERSION } from './swipe.schemas.js';
import { fileMayGo, type FlashFacts } from './swipe-flash.rules.js';
import {
  canAutoRestoreFlash,
  restoredStatus,
  shouldHideEndedFlashOnReport,
  teamRestoreProblem,
} from './swipe-flash-mod.rules.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const FROM = '2026-12-05.1';

describe('termsAtLeast', () => {
  it('compares by date, then by the number after the dot as a number', () => {
    expect(termsAtLeast('2026-12-05.1', FROM)).toBe(true);
    expect(termsAtLeast('2026-12-05.2', FROM)).toBe(true);
    expect(termsAtLeast('2026-12-06.1', FROM)).toBe(true);
    expect(termsAtLeast('2026-12-04.9', FROM)).toBe(false);
    expect(termsAtLeast('2026-12-05.10', '2026-12-05.9')).toBe(true);
    expect(termsAtLeast('2026-12-05.9', '2026-12-05.10')).toBe(false);
  });

  it('is never true with no version, no start or a malformed one', () => {
    expect(termsAtLeast('2026-12-05.1', null)).toBe(false);
    expect(termsAtLeast(null, FROM)).toBe(false);
    expect(termsAtLeast(undefined, FROM)).toBe(false);
    expect(termsAtLeast('latest', FROM)).toBe(false);
    expect(termsAtLeast('2026-12-05.1', 'soon')).toBe(false);
  });
});

const archiveFacts = (extra: Partial<ArchiveFacts> = {}): ArchiveFacts => ({
  keepArchive: true,
  termsVersion: '2026-12-05.1',
  from: FROM,
  usedBytes: 100,
  fileBytes: 50,
  maxBytes: 1000,
  ...extra,
});

const flashFacts = (extra: Partial<FlashFacts> = {}): FlashFacts => ({
  status: 'EXPIRED',
  hiddenCause: null,
  expiresAt: new Date(0),
  endedAt: new Date(0),
  endReason: 'TIME',
  storageKey: 'k',
  fileKeepUntil: null,
  preserve: false,
  ...extra,
});

describe('ARCHIVE_TERMS_FROM_DEFAULT', () => {
  it('is the first terms version that tells people about the archive, and the current one is not older', () => {
    expect(ARCHIVE_TERMS_FROM_DEFAULT).toBe('2026-12-04.2');
    expect(termsAtLeast(SWIPE_TERMS_VERSION, ARCHIVE_TERMS_FROM_DEFAULT)).toBe(true);
    // Whoever accepted the version before it (the one without the archive) is not archived.
    expect(termsAtLeast('2026-12-04.1', ARCHIVE_TERMS_FROM_DEFAULT)).toBe(false);
  });
});

describe('archiveVerdict', () => {
  it('archives with the switch on, the terms accepted and room', () => {
    expect(archiveVerdict(archiveFacts())).toBe('ARCHIVE');
  });

  it.each([
    ['terms before the start', { termsVersion: '2026-12-04.1' }, 'NO_TERMS'],
    ['no start set: nothing is archived', { from: null }, 'NO_TERMS'],
    ['the author turned it off', { keepArchive: false }, 'SWITCH_OFF'],
    ['the capacity is spent', { usedBytes: 960 }, 'FULL'],
  ] as const)('does not archive: %s', (_name, extra, verdict) => {
    expect(archiveVerdict(archiveFacts(extra))).toBe(verdict);
  });

  it('fits exactly up to the capacity, and counts a file with no recorded size as nothing', () => {
    expect(archiveVerdict(archiveFacts({ usedBytes: 950 }))).toBe('ARCHIVE');
    expect(archiveVerdict(archiveFacts({ usedBytes: 951 }))).toBe('FULL');
    expect(archiveVerdict(archiveFacts({ usedBytes: 1000, fileBytes: null }))).toBe('ARCHIVE');
    expect(fitsCapacity(10, 5, 15)).toBe(true);
    expect(fitsCapacity(11, 5, 15)).toBe(false);
  });

  it('puts the terms before the switch, so an old version never reads as the author turning it off', () => {
    expect(archiveVerdict(archiveFacts({ termsVersion: null, keepArchive: false }))).toBe(
      'NO_TERMS',
    );
  });
});

describe('ONCE Flashes are never archived', () => {
  it('archiveVerdict refuses a ONCE Flash whatever the switch, the terms and the room say', () => {
    expect(archiveVerdict(archiveFacts({ viewMode: 'ONCE' }))).toBe('ONCE');
    expect(archiveVerdict(archiveFacts({ viewMode: 'WINDOW' }))).toBe('ARCHIVE');
    expect(archiveVerdict(archiveFacts())).toBe('ARCHIVE');
  });

  it('endsIntoArchive does not let a ONCE Flash end into the archive', () => {
    const time = { kind: 'END', trigger: 'TIME' };
    expect(endsIntoArchive(time, 'LIVE', 'EXPIRED', 'TIME', 'ONCE')).toBe(false);
    expect(endsIntoArchive(time, 'LIVE', 'EXPIRED', 'TIME', 'WINDOW')).toBe(true);
    expect(endsIntoArchive(time, 'LIVE', 'EXPIRED', 'TIME')).toBe(true);
  });
});

describe('endsIntoArchive', () => {
  const time = { kind: 'END', trigger: 'TIME' };
  it('archives only a LIVE Flash that ended by its time', () => {
    expect(endsIntoArchive(time, 'LIVE', 'EXPIRED', 'TIME')).toBe(true);
  });

  it.each([
    [
      'the author deleted it',
      { kind: 'END', trigger: 'AUTHOR', authorId: 'u' },
      'LIVE',
      'EXPIRED',
      'AUTHOR',
    ],
    [
      'the author deleted it after its time',
      { kind: 'END', trigger: 'AUTHOR', authorId: 'u' },
      'LIVE',
      'EXPIRED',
      'TIME',
    ],
    ['a lost standing', { kind: 'LOST_STANDING' }, 'LIVE', 'EXPIRED', 'STANDING'],
    ['a hold', time, 'LIVE', 'HELD', 'TIME'],
    ['a hiding that ended', time, 'HIDDEN', 'EXPIRED', 'TIME'],
    ['a release', { kind: 'RELEASE' }, 'HELD', 'EXPIRED', 'TIME'],
    ['a file step', { kind: 'FILE' }, 'LIVE', 'EXPIRED', 'TIME'],
  ])('does not archive: %s', (_name, step, before, becomes, reason) => {
    expect(endsIntoArchive(step, before, becomes, reason)).toBe(false);
  });
});

describe('highlightRefusal', () => {
  const live = {
    viewMode: 'WINDOW',
    status: 'LIVE',
    expiresAt: new Date(NOW.getTime() + 1000),
    storageKey: 'k',
    kept: false,
  };

  it('accepts a live Flash in time and an ended one that is kept', () => {
    expect(highlightRefusal(live, NOW)).toBeNull();
    expect(
      highlightRefusal({ ...live, status: 'EXPIRED', expiresAt: new Date(0), kept: true }, NOW),
    ).toBeNull();
  });

  it('refuses ONCE and video, and says ONCE first', () => {
    expect(highlightRefusal({ ...live, viewMode: 'ONCE' }, NOW)).toBe('ONCE');
    expect(highlightRefusal({ ...live, video: true }, NOW)).toBe('VIDEO');
    expect(highlightRefusal({ ...live, viewMode: 'ONCE', video: true }, NOW)).toBe('ONCE');
  });

  it.each([
    ['an ended one nobody keeps', { status: 'EXPIRED', expiresAt: new Date(0) }],
    ['a live one past its time', { expiresAt: new Date(0) }],
    ['a hidden one', { status: 'HIDDEN', kept: true }],
    ['a held one', { status: 'HELD', kept: true }],
    ['a removed one', { status: 'REMOVED', kept: true }],
    ['an ended one whose file is gone', { status: 'EXPIRED', storageKey: null, kept: true }],
  ])('refuses %s', (_name, extra) => {
    expect(highlightRefusal({ ...live, ...extra }, NOW)).toBe('NOT_KEPT');
  });
});

describe('what keeps an ended file', () => {
  it('deletes an ended file nobody keeps, and keeps the one that is archived or in a Destacado', () => {
    expect(fileMayGo(flashFacts(), false, NOW)).toBe(true);
    expect(fileMayGo(flashFacts({ kept: false }), false, NOW)).toBe(true);
    expect(fileMayGo(flashFacts({ kept: true }), false, NOW)).toBe(false);
  });

  it('does not let the keeping outlive a removal', () => {
    expect(fileMayGo(flashFacts({ status: 'REMOVED', kept: true }), false, NOW)).toBe(true);
  });
});

describe('moderation of an ended Flash', () => {
  const none = { anyDismissed: false, reporterHadDismissed: false, reasonWasDismissed: false };

  it('hides an ended Flash at once for MINOR, and for NON_CONSENSUAL by the abuse rule', () => {
    const flash = { status: 'EXPIRED' as const, restoredAt: null };
    expect(shouldHideEndedFlashOnReport(flash, 'MINOR', none)).toBe(true);
    expect(shouldHideEndedFlashOnReport(flash, 'NON_CONSENSUAL', none)).toBe(true);
    expect(
      shouldHideEndedFlashOnReport(flash, 'NON_CONSENSUAL', {
        ...none,
        anyDismissed: true,
        reasonWasDismissed: true,
      }),
    ).toBe(false);
    expect(shouldHideEndedFlashOnReport(flash, 'SPAM', none)).toBe(false);
    expect(shouldHideEndedFlashOnReport(flash, 'STOLEN', none)).toBe(false);
  });

  it('hides only an EXPIRED one', () => {
    for (const status of ['LIVE', 'HIDDEN', 'HELD', 'REMOVED'] as const) {
      expect(shouldHideEndedFlashOnReport({ status, restoredAt: null }, 'MINOR', none)).toBe(false);
    }
  });

  it('restores an ended hidden Flash as EXPIRED, never LIVE, and a live one as LIVE', () => {
    expect(restoredStatus({ endedAt: new Date(0) })).toBe('EXPIRED');
    expect(restoredStatus({ endedAt: null })).toBe('LIVE');
  });

  it('lets an ended hidden Flash be restored although its time is past, and an unended one not', () => {
    const base = { status: 'HIDDEN' as const, expiresAt: new Date(0) };
    expect(teamRestoreProblem({ ...base, endedAt: new Date(0) }, false, false, NOW)).toBeNull();
    expect(teamRestoreProblem({ ...base, endedAt: null }, false, false, NOW)).toMatch(/expired/);
    const auto = { ...base, hiddenCause: 'REPORT' as const };
    expect(canAutoRestoreFlash({ ...auto, endedAt: new Date(0) }, false, false, NOW)).toBe(true);
    expect(canAutoRestoreFlash({ ...auto, endedAt: null }, false, false, NOW)).toBe(false);
  });
});

describe('the pieces of a Destacado', () => {
  it('checks an order names exactly the Flashes it holds', () => {
    expect(orderIsComplete(['b', 'a'], ['a', 'b'])).toBe(true);
    expect(orderIsComplete(['a'], ['a', 'b'])).toBe(false);
    expect(orderIsComplete(['a', 'a'], ['a', 'b'])).toBe(false);
    expect(orderIsComplete(['a', 'c'], ['a', 'b'])).toBe(false);
  });

  it('gives the next free position', () => {
    expect(nextPosition([])).toBe(0);
    expect(nextPosition([0, 4, 2])).toBe(5);
  });

  it('cuts a square inside the picture and refuses one that is too small', () => {
    expect(coverRect({ x: 0, y: 0.1, w: 1, h: 0.5625 }, 360, 640)).toEqual({
      left: 0,
      top: 64,
      side: 360,
    });
    expect(coverRect({ x: 0.9, y: 0.95, w: 1, h: 0.5625 }, 360, 640)).toEqual({
      left: 0,
      top: 280,
      side: 360,
    });
    expect(coverRect({ x: 0, y: 0, w: 0.3, h: 0.2 }, 360, 640)).toBe('too-small');
  });
});

describe('the bodies of the routes', () => {
  const id = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';

  it('names a Destacado "Highlights" by default and trims and limits the name to 24', () => {
    expect(createHighlightSchema.parse({ flashIds: [id] }).title).toBe('Highlights');
    expect(createHighlightSchema.parse({ title: '  Trips ', flashIds: [id] }).title).toBe('Trips');
    expect(createHighlightSchema.safeParse({ title: 'a'.repeat(25), flashIds: [id] }).success).toBe(
      false,
    );
    expect(createHighlightSchema.safeParse({ title: '  ', flashIds: [id] }).success).toBe(false);
  });

  it('takes 1 to 200 Flashes in one request (past the old 30) and nothing else', () => {
    expect(createHighlightSchema.safeParse({ flashIds: [] }).success).toBe(false);
    expect(createHighlightSchema.safeParse({ flashIds: Array(31).fill(id) }).success).toBe(true);
    expect(createHighlightSchema.safeParse({ flashIds: Array(200).fill(id) }).success).toBe(true);
    expect(createHighlightSchema.safeParse({ flashIds: Array(201).fill(id) }).success).toBe(false);
    expect(createHighlightSchema.safeParse({ flashIds: [id], extra: 1 }).success).toBe(false);
    expect(createHighlightSchema.safeParse({ flashIds: ['x'] }).success).toBe(false);
  });

  it('takes the order of a Destacado of any size up to 2000, and 200 to add or remove', () => {
    expect(patchHighlightSchema.safeParse({ order: Array(1500).fill(id) }).success).toBe(true);
    expect(patchHighlightSchema.safeParse({ order: Array(2001).fill(id) }).success).toBe(false);
    expect(patchHighlightSchema.safeParse({ add: Array(200).fill(id) }).success).toBe(true);
    expect(patchHighlightSchema.safeParse({ add: Array(201).fill(id) }).success).toBe(false);
  });

  it('needs a change to patch', () => {
    expect(patchHighlightSchema.safeParse({}).success).toBe(false);
    expect(patchHighlightSchema.safeParse({ title: 'x' }).success).toBe(true);
    expect(patchHighlightSchema.safeParse({ remove: [id] }).success).toBe(true);
  });

  it('takes the body of the existing report without ids', () => {
    expect(reportItemSchema.safeParse({ reason: 'SPAM', block: true }).success).toBe(true);
    expect(reportItemSchema.safeParse({ reason: 'NOPE' }).success).toBe(false);
  });

  it('blocks by a Destacado alone', () => {
    expect(blockPersonSchema.safeParse({ highlightId: id }).success).toBe(true);
    expect(blockPersonSchema.safeParse({ highlightId: id, flashId: id }).success).toBe(false);
    expect(
      blockPersonSchema.safeParse({ highlightId: id, viewerRef: 'a'.repeat(24) }).success,
    ).toBe(false);
    expect(blockPersonSchema.safeParse({}).success).toBe(false);
  });
});
