import { createHmac } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { MailService } from '../mail/mail.service.js';
import type { VideochatRepository } from './videochat.repository.js';
import {
  ageOn,
  settingsSchema,
  suspensionEnd,
  VIDEOCHAT_TERMS_VERSION,
} from './videochat.schemas.js';
import { isSuspended, TICKET_TTL_MS, VideochatService } from './videochat.service.js';
import type { AccountProfileService } from '../auth/account-profile.service.js';
import type { AdultAdminService } from '../adult/adult-admin.service.js';
import type { AdultSafetyService } from '../adult/adult-safety.service.js';
import type { AdultVerificationService } from '../adult/adult-verification.service.js';

/** The shared safety (architecture 4.16): no shared suspension, no verification. */
const adultSafety = {
  sharedState: vi.fn().mockResolvedValue(null),
  checkEntry: vi.fn().mockResolvedValue(undefined),
  reapply: vi.fn().mockResolvedValue(undefined),
} as unknown as AdultSafetyService;
const adultVerification = {
  view: vi.fn().mockResolvedValue({ status: 'NONE', note: null }),
} as unknown as AdultVerificationService;

const ENTRY = { username: 'ada_88', birthYear: 1990, gender: 'WOMAN', country: 'ES' };

function accountsMock() {
  return {
    forEntry: vi.fn().mockResolvedValue(ENTRY),
    saveShared: vi.fn().mockResolvedValue(undefined),
    profile: vi.fn().mockResolvedValue({ username: 'ada_88' }),
  };
}

function service(
  profile: object | null = { termsVersion: VIDEOCHAT_TERMS_VERSION, suspendedAt: null },
  turn = { urls: ['stun:turn.test:3478', 'turn:turn.test:3478?transport=udp'], secret: 's3cret' },
) {
  const repository = {
    findProfile: vi.fn().mockResolvedValue(profile),
    saveOnboarding: vi.fn().mockResolvedValue(undefined),
    findUser: vi.fn().mockResolvedValue({ email: 'ada@example.com' }),
    latestSuspension: vi.fn().mockResolvedValue(null),
    saveSettings: vi.fn().mockResolvedValue({ seeking: [], interests: [], nickname: 'ada_88' }),
  } as unknown as VideochatRepository;
  const accounts = accountsMock();
  const config = { turn, videochatAgeVerificationRequired: false } as unknown as AppConfigService;
  return {
    svc: new VideochatService(
      repository,
      config,
      {} as MailService,
      {} as ActivityService,
      accounts as unknown as AccountProfileService,
      adultSafety,
      adultVerification,
      {} as AdultAdminService,
    ),
    repository,
    accounts,
  };
}

describe('ageOn', () => {
  it('counts whole years, the birthday included', () => {
    const today = new Date('2026-11-07T12:00:00Z');
    expect(ageOn('2008-11-07', today)).toBe(18);
    expect(ageOn('2008-11-08', today)).toBe(17);
    expect(ageOn('2008-12-01', today)).toBe(17);
    expect(ageOn('1990-01-31', today)).toBe(36);
  });
});

