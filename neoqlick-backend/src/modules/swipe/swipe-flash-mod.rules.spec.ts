import { describe, expect, it } from 'vitest';
import {
  canAutoRestoreFlash,
  flashTarget,
  isFlashRef,
  shouldHideFlashOnReport,
  shouldHideFlashOnTakedown,
  teamRestoreProblem,
} from './swipe-flash-mod.rules.js';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const FUTURE = new Date('2026-12-03T12:00:00.000Z');
const PAST = new Date('2026-12-01T12:00:00.000Z');

describe('Flash moderation rules', () => {
  it('identifies 10-character Flash refs starting with F', () => {
    expect(isFlashRef('FABCDEFGH2')).toBe(true);
    expect(isFlashRef('ABCDEFGH')).toBe(false);
    expect(isFlashRef('XABCDEFGH2')).toBe(false);
  });

  describe('shouldHideFlashOnReport (abuse rule)', () => {
    const live = { status: 'LIVE' as const, expiresAt: FUTURE, restoredAt: null };
    const clean = { anyDismissed: false, reporterHadDismissed: false, reasonWasDismissed: false };

    it('hides LIVE Flash on MINOR or NON_CONSENSUAL before review, queues STOLEN and others', () => {
      expect(shouldHideFlashOnReport(live, 'MINOR', clean, NOW)).toBe(true);
      expect(shouldHideFlashOnReport(live, 'NON_CONSENSUAL', clean, NOW)).toBe(true);
      expect(shouldHideFlashOnReport(live, 'STOLEN', clean, NOW)).toBe(false);
      expect(shouldHideFlashOnReport(live, 'SPAM', clean, NOW)).toBe(false);
    });

    it('never hides expired or already hidden Flashes', () => {
      expect(shouldHideFlashOnReport({ ...live, expiresAt: PAST }, 'MINOR', clean, NOW)).toBe(
        false,
      );
      expect(shouldHideFlashOnReport({ ...live, status: 'HIDDEN' }, 'MINOR', clean, NOW)).toBe(
        false,
      );
    });

    it('always hides on MINOR even after restore/dismissal', () => {
      const reviewed = { ...live, restoredAt: PAST };
      expect(
        shouldHideFlashOnReport(
          reviewed,
          'MINOR',
          { anyDismissed: true, reporterHadDismissed: true, reasonWasDismissed: true },
          NOW,
        ),
      ).toBe(true);
    });

    it('after review, re-hides NON_CONSENSUAL only for a new reporter AND a non-dismissed reason', () => {
      const reviewed = { ...live, restoredAt: PAST };
      expect(
        shouldHideFlashOnReport(
          reviewed,
          'NON_CONSENSUAL',
          { anyDismissed: true, reporterHadDismissed: false, reasonWasDismissed: false },
          NOW,
        ),
      ).toBe(true);
      expect(
        shouldHideFlashOnReport(
          reviewed,
          'NON_CONSENSUAL',
          { anyDismissed: true, reporterHadDismissed: true, reasonWasDismissed: false },
          NOW,
        ),
      ).toBe(false);
      expect(
        shouldHideFlashOnReport(
          reviewed,
          'NON_CONSENSUAL',
          { anyDismissed: true, reporterHadDismissed: false, reasonWasDismissed: true },
          NOW,
        ),
      ).toBe(false);
    });
  });

  describe('shouldHideFlashOnTakedown (O3)', () => {
    const live = {
      status: 'LIVE' as const,
      expiresAt: FUTURE,
      reviewedAt: null,
      restoredAt: null,
    };

    it('hides for MINOR, NON_CONSENSUAL, STOLEN, ILLEGAL before review; queues OTHER', () => {
      expect(shouldHideFlashOnTakedown(live, 'MINOR', NOW)).toBe(true);
      expect(shouldHideFlashOnTakedown(live, 'NON_CONSENSUAL', NOW)).toBe(true);
      expect(shouldHideFlashOnTakedown(live, 'STOLEN', NOW)).toBe(true);
      expect(shouldHideFlashOnTakedown(live, 'ILLEGAL', NOW)).toBe(true);
      expect(shouldHideFlashOnTakedown(live, 'OTHER', NOW)).toBe(false);
    });

    it('after review, only MINOR can re-hide on takedown', () => {
      const reviewed = { ...live, reviewedAt: PAST };
      expect(shouldHideFlashOnTakedown(reviewed, 'MINOR', NOW)).toBe(true);
      expect(shouldHideFlashOnTakedown(reviewed, 'STOLEN', NOW)).toBe(false);
      expect(shouldHideFlashOnTakedown(reviewed, 'NON_CONSENSUAL', NOW)).toBe(false);
    });
  });

  describe('canAutoRestoreFlash and teamRestoreProblem', () => {
    it('auto-restores only REPORT/TAKEDOWN hidden Flashes that are live in time and unblocked', () => {
      const base = { status: 'HIDDEN' as const, hiddenCause: 'REPORT' as const, expiresAt: FUTURE };
      expect(canAutoRestoreFlash(base, false, false, NOW)).toBe(true);
      expect(canAutoRestoreFlash({ ...base, hiddenCause: 'TAKEDOWN' }, false, false, NOW)).toBe(
        true,
      );
      expect(canAutoRestoreFlash({ ...base, hiddenCause: 'TEAM' }, false, false, NOW)).toBe(false);
      expect(canAutoRestoreFlash({ ...base, hiddenCause: 'SUSPENSION' }, false, false, NOW)).toBe(
        false,
      );
      expect(canAutoRestoreFlash(base, true, false, NOW)).toBe(false);
      expect(canAutoRestoreFlash(base, false, true, NOW)).toBe(false);
      expect(canAutoRestoreFlash({ ...base, expiresAt: PAST }, false, false, NOW)).toBe(false);
    });

    it('enforces team restore guards', () => {
      const hidden = { status: 'HIDDEN' as const, expiresAt: FUTURE };
      expect(teamRestoreProblem(hidden, false, false, NOW)).toBeNull();
      expect(teamRestoreProblem({ ...hidden, status: 'LIVE' }, false, false, NOW)).toBeTruthy();
      expect(teamRestoreProblem({ ...hidden, expiresAt: PAST }, false, false, NOW)).toBeTruthy();
      expect(teamRestoreProblem(hidden, true, false, NOW)).toBeTruthy();
      expect(teamRestoreProblem(hidden, false, true, NOW)).toBeTruthy();
    });
  });

  describe('flashTarget', () => {
    it('uses 4h for MINOR/NON_CONSENSUAL and 24h otherwise', () => {
      const fiveHoursAgo = new Date(NOW.getTime() - 5 * 60 * 60 * 1000);
      expect(flashTarget(fiveHoursAgo, ['MINOR'], NOW).overdue).toBe(true);
      expect(flashTarget(fiveHoursAgo, ['STOLEN'], NOW).overdue).toBe(false);
      const twoDaysAgo = new Date(NOW.getTime() - 48 * 60 * 60 * 1000);
      expect(flashTarget(twoDaysAgo, ['STOLEN'], NOW).overdue).toBe(true);
    });
  });
});
