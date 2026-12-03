import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { swipeNoticeEmail } from './swipe-emails.js';
import { FLASH_PUBLISHING, NOW_PUBLISHING, publishingProblem } from './swipe-flash.service.js';
import type { AuthorState } from './swipe-flash.repository.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const NOW = new Date('2026-12-01T12:00:00Z');

function profile(nickname: string | null): SwipeProfile {
  return {
    termsVersion: SWIPE_TERMS_VERSION,
    nickname,
    suspendedAt: null,
    suspendedUntil: null,
  } as SwipeProfile;
}

function state(over: Partial<AuthorState> = {}): AuthorState {
  return {
    exists: true,
    active: true,
    profile: profile('nick'),
    sharedSuspension: false,
    verified: true,
    livePublicPhoto: true,
    openMinorReport: false,
    ...over,
  };
}

const forNow = (over: Partial<AuthorState>) => publishingProblem(state(over), NOW, NOW_PUBLISHING);

describe('publishingProblem: the rule is a parameter', () => {
  it('Flash asks for no verification and no photo: it is open to everybody who entered', () => {
    expect(publishingProblem(state(), NOW, FLASH_PUBLISHING)).toBeNull();
    expect(publishingProblem(state({ verified: false }), NOW, FLASH_PUBLISHING)).toBeNull();
    expect(publishingProblem(state({ livePublicPhoto: false }), NOW, FLASH_PUBLISHING)).toBeNull();
    expect(publishingProblem(state({ verified: false, livePublicPhoto: false }), NOW)).toBeNull();
  });

  it('Flash still asks for good standing, the current terms and no open MINOR report', () => {
    const flash = (over: Partial<AuthorState>) => publishingProblem(state(over), NOW);
    expect(flash({ exists: false })?.getStatus()).toBe(403);
    expect(flash({ active: false })?.getStatus()).toBe(403);
    expect(flash({ sharedSuspension: true })?.getStatus()).toBe(403);
    expect(flash({ openMinorReport: true })?.getStatus()).toBe(403);
    expect(flash({ openMinorReport: true })?.message).toBe('Publishing is not available');
    expect(flash({ profile: null })?.getStatus()).toBe(409);
    expect(flash({ profile: { ...profile('nick'), termsVersion: 'old' } })?.getStatus()).toBe(409);
    expect(
      flash({
        profile: { ...profile('nick'), suspendedAt: NOW, suspendedUntil: null },
      })?.getStatus(),
    ).toBe(403);
  });

  it('Flash with no nickname answers 409 ACCOUNT_INCOMPLETE; Now keeps its generic 403', () => {
    const problem = publishingProblem(state({ profile: profile(null) }), NOW, FLASH_PUBLISHING);
    expect(problem?.getStatus()).toBe(409);
    expect(problem?.getResponse()).toMatchObject({ code: 'ACCOUNT_INCOMPLETE' });
    expect(forNow({ profile: profile(null) })?.getStatus()).toBe(403);
    expect(forNow({ profile: profile(null) })?.message).toBe('Publishing is not available');
  });

  it('Now never asks for it', () => {
    expect(publishingProblem(state({ verified: false }), NOW, NOW_PUBLISHING)).toBeNull();
    expect(publishingProblem(state({ verified: true }), NOW, NOW_PUBLISHING)).toBeNull();
  });

  it('Now still asks for a nickname, a live photo, good standing and no open MINOR report', () => {
    expect(forNow({ profile: profile(null) })?.getStatus()).toBe(403);
    expect(forNow({ livePublicPhoto: false })?.message).toBe(
      'You need a live photo on your profile to use Now',
    );
    expect(forNow({ openMinorReport: true })?.getStatus()).toBe(403);
    expect(forNow({ sharedSuspension: true })?.getStatus()).toBe(403);
    expect(forNow({ active: false })?.getStatus()).toBe(403);
  });
});

describe('emails of Swipe for instant publishing', () => {
  const NOTICES = ['match', 'loved', 'unread'] as const;

  it('has no email for a photo going live and none that promises a review', () => {
    for (const locale of ['en', 'es'] as const) {
      for (const notice of NOTICES) {
        const mail = swipeNoticeEmail(
          'a@b.c',
          locale,
          notice,
          null,
          'https://swipe.x',
          'https://x',
        );
        expect(`${mail.subject} ${mail.text}`).not.toMatch(
          /before they go live|antes de publicarlas|is live|ya está publicada/i,
        );
      }
    }
    // The copy of a notice that no longer exists is gone: asking for it fails, it never sends a stale text.
    // A removed photo is a moderation notice now (DSA), never this email.
    for (const dead of [
      'photo-live',
      'photo-rejected',
      'verification-approved',
      'verification-rejected',
    ]) {
      expect(() => swipeNoticeEmail('a@b.c', 'en', dead as never, null, 'u', 'u')).toThrow(
        /reading/,
      );
    }
  });
});

describe('the migration for instant publishing', () => {
  const sql = readFileSync(
    join(
      import.meta.dirname,
      '../../../prisma/migrations/20261201180000_swipe_photos_at_once/migration.sql',
    ),
    'utf8',
  );

  it('changes no row: only the default and two nullable columns', () => {
    const statements = sql.replace(/^--.*$/gm, '');
    expect(statements).not.toMatch(/\b(UPDATE|INSERT|DELETE)\b/i);
    expect(statements).toMatch(/ALTER COLUMN "status" SET DEFAULT 'LIVE'/);
    expect(statements).toMatch(/ADD COLUMN\s+"uploads_since" TIMESTAMPTZ\(3\)/);
    expect(statements).toMatch(/ADD COLUMN\s+"uploads_today" INTEGER/);
    expect(statements).not.toMatch(/NOT NULL/);
  });
});
