import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityService } from '../activity/activity.service.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { Session, User } from '../../generated/prisma/client.js';
import type { AuthRepository, SessionWithUser } from './auth.repository.js';
import {
  AuthService,
  hashRefreshToken,
  REFRESH_REPLAY_MS,
  toAuthUser,
  type AuthTokens,
} from './auth.service.js';
import { totpCode } from './totp.js';
import type { MailService } from '../mail/mail.service.js';
import type { PasswordBreachService } from './password-breach.service.js';
import type { PasswordService } from './password.service.js';
import type { UsernameService } from './username.service.js';

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: '7d3c3c1e-3c9b-4a43-9a43-2f0f2f8f1a01',
    email: 'ada@neoqlick.com',
    passwordHash: '$argon2id$stub',
    name: 'Ada',
    role: 'ADMIN',
    locale: 'EN',
    isActive: true,
    totpSecret: null,
    totpEnabledAt: null,
    totpLastStep: null,
    totpRecoveryHashes: [],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as User;
}

function makeSession(user: User, overrides: Partial<Session> = {}): SessionWithUser {
  return {
    id: 'a1a1a1a1-0000-4000-8000-000000000001',
    userId: user.id,
    tokenHash: hashRefreshToken('old-token'),
    familyId: 'f0f0f0f0-0000-4000-8000-000000000001',
    expiresAt: new Date(Date.now() + 86_400_000),
    revokedAt: null,
    replacedById: null,
    userAgent: null,
    ip: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
    user,
  } as SessionWithUser;
}

const NOW = new Date('2026-11-30T12:00:00Z');

