import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { swipeNoticeEmail } from './swipe-emails.js';
import { FLASH_PUBLISHING, NOW_PUBLISHING, publishingProblem } from './swipe-flash.service.js';
import type { AuthorState } from './swipe-flash.repository.js';
import { REFUSED_PENDING_REASON } from './swipe-photo.rules.js';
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

describe('publishingProblem: the rule is a parameter (decision 37)', () => {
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

const refusedMail = (locale: 'en' | 'es') =>
  swipeNoticeEmail('a@b.c', locale, 'photo-rejected', REFUSED_PENDING_REASON, 'u', 'u').text;

describe('emails of Swipe after decision 37', () => {
  const NOTICES = ['photo-rejected', 'match', 'loved', 'unread'] as const;

  it('the removed photo says it was removed, in English and Spanish, and never that it was reviewed first', () => {
    const en = swipeNoticeEmail(
      'a@b.c',
      'en',
      'photo-rejected',
      'Not allowed',
      'https://swipe.x',
      'https://x',
    );
    const es = swipeNoticeEmail(
      'a@b.c',
      'es',
      'photo-rejected',
      'No permitido',
      'https://swipe.x',
      'https://x',
    );
    expect(en.text).toContain('We removed one of your photos');
    expect(en.text).not.toMatch(/reviewed|didn't publish/i);
    expect(es.text).toContain('Hemos retirado una de tus fotos');
    expect(es.text).not.toMatch(/revisado|no la hemos publicado/i);
  });

  it("says the machine's own reason in the person's language", () => {
    expect(refusedMail('en')).toContain(REFUSED_PENDING_REASON);
    expect(refusedMail('es')).not.toContain(REFUSED_PENDING_REASON);
    expect(refusedMail('es')).toContain('Esta imagen se retiró de Swipe');
  });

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
    for (const dead of ['photo-live', 'verification-approved', 'verification-rejected']) {
      expect(() => swipeNoticeEmail('a@b.c', 'en', dead as never, null, 'u', 'u')).toThrow(
        /reading/,
      );
    }
  });
});

describe('the migration of decision 37', () => {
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