describe('VideochatService', () => {
  it('enters with what the account holds and asks for no age', async () => {
    const { svc, repository } = service(null);
    await svc.onboard(
      'u1',
      { acceptTerms: true, consentSpecialData: true, termsVersion: VIDEOCHAT_TERMS_VERSION },
      new Date('2026-11-07T00:00:00Z'),
    );
    expect(repository.saveOnboarding).toHaveBeenCalledWith(
      'u1',
      VIDEOCHAT_TERMS_VERSION,
      new Date('2026-11-07T00:00:00Z'),
      ENTRY,
    );
  });

  it('answers 409 and stores nothing when the account is incomplete', async () => {
    const { svc, repository, accounts } = service(null);
    accounts.forEntry.mockRejectedValue(new ConflictException());
    await expect(
      svc.onboard('u1', {
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(repository.saveOnboarding).not.toHaveBeenCalled();
  });

  it('refuses an outdated version of the rules', async () => {
    const { svc } = service(null);
    await expect(
      svc.onboard('u1', {
        acceptTerms: true,
        consentSpecialData: true,
        termsVersion: 'old',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  describe('saving the settings', () => {
    const base = {
      seeking: [],
      language: null,
      sameCountryOnly: false,
      sameLanguageOnly: false,
      interests: [],
    };

    it('leaves gender and country alone when they are omitted, clears them with null', async () => {
      const { svc, accounts } = service();
      await svc.saveSettings('u1', { ...base });
      expect(accounts.saveShared).toHaveBeenLastCalledWith('u1', {
        gender: undefined,
        country: undefined,
      });
      await svc.saveSettings('u1', { ...base, gender: null, country: null });
      expect(accounts.saveShared).toHaveBeenLastCalledWith('u1', { gender: null, country: null });
    });

    it("shows the account's username, whatever name the form sends, or hides it with null", async () => {
      const { svc, repository } = service();
      await svc.saveSettings('u1', { ...base, nickname: 'something_else' });
      expect(repository.saveSettings).toHaveBeenLastCalledWith(
        'u1',
        expect.objectContaining({ nickname: 'ada_88' }),
      );
      await svc.saveSettings('u1', { ...base, nickname: null });
      expect(repository.saveSettings).toHaveBeenLastCalledWith(
        'u1',
        expect.objectContaining({ nickname: null }),
      );
      await svc.saveSettings('u1', { ...base });
      expect(repository.saveSettings).toHaveBeenLastCalledWith(
        'u1',
        expect.objectContaining({ nickname: undefined }),
      );
    });
  });

  it('issues single-use tickets that expire', async () => {
    const { svc } = service();
    const now = 1_000_000;
    const first = await svc.issueTicket('u1', now);
    expect(svc.redeemTicket(first.ticket, now + 1)).toBe('u1');
    expect(svc.redeemTicket(first.ticket, now + 2)).toBeUndefined();
    const second = await svc.issueTicket('u1', now);
    expect(svc.redeemTicket(second.ticket, now + TICKET_TTL_MS + 1)).toBeUndefined();
  });

  it('gives no ticket to a suspended or not onboarded account', async () => {
    await expect(
      service({ termsVersion: VIDEOCHAT_TERMS_VERSION, suspendedAt: new Date() }).svc.issueTicket(
        'u1',
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(service(null).svc.issueTicket('u1')).rejects.toMatchObject({ status: 409 });
  });

  it('asks for a verified age only when that is switched on', async () => {
    const repository = {
      findProfile: vi
        .fn()
        .mockResolvedValue({ termsVersion: VIDEOCHAT_TERMS_VERSION, suspendedAt: null }),
    } as unknown as VideochatRepository;
    const strict = new VideochatService(
      repository,
      { turn: { urls: [] }, videochatAgeVerificationRequired: true } as unknown as AppConfigService,
      {} as MailService,
      {} as ActivityService,
      accountsMock() as unknown as AccountProfileService,
      adultSafety,
      adultVerification,
      {} as AdultAdminService,
    );
    expect(await strict.status('u1')).toMatchObject({ onboarded: true, allowed: false });
    await expect(strict.issueTicket('u1')).rejects.toMatchObject({ status: 403 });
  });

  it('signs TURN credentials the way coturn checks them', () => {
    const { svc } = service();
    const [stun, turn] = svc.iceServers('u1', 1_000_000);
    expect(stun).toEqual({ urls: ['stun:turn.test:3478'] });
    expect(turn?.urls).toEqual(['turn:turn.test:3478?transport=udp']);
    expect(turn?.username).toBe(`${1_000 + 12 * 3600}:u1`);
    expect(turn?.credential).toBe(
      createHmac('sha1', 's3cret')
        .update(turn?.username ?? '')
        .digest('base64'),
    );
  });

  it('gives no TURN server without the secret', () => {
    const { svc } = service(undefined, {
      urls: ['turn:turn.test:3478'],
      secret: undefined as never,
    });
    expect(svc.iceServers('u1')).toEqual([]);
  });
});

describe('suspensions', () => {
  const now = new Date('2026-11-07T12:00:00Z');

  it('ends timed suspensions by themselves', () => {
    expect(isSuspended(null, now)).toBe(false);
    expect(isSuspended({ suspendedAt: now, suspendedUntil: null }, now)).toBe(true);
    const later = new Date(now.getTime() + 1000);
    const earlier = new Date(now.getTime() - 1000);
    expect(isSuspended({ suspendedAt: earlier, suspendedUntil: later }, now)).toBe(true);
    expect(isSuspended({ suspendedAt: earlier, suspendedUntil: earlier }, now)).toBe(false);
  });

  it('turns a duration into an end date', () => {
    expect(suspensionEnd('24h', now)?.toISOString()).toBe('2026-11-08T12:00:00.000Z');
    expect(suspensionEnd('7d', now)?.toISOString()).toBe('2026-11-14T12:00:00.000Z');
    expect(suspensionEnd('permanent', now)).toBeNull();
  });
});

describe('settingsSchema', () => {
  const base = {
    nickname: 'Ada_88',
    gender: 'WOMAN',
    seeking: ['MAN', 'MAN'],
    country: 'ES',
    language: 'es',
    sameCountryOnly: false,
    sameLanguageOnly: true,
  };

  it('accepts a profile and drops repeated choices', () => {
    expect(settingsSchema.parse(base).seeking).toEqual(['MAN']);
    expect(settingsSchema.parse({ ...base, nickname: null, gender: null }).nickname).toBeNull();
  });

  it('refuses overlong nicknames, odd countries and languages', () => {
    // The nickname is the account's username: UsernameService checks it where it is set.
    expect(settingsSchema.safeParse({ ...base, nickname: 'x'.repeat(41) }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...base, country: 'es' }).success).toBe(false);
    expect(settingsSchema.safeParse({ ...base, language: 'spa' }).success).toBe(false);
  });
});