describe('AuthService', () => {
  let repository: {
    findUserByEmail: ReturnType<typeof vi.fn>;
    createSignupToken: ReturnType<typeof vi.fn>;
    findUserById: ReturnType<typeof vi.fn>;
    createSession: ReturnType<typeof vi.fn>;
    findSessionByTokenHash: ReturnType<typeof vi.fn>;
    findLiveFamily: ReturnType<typeof vi.fn>;
    rotateSession: ReturnType<typeof vi.fn>;
    revokeFamily: ReturnType<typeof vi.fn>;
    changePassword: ReturnType<typeof vi.fn>;
    replacePasswordResetToken: ReturnType<typeof vi.fn>;
    resetPassword: ReturnType<typeof vi.fn>;
    setPendingTotp: ReturnType<typeof vi.fn>;
    enableTotp: ReturnType<typeof vi.fn>;
    disableTotp: ReturnType<typeof vi.fn>;
    useTotpStep: ReturnType<typeof vi.fn>;
    useRecoveryCode: ReturnType<typeof vi.fn>;
    listActiveSessions: ReturnType<typeof vi.fn>;
    revokeUserFamily: ReturnType<typeof vi.fn>;
    revokeOtherFamilies: ReturnType<typeof vi.fn>;
    listSessionUserAgents: ReturnType<typeof vi.fn>;
  };
  let passwords: {
    hash: ReturnType<typeof vi.fn>;
    verify: ReturnType<typeof vi.fn>;
    verifyDummy: ReturnType<typeof vi.fn>;
  };
  let jwt: { signAsync: ReturnType<typeof vi.fn>; verifyAsync: ReturnType<typeof vi.fn> };
  let mail: { send: ReturnType<typeof vi.fn> };
  let breaches: { assertNotBreached: ReturnType<typeof vi.fn> };
  let usernames: { problem: ReturnType<typeof vi.fn> };
  let service: AuthService;

  beforeEach(() => {
    repository = {
      findUserByEmail: vi.fn(),
      createSignupToken: vi.fn().mockResolvedValue(undefined),
      findUserById: vi.fn(),
      createSession: vi.fn().mockResolvedValue(undefined),
      findSessionByTokenHash: vi.fn(),
      findLiveFamily: vi.fn(),
      rotateSession: vi.fn().mockResolvedValue(true),
      revokeFamily: vi.fn().mockResolvedValue(undefined),
      changePassword: vi.fn().mockResolvedValue(undefined),
      replacePasswordResetToken: vi.fn().mockResolvedValue(undefined),
      resetPassword: vi.fn().mockResolvedValue(true),
      setPendingTotp: vi.fn().mockResolvedValue(undefined),
      enableTotp: vi.fn().mockResolvedValue(undefined),
      disableTotp: vi.fn().mockResolvedValue(undefined),
      useTotpStep: vi.fn().mockResolvedValue(true),
      useRecoveryCode: vi.fn().mockResolvedValue(true),
      listActiveSessions: vi.fn().mockResolvedValue([]),
      revokeUserFamily: vi.fn().mockResolvedValue(true),
      revokeOtherFamilies: vi.fn().mockResolvedValue(undefined),
      listSessionUserAgents: vi.fn().mockResolvedValue([]),
    };
    passwords = {
      hash: vi.fn(),
      verify: vi.fn(),
      verifyDummy: vi.fn().mockResolvedValue(undefined),
    };
    jwt = {
      signAsync: vi.fn().mockResolvedValue('signed.jwt.token'),
      verifyAsync: vi.fn(),
    };
    mail = { send: vi.fn().mockResolvedValue(undefined) };
    breaches = { assertNotBreached: vi.fn().mockResolvedValue(undefined) };
    usernames = { problem: vi.fn().mockResolvedValue(null) };
    const config = {
      jwtAccessTtl: 900,
      refreshTokenTtlDays: 30,
      siteUrl: 'https://neoqlick.com',
      accountUrl: 'https://account.neoqlick.com',
      jwtAccessSecret: 'unit-test-secret-unit-test-secret-1234',
      termsVersion: '2026-11-17.1',
    } as unknown as AppConfigService;

    service = new AuthService(
      repository as unknown as AuthRepository,
      passwords as unknown as PasswordService,
      jwt as unknown as JwtService,
      config,
      mail as unknown as MailService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as ActivityService,
      breaches as unknown as PasswordBreachService,
      usernames as unknown as UsernameService,
    );
  });

  describe('login', () => {
    it('returns tokens and creates a session for valid credentials', async () => {
      const user = makeUser();
      repository.findUserByEmail.mockResolvedValue(user);
      passwords.verify.mockResolvedValue(true);

      const result = (await service.login('  ADA@neoqlick.com ', 'correct horse')) as AuthTokens;

      expect(repository.findUserByEmail).toHaveBeenCalledWith('ada@neoqlick.com');
      expect(result.accessToken).toBe('signed.jwt.token');
      expect(result.expiresIn).toBe(900);
      expect(result.refreshToken).toMatch(/^[\w-]{64}$/);
      expect(result.user).toEqual({
        id: user.id,
        email: user.email,
        name: 'Ada',
        role: 'ADMIN',
      });
      expect(repository.createSession).toHaveBeenCalledTimes(1);
      const session = repository.createSession.mock.calls[0]?.[0] as {
        tokenHash: string;
        familyId: string;
      };
      expect(jwt.signAsync).toHaveBeenCalledWith({
        sub: user.id,
        email: user.email,
        name: 'Ada',
        role: 'ADMIN',
        sid: session.familyId,
      });
      expect(session.tokenHash).toBe(hashRefreshToken(result.refreshToken));
      expect(session.tokenHash).not.toBe(result.refreshToken);
    });

    it('rejects a wrong password', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(false);

      await expect(service.login('ada@neoqlick.com', 'nope')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(repository.createSession).not.toHaveBeenCalled();
    });

    it('still runs a dummy verify when the email does not exist', async () => {
      repository.findUserByEmail.mockResolvedValue(null);

      await expect(service.login('ghost@neoqlick.com', 'whatever')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(passwords.verifyDummy).toHaveBeenCalledWith('whatever');
    });

    it('rejects an inactive user even with the right password', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser({ isActive: false }));
      passwords.verify.mockResolvedValue(true);

      await expect(service.login('ada@neoqlick.com', 'correct horse')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(repository.createSession).not.toHaveBeenCalled();
    });
  });

  describe('new-device sign-in email', () => {
    const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
    const SAFARI_IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

    beforeEach(() => {
      passwords.verify.mockResolvedValue(true);
    });

    it('emails the account when the browser and system are new to it', async () => {
      const user = makeUser({ role: 'CLIENT', locale: 'ES' });
      repository.findUserByEmail.mockResolvedValue(user);
      repository.listSessionUserAgents.mockResolvedValue([FIREFOX_LINUX, null]);

      await service.login(user.email, 'correct horse', {
        userAgent: SAFARI_IPHONE,
        ip: '203.0.113.7',
      });

      expect(repository.listSessionUserAgents).toHaveBeenCalledWith(user.id);
      // Checked before the new session is stored, so it can't match itself.
      expect(repository.listSessionUserAgents.mock.invocationCallOrder[0]).toBeLessThan(
        repository.createSession.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mail.send).toHaveBeenCalledTimes(1);
      const message = mail.send.mock.calls[0]?.[0] as { to: string; subject: string; text: string };
      expect(message.to).toBe(user.email);
      expect(message.subject).toBe('Nuevo inicio de sesión en tu cuenta — Neoqlick');
      expect(message.text).toContain('Safari en iOS');
      expect(message.text).toContain('203.0.113.7');
      expect(message.text).toContain('https://account.neoqlick.com/es/security');
      expect(message.text).toContain('https://account.neoqlick.com/es/forgot-password');
    });

    it('links admins to the account site too', async () => {
      const user = makeUser({ role: 'ADMIN' });
      repository.findUserByEmail.mockResolvedValue(user);

      await service.login(user.email, 'correct horse', {
        userAgent: FIREFOX_LINUX,
        ip: null,
      });

      const message = mail.send.mock.calls[0]?.[0] as { subject: string; text: string };
      expect(message.subject).toBe('New sign-in to your account — Neoqlick');
      expect(message.text).toContain('Firefox on Linux');
      expect(message.text).toContain('https://account.neoqlick.com/en/security');
    });

    it('stays quiet for a browser and system the account already uses, whatever the version', async () => {
      const user = makeUser();
      repository.findUserByEmail.mockResolvedValue(user);
      repository.listSessionUserAgents.mockResolvedValue([FIREFOX_LINUX.replaceAll('140', '139')]);

      await service.login(user.email, 'correct horse', { userAgent: FIREFOX_LINUX });

      expect(mail.send).not.toHaveBeenCalled();
    });

    it('stays quiet when neither the browser nor the system can be told', async () => {
      const user = makeUser();
      repository.findUserByEmail.mockResolvedValue(user);

      await service.login(user.email, 'correct horse', { userAgent: 'curl/8.7.1' });
      await service.login(user.email, 'correct horse');

      expect(repository.listSessionUserAgents).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('still signs in when the check or the email fails', async () => {
      const user = makeUser();
      repository.findUserByEmail.mockResolvedValue(user);
      repository.listSessionUserAgents.mockRejectedValueOnce(new Error('database down'));

      const first = (await service.login(user.email, 'correct horse', {
        userAgent: FIREFOX_LINUX,
      })) as AuthTokens;
      expect(first.accessToken).toBe('signed.jwt.token');
      expect(mail.send).not.toHaveBeenCalled();

      mail.send.mockRejectedValueOnce(new Error('SMTP down'));
      const second = (await service.login(user.email, 'correct horse', {
        userAgent: FIREFOX_LINUX,
      })) as AuthTokens;
      expect(second.accessToken).toBe('signed.jwt.token');
      expect(mail.send).toHaveBeenCalledTimes(1);
    });
  });

  /** The old token after its rotation `age` ms ago, and the replacement it was given. */
  async function rotated(age: number, next: Partial<Session> = {}) {
    const user = makeUser();
    const session = makeSession(user);
    repository.findSessionByTokenHash.mockResolvedValue(session);
    const first = await service.refresh('old-token');
    const [, created] = repository.rotateSession.mock.calls[0] as [string, Partial<Session>];
    const old = makeSession(user, {
      revokedAt: new Date(Date.now() - age),
      replacedById: created.id!,
    });
    const replacement = makeSession(user, { ...created, ...next });
    repository.findSessionByTokenHash.mockImplementation((hash: string) =>
      Promise.resolve([old, replacement].find((row) => row.tokenHash === hash) ?? null),
    );
    return { first, session, old, replacement };
  }

  describe('refresh', () => {
    it('rotates the refresh token within the same family', async () => {
      const user = makeUser();
      const session = makeSession(user);
      repository.findSessionByTokenHash.mockResolvedValue(session);

      const result = await service.refresh('old-token');

      expect(repository.findSessionByTokenHash).toHaveBeenCalledWith(hashRefreshToken('old-token'));
      expect(result.refreshToken).not.toBe('old-token');
      expect(repository.rotateSession).toHaveBeenCalledTimes(1);
      const [oldId, next] = repository.rotateSession.mock.calls[0] as [
        string,
        { familyId: string; tokenHash: string; userId: string },
      ];
      expect(oldId).toBe(session.id);
      expect(next.familyId).toBe(session.familyId);
      expect(next.userId).toBe(user.id);
      expect(next.tokenHash).toBe(hashRefreshToken(result.refreshToken));
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it('gives a second refresh with the same token the same replacement', async () => {
      const { first } = await rotated(5_000);
      const second = await service.refresh('old-token');
      expect(second.refreshToken).toBe(first.refreshToken);
      expect(repository.rotateSession).toHaveBeenCalledTimes(1);
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it('revokes the whole family when another device brings the old token back', async () => {
      const { session } = await rotated(5_000, {
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
      });
      await expect(service.refresh('old-token', { userAgent: 'curl/8.5.0' })).rejects.toThrow(
        'reuse',
      );
      expect(repository.revokeFamily).toHaveBeenCalledWith(session.familyId);
    });

    it('gives the loser of a race the replacement of the winner', async () => {
      const { first, session, old, replacement } = await rotated(0);
      repository.rotateSession.mockResolvedValue(false);
      repository.findSessionByTokenHash
        .mockReset()
        .mockResolvedValueOnce(session)
        .mockResolvedValueOnce(old)
        .mockResolvedValueOnce(replacement);
      expect((await service.refresh('old-token')).refreshToken).toBe(first.refreshToken);
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it('refuses without calling it a theft when a sign-out won the race', async () => {
      const session = makeSession(makeUser());
      repository.rotateSession.mockResolvedValue(false);
      repository.findSessionByTokenHash
        .mockResolvedValueOnce(session)
        .mockResolvedValueOnce({ ...session, revokedAt: new Date() });
      await expect(service.refresh('old-token')).rejects.toThrow('Session ended');
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it('refuses the old token once its replacement was signed out', async () => {
      await rotated(5_000, { revokedAt: new Date() });
      await expect(service.refresh('old-token')).rejects.toThrow('Session ended');
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it.each([
      ['a minute later', REFRESH_REPLAY_MS, {}],
      [
        'once its replacement was used',
        5_000,
        { revokedAt: new Date(), replacedById: 'a1a1a1a1-0000-4000-8000-000000000003' },
      ],
    ])('revokes the whole family when the old token comes back %s', async (_when, age, next) => {
      const { session } = await rotated(age, next);
      await expect(service.refresh('old-token')).rejects.toThrow('reuse');
      expect(repository.revokeFamily).toHaveBeenCalledWith(session.familyId);
    });

    it('revokes the whole family when the replacement is not the one it was given', async () => {
      const session = makeSession(makeUser(), {
        revokedAt: new Date(),
        replacedById: 'a1a1a1a1-0000-4000-8000-000000000002',
      });
      repository.findSessionByTokenHash.mockResolvedValue(session);

      await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(repository.revokeFamily).toHaveBeenCalledWith(session.familyId);
      expect(repository.rotateSession).not.toHaveBeenCalled();
    });

    it('rejects a signed-out session without treating it as theft', async () => {
      const session = makeSession(makeUser(), { revokedAt: new Date(), replacedById: null });
      repository.findSessionByTokenHash.mockResolvedValue(session);

      await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(repository.revokeFamily).not.toHaveBeenCalled();
    });

    it('keeps the family id in the new access token', async () => {
      const session = makeSession(makeUser());
      repository.findSessionByTokenHash.mockResolvedValue(session);

      await service.refresh('old-token');
      expect(jwt.signAsync).toHaveBeenCalledWith(
        expect.objectContaining({ sid: session.familyId }),
      );
    });

    it('rejects an unknown refresh token', async () => {
      repository.findSessionByTokenHash.mockResolvedValue(null);
      await expect(service.refresh('unknown')).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects an expired refresh token', async () => {
      const session = makeSession(makeUser(), { expiresAt: new Date(Date.now() - 1000) });
      repository.findSessionByTokenHash.mockResolvedValue(session);
      await expect(service.refresh('old-token')).rejects.toBeInstanceOf(UnauthorizedException);
      expect(repository.rotateSession).not.toHaveBeenCalled();
    });
  });

  describe('me', () => {
    it('carries the language of the account, all six as stored', async () => {
      for (const [stored, expected] of [
        ['EN', 'en'],
        ['ES', 'es'],
        ['FR', 'fr'],
        ['DE', 'de'],
        ['IT', 'it'],
        ['PT', 'pt'],
      ] as const) {
        repository.findUserById.mockResolvedValue(makeUser({ locale: stored }));
        const me = await service.me('7d3c3c1e-3c9b-4a43-9a43-2f0f2f8f1a01');
        expect(`${stored}:${me.locale}`).toBe(`${stored}:${expected}`);
        expect(me).toMatchObject({ id: expect.any(String), email: 'ada@neoqlick.com' });
      }
    });

    it('is refused for an account that is gone or disabled', async () => {
      repository.findUserById.mockResolvedValue(null);
      await expect(service.me('x')).rejects.toBeInstanceOf(UnauthorizedException);
      repository.findUserById.mockResolvedValue(makeUser({ isActive: false }));
      await expect(service.me('x')).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('rejects a token whose session family was revoked or belongs to another user', async () => {
      const user = makeUser();
      repository.findUserById.mockResolvedValue(user);
      repository.findLiveFamily.mockResolvedValue(null);
      await expect(service.me(user.id, 'fam-revoked')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );

      repository.findLiveFamily.mockResolvedValue({
        familyId: 'fam-other',
        userId: 'other-user',
      });
      await expect(service.me(user.id, 'fam-other')).rejects.toBeInstanceOf(UnauthorizedException);

      repository.findLiveFamily.mockResolvedValue({
        familyId: 'fam-live',
        userId: user.id,
      });
      const me = await service.me(user.id, 'fam-live');
      expect(me.id).toBe(user.id);
    });
  });

  describe('logout', () => {
    it('ends the parent account session and all SSO app sessions of this browser when called from an app', async () => {
      const user = makeUser();
      repository.findSessionByTokenHash.mockResolvedValue(
        makeSession(user, { familyId: 'fam-swipe', parentFamilyId: 'fam-account' }),
      );

      await service.logout('app-refresh-token');

      expect(repository.findSessionByTokenHash).toHaveBeenCalledWith(
        hashRefreshToken('app-refresh-token'),
      );
      expect(repository.revokeUserFamily).toHaveBeenCalledWith(user.id, 'fam-account');
    });

    it('ends the account session and its SSO children when called from the account host or standalone', async () => {
      const user = makeUser();
      repository.findSessionByTokenHash.mockResolvedValue(
        makeSession(user, { familyId: 'fam-account', parentFamilyId: null }),
      );

      await service.logout('account-refresh-token');

      expect(repository.revokeUserFamily).toHaveBeenCalledWith(user.id, 'fam-account');
    });

    it('does nothing for an unknown refresh token', async () => {
      repository.findSessionByTokenHash.mockResolvedValue(null);
      await service.logout('unknown');
      expect(repository.revokeUserFamily).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('stores the new hash and keeps only the calling session', async () => {
      const user = makeUser();
      repository.findUserById.mockResolvedValue(user);
      passwords.verify.mockResolvedValue(true);
      passwords.hash.mockResolvedValue('$argon2id$new');

      await service.changePassword(user.id, 'old password 123', 'new password 456', 'my-token');

      expect(passwords.verify).toHaveBeenCalledWith(user.passwordHash, 'old password 123');
      expect(repository.changePassword).toHaveBeenCalledWith(
        user.id,
        '$argon2id$new',
        hashRefreshToken('my-token'),
      );
    });

    it('rejects a wrong current password without changing anything', async () => {
      repository.findUserById.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(false);

      await expect(
        service.changePassword('id', 'wrong', 'new password 456', 'my-token'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repository.changePassword).not.toHaveBeenCalled();
    });

    it('rejects reusing the current password', async () => {
      repository.findUserById.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(true);

      await expect(
        service.changePassword('id', 'same password 123', 'same password 123', 'my-token'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repository.changePassword).not.toHaveBeenCalled();
    });

    it('refuses a password found in a data breach without changing anything', async () => {
      repository.findUserById.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(true);
      breaches.assertNotBreached.mockRejectedValue(new BadRequestException());

      await expect(
        service.changePassword('id', 'old password 123', 'password1234', 'my-token'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(breaches.assertNotBreached).toHaveBeenCalledWith('password1234', 'newPassword');
      expect(repository.changePassword).not.toHaveBeenCalled();
    });

    it('rejects a disabled account', async () => {
      repository.findUserById.mockResolvedValue(makeUser({ isActive: false }));

      await expect(
        service.changePassword('id', 'old password 123', 'new password 456', 'my-token'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('requestPasswordReset', () => {
    it('stores only the hash of the token and emails the link in the requested language', async () => {
      const user = makeUser();
      repository.findUserByEmail.mockResolvedValue(user);

      await service.requestPasswordReset(' ADA@neoqlick.com ', 'es');

      expect(repository.findUserByEmail).toHaveBeenCalledWith('ada@neoqlick.com');
      const [userId, tokenHash, expiresAt] = repository.replacePasswordResetToken.mock.calls[0] as [
        string,
        string,
        Date,
      ];
      expect(userId).toBe(user.id);
      expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 59 * 60_000);

      const message = mail.send.mock.calls[0]?.[0] as { to: string; subject: string; text: string };
      expect(message.to).toBe(user.email);
      expect(message.subject).toContain('Restablece');
      const token = /https:\/\/account\.neoqlick\.com\/es\/reset-password\?token=([\w-]+)/.exec(
        message.text,
      )?.[1];
      expect(token).toBeDefined();
      expect(hashRefreshToken(token as string)).toBe(tokenHash);
      expect(message.text).not.toContain(tokenHash);
    });

    it('does nothing, silently, for an unknown or disabled account', async () => {
      repository.findUserByEmail.mockResolvedValue(null);
      await expect(service.requestPasswordReset('nobody@x.com', 'en')).resolves.toBeUndefined();

      repository.findUserByEmail.mockResolvedValue(makeUser({ isActive: false }));
      await expect(service.requestPasswordReset('ada@neoqlick.com', 'en')).resolves.toBeUndefined();

      expect(repository.replacePasswordResetToken).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('still succeeds when the email cannot be sent', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());
      mail.send.mockRejectedValue(new Error('smtp down'));

      await expect(service.requestPasswordReset('ada@neoqlick.com', 'en')).resolves.toBeUndefined();
    });
  });

  describe('confirmPasswordReset', () => {
    it('spends the token by its hash', async () => {
      passwords.hash.mockResolvedValue('$argon2id$new');

      await service.confirmPasswordReset('emailed-token', 'new password 456');

      const [tokenHash, hashPassword] = repository.resetPassword.mock.calls[0] as [
        string,
        () => Promise<string>,
      ];
      expect(tokenHash).toBe(hashRefreshToken('emailed-token'));
      await expect(hashPassword()).resolves.toBe('$argon2id$new');
      expect(passwords.hash).toHaveBeenCalledWith('new password 456');
    });

    it('refuses a password found in a data breach before spending the token', async () => {
      breaches.assertNotBreached.mockRejectedValue(new BadRequestException());

      await expect(
        service.confirmPasswordReset('emailed-token', 'password1234'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(breaches.assertNotBreached).toHaveBeenCalledWith('password1234', 'newPassword');
      expect(repository.resetPassword).not.toHaveBeenCalled();
    });

    it('rejects a token that is unknown, used or expired', async () => {
      repository.resetPassword.mockResolvedValue(false);

      await expect(
        service.confirmPasswordReset('bad-token', 'new password 456'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('register', () => {
    it('refuses a password found in a data breach before looking the email up', async () => {
      breaches.assertNotBreached.mockRejectedValue(new BadRequestException());

      await expect(
        service.register(
          {
            username: 'ada_88',
            birthDate: '1990-06-15',
            email: 'ada@example.com',
            password: 'password1234',
            locale: 'en',
            acceptPrivacy: true,
            acceptTerms: true,
          },
          NOW,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(breaches.assertNotBreached).toHaveBeenCalledWith('password1234', 'password');
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });
  });

  describe('two-step verification', () => {
    /** Runs the setup through the service and returns the user as stored afterwards. */
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- uses the mocks of the enclosing beforeEach
    async function enrolledUser(): Promise<{
      user: User;
      secret: string;
      recoveryCodes: string[];
    }> {
      const pending = makeUser();
      repository.findUserById.mockResolvedValue(pending);
      const { secret, otpauthUrl } = await service.startTwoFactorSetup(pending.id);
      expect(otpauthUrl).toContain(`secret=${secret}`);
      const sealed = repository.setPendingTotp.mock.calls[0]?.[1] as string;
      expect(sealed).not.toContain(secret);

      repository.findUserById.mockResolvedValue({ ...pending, totpSecret: sealed });
      const step = Math.floor(Date.now() / 30_000);
      const { recoveryCodes } = await service.enableTwoFactor(pending.id, totpCode(secret, step));
      const hashes = repository.enableTotp.mock.calls[0]?.[2] as string[];
      return {
        user: {
          ...pending,
          totpSecret: sealed,
          totpEnabledAt: new Date(),
          totpLastStep: step - 5,
          totpRecoveryHashes: hashes,
        },
        secret,
        recoveryCodes,
      };
    }

    it('enables with a valid code and hands out ten recovery codes once', async () => {
      const { recoveryCodes } = await enrolledUser();
      expect(recoveryCodes).toHaveLength(10);
      expect(new Set(recoveryCodes).size).toBe(10);
      for (const code of recoveryCodes) expect(code).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
      const hashes = repository.enableTotp.mock.calls[0]?.[2] as string[];
      expect(hashes).not.toContain(recoveryCodes[0]);
    });

    it('rejects a wrong first code', async () => {
      const pending = makeUser();
      repository.findUserById.mockResolvedValue(pending);
      await service.startTwoFactorSetup(pending.id);
      const sealed = repository.setPendingTotp.mock.calls[0]?.[1] as string;
      repository.findUserById.mockResolvedValue({ ...pending, totpSecret: sealed });

      await expect(service.enableTwoFactor(pending.id, '000000')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(repository.enableTotp).not.toHaveBeenCalled();
    });

    it('answers a correct password with a challenge instead of tokens', async () => {
      const { user } = await enrolledUser();
      repository.findUserByEmail.mockResolvedValue(user);
      passwords.verify.mockResolvedValue(true);
      jwt.signAsync.mockResolvedValue('challenge.jwt');

      const result = await service.login(user.email, 'correct horse');

      expect(result).toEqual({ twoFactorRequired: true, challengeToken: 'challenge.jwt' });
      expect(repository.createSession).not.toHaveBeenCalled();
      const options = jwt.signAsync.mock.calls.at(-1)?.[1] as { secret: string; expiresIn: number };
      expect(options.expiresIn).toBe(300);
      expect(options.secret).not.toBe('unit-test-secret-unit-test-secret-1234');
    });

    it('finishes the sign-in with an authenticator code', async () => {
      const { user, secret } = await enrolledUser();
      repository.findUserById.mockResolvedValue(user);
      jwt.verifyAsync.mockResolvedValue({ sub: user.id, purpose: '2fa' });
      jwt.signAsync.mockResolvedValue('signed.jwt.token');

      const step = Math.floor(Date.now() / 30_000);
      const tokens = await service.verifyTwoFactor('challenge.jwt', totpCode(secret, step));

      expect(tokens.accessToken).toBe('signed.jwt.token');
      expect(repository.useTotpStep).toHaveBeenCalledWith(user.id, step);
      expect(repository.createSession).toHaveBeenCalledTimes(1);
    });

    it('emails about a new device once the code finishes the sign-in, not before', async () => {
      const { user, secret } = await enrolledUser();
      repository.findUserByEmail.mockResolvedValue(user);
      repository.findUserById.mockResolvedValue(user);
      passwords.verify.mockResolvedValue(true);
      const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';

      await service.login(user.email, 'correct horse', { userAgent: firefox });
      expect(mail.send).not.toHaveBeenCalled();

      jwt.verifyAsync.mockResolvedValue({ sub: user.id, purpose: '2fa' });
      const step = Math.floor(Date.now() / 30_000);
      await service.verifyTwoFactor('challenge.jwt', totpCode(secret, step), {
        userAgent: firefox,
      });
      expect(mail.send).toHaveBeenCalledTimes(1);
    });

    it('refuses a replayed code, a wrong code and a token for another purpose', async () => {
      const { user, secret } = await enrolledUser();
      repository.findUserById.mockResolvedValue(user);
      jwt.verifyAsync.mockResolvedValue({ sub: user.id, purpose: '2fa' });
      const code = totpCode(secret, Math.floor(Date.now() / 30_000));

      repository.useTotpStep.mockResolvedValue(false);
      await expect(service.verifyTwoFactor('c', code)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(service.verifyTwoFactor('c', '123456')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      jwt.verifyAsync.mockResolvedValue({ sub: user.id, role: 'ADMIN' });
      await expect(service.verifyTwoFactor('c', code)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(repository.createSession).not.toHaveBeenCalled();
    });

    it('accepts each recovery code once', async () => {
      const { user, recoveryCodes } = await enrolledUser();
      repository.findUserById.mockResolvedValue(user);
      jwt.verifyAsync.mockResolvedValue({ sub: user.id, purpose: '2fa' });

      await service.verifyTwoFactor('c', recoveryCodes[0]!.toUpperCase());

      const [, hash, remaining] = repository.useRecoveryCode.mock.calls[0] as [
        string,
        string,
        string[],
      ];
      expect(remaining).toHaveLength(9);
      expect(remaining).not.toContain(hash);
    });

    it('turns it off only with the password and a valid code', async () => {
      const { user, secret } = await enrolledUser();
      repository.findUserById.mockResolvedValue(user);
      const code = totpCode(secret, Math.floor(Date.now() / 30_000));

      passwords.verify.mockResolvedValue(false);
      await expect(service.disableTwoFactor(user.id, 'wrong', code)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      passwords.verify.mockResolvedValue(true);
      await expect(service.disableTwoFactor(user.id, 'right', '000000')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(repository.disableTotp).not.toHaveBeenCalled();

      await service.disableTwoFactor(user.id, 'right', code);
      expect(repository.disableTotp).toHaveBeenCalledWith(user.id);
    });
  });

  describe('sign-up and the account host', () => {
    const signup: Parameters<AuthService['register']>[0] = {
      username: 'ada_88',
      birthDate: '1990-06-15',
      email: 'Ada@Example.com',
      password: 'password1234',
      locale: 'es',
      acceptPrivacy: true,
      acceptTerms: true,
    };

    it('keeps the sign-up with the terms version and the app, and emails the account host link', async () => {
      repository.findUserByEmail.mockResolvedValue(null);
      passwords.hash.mockResolvedValue('$argon2id$new');

      await service.register({ ...signup, app: 'cruising' }, NOW);

      expect(repository.findUserByEmail).toHaveBeenCalledWith('ada@example.com');
      expect(repository.createSignupToken).toHaveBeenCalledWith(
        expect.objectContaining({
          termsVersion: '2026-11-17.1',
          email: 'ada@example.com',
          app: 'cruising',
          username: 'ada_88',
          name: 'ada_88',
        }),
      );
      const message = mail.send.mock.calls[0]?.[0] as { text: string };
      expect(message.text).toContain('https://account.neoqlick.com/es/register/confirm?token=');
      expect(message.text).toContain('&app=cruising');
    });

    it('keeps only the year of birth, never the date', async () => {
      repository.findUserByEmail.mockResolvedValue(null);
      passwords.hash.mockResolvedValue('$argon2id$new');

      await service.register(signup, NOW);

      expect(repository.createSignupToken).toHaveBeenCalledWith(
        expect.objectContaining({ birthYear: 1990 }),
      );
      expect(JSON.stringify(repository.createSignupToken.mock.calls)).not.toContain('06-15');
      expect(JSON.stringify(mail.send.mock.calls)).not.toContain('1990');
    });

    it('refuses under 18 with 403 before anything is stored, looked up or sent', async () => {
      // 18 tomorrow.
      await expect(
        service.register({ ...signup, birthDate: '2008-12-01' }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
      expect(repository.createSignupToken).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('admits someone who turns 18 today', async () => {
      repository.findUserByEmail.mockResolvedValue(null);
      passwords.hash.mockResolvedValue('$argon2id$new');
      await service.register({ ...signup, birthDate: '2008-11-30' }, NOW);
      expect(repository.createSignupToken).toHaveBeenCalledWith(
        expect.objectContaining({ birthYear: 2008 }),
      );
    });

    it('refuses an impossible age with 400 on birthDate', async () => {
      await expect(
        service.register({ ...signup, birthDate: '1800-01-01' }, NOW),
      ).rejects.toMatchObject({
        response: { errors: [{ path: 'birthDate' }] },
      });
      expect(repository.createSignupToken).not.toHaveBeenCalled();
    });

    it('answers 409 on username for a taken name, before the email is looked up', async () => {
      usernames.problem.mockResolvedValue('taken');
      await expect(service.register(signup, NOW)).rejects.toBeInstanceOf(ConflictException);
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
      expect(repository.createSignupToken).not.toHaveBeenCalled();
    });

    it('answers 400 on username for a reserved or invalid name, whoever owns the email', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());
      for (const problem of ['reserved', 'invalid']) {
        usernames.problem.mockResolvedValue(problem);
        await expect(service.register(signup, NOW)).rejects.toMatchObject({
          status: 400,
          response: { errors: [{ path: 'username' }] },
        });
      }
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('tells an existing account it already has one, without creating a sign-up', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());

      await service.register(signup, NOW);

      expect(repository.createSignupToken).not.toHaveBeenCalled();
      const message = mail.send.mock.calls[0]?.[0] as { to: string; subject: string };
      expect(message.to).toBe('ada@neoqlick.com');
      expect(message.subject).toContain('cuenta');
    });

    it('ignores a filled honeypot', async () => {
      await service.register({ ...signup, website: 'http://spam.example' }, NOW);
      expect(repository.findUserByEmail).not.toHaveBeenCalled();
      expect(mail.send).not.toHaveBeenCalled();
    });

    it('emails a password reset to the account host', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());

      await service.requestPasswordReset('ada@example.com', 'en');

      expect(repository.findUserByEmail).toHaveBeenCalledWith('ada@example.com');
      const message = mail.send.mock.calls[0]?.[0] as { text: string };
      expect(message.text).toContain('https://account.neoqlick.com/en/reset-password?token=');
    });

    it('puts no realm in the access token', async () => {
      repository.findUserByEmail.mockResolvedValue(makeUser());
      passwords.verify.mockResolvedValue(true);

      await service.login('ada@example.com', 'correct horse');

      expect(jwt.signAsync).toHaveBeenCalledWith(
        expect.not.objectContaining({ rlm: expect.anything() }),
      );
    });
  });

  describe('sessions', () => {
    it('lists live sessions by family and marks the current one', async () => {
      const user = makeUser();
      repository.listActiveSessions.mockResolvedValue([
        makeSession(user, { familyId: 'f1', userAgent: 'Firefox', ip: '1.2.3.4' }),
        makeSession(user, { familyId: 'f2' }),
      ]);

      const sessions = await service.listSessions(user.id, 'f2');

      expect(sessions.map((s) => [s.id, s.current])).toEqual([
        ['f1', false],
        ['f2', true],
      ]);
      expect(sessions[0]).toMatchObject({ userAgent: 'Firefox', ip: '1.2.3.4' });
    });

    it('answers 404 for a session that is not the caller', async () => {
      repository.revokeUserFamily.mockResolvedValue(false);
      await expect(
        service.revokeSession(toAuthUser(makeUser({ id: 'u' })), 'f'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('signs out the other sessions, keeping the one of the refresh token', async () => {
      const user = makeUser();
      const session = makeSession(user);
      repository.findSessionByTokenHash.mockResolvedValue(session);

      await service.revokeOtherSessions(toAuthUser(user), 'old-token');
      expect(repository.revokeOtherFamilies).toHaveBeenCalledWith(user.id, session.familyId);
    });

    it("refuses to keep a session that isn't the caller's", async () => {
      repository.findSessionByTokenHash.mockResolvedValue(makeSession(makeUser({ id: 'other' })));
      await expect(
        service.revokeOtherSessions(toAuthUser(makeUser({ id: 'me' })), 'old-token'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(repository.revokeOtherFamilies).not.toHaveBeenCalled();
    });
  });
});
