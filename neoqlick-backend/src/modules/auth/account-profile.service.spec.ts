import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { User } from '../../generated/prisma/client.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { AdultVerificationService } from '../adult/adult-verification.service.js';
import type { AccountProfileRepository } from './account-profile.repository.js';
import { AccountProfileService, missingOf } from './account-profile.service.js';
import type { UsernameService } from './username.service.js';

const NOW = new Date('2026-11-30T12:00:00Z');
const ME = '11111111-1111-4111-8111-111111111111';
const actor: AuthUser = { id: ME, email: 'me@example.com', name: 'me', role: 'CLIENT' };

const user = (over: Partial<User> = {}) =>
  ({
    id: ME,
    email: 'me@example.com',
    name: 'me',
    role: 'CLIENT',
    isActive: true,
    username: 'pier_fan',
    birthYear: 1990,
    adultConfirmedAt: new Date('2026-01-01T00:00:00Z'),
    gender: null,
    country: null,
    ...over,
  }) as User;

describe('AccountProfileService', () => {
  let repository: {
    findUser: ReturnType<typeof vi.fn>;
    updateShared: ReturnType<typeof vi.fn>;
    complete: ReturnType<typeof vi.fn>;
  };
  let usernames: {
    validate: ReturnType<typeof vi.fn>;
    logChange: ReturnType<typeof vi.fn>;
  };
  let activity: { record: ReturnType<typeof vi.fn> };
  let verification: { nameChanged: ReturnType<typeof vi.fn> };
  let service: AccountProfileService;

  beforeEach(() => {
    repository = {
      findUser: vi.fn().mockResolvedValue(user()),
      updateShared: vi
        .fn()
        .mockImplementation((_id, changes) =>
          Promise.resolve(
            user(changes.birthYear === undefined ? {} : { birthYear: changes.birthYear }),
          ),
        ),
      complete: vi.fn().mockImplementation((_id, changes) =>
        Promise.resolve(
          user({
            ...(changes.username ? { username: changes.username } : {}),
            ...(changes.birthYear ? { birthYear: changes.birthYear } : {}),
          }),
        ),
      ),
    };
    usernames = {
      validate: vi
        .fn()
        .mockImplementation((_id, raw: string) => Promise.resolve(raw.toLowerCase())),
      logChange: vi.fn().mockResolvedValue(undefined),
    };
    activity = { record: vi.fn().mockResolvedValue(undefined) };
    verification = { nameChanged: vi.fn().mockResolvedValue(undefined) };
    service = new AccountProfileService(
      repository as unknown as AccountProfileRepository,
      usernames as unknown as UsernameService,
      activity as unknown as ActivityService,
      verification as unknown as AdultVerificationService,
    );
  });

  describe('what is missing', () => {
    it('is the date of birth and a username valid in every app', () => {
      expect(missingOf(user())).toEqual([]);
      expect(missingOf(user({ birthYear: null }))).toEqual(['birthDate']);
      expect(missingOf(user({ username: null }))).toEqual(['username']);
      // A username with a dot from before stays valid on the account but not for the apps.
      expect(missingOf(user({ username: 'pier.fan', birthYear: null }))).toEqual([
        'birthDate',
        'username',
      ]);
    });
  });

  describe('update (PATCH /auth/me/profile)', () => {
    it('leaves gender and country alone when omitted and clears them with null', async () => {
      await service.update(actor, { country: 'ES' }, NOW);
      expect(repository.updateShared).toHaveBeenLastCalledWith(
        ME,
        { gender: undefined, country: 'ES', birthYear: undefined },
        NOW,
      );
      await service.update(actor, { gender: null, country: null }, NOW);
      expect(repository.updateShared).toHaveBeenLastCalledWith(
        ME,
        { gender: null, country: null, birthYear: undefined },
        NOW,
      );
    });

    it('keeps only the year of a corrected date and logs the old and new year', async () => {
      const profile = await service.update(actor, { birthDate: '1985-06-15' }, NOW);
      expect(repository.updateShared).toHaveBeenCalledWith(
        ME,
        expect.objectContaining({ birthYear: 1985 }),
        NOW,
      );
      expect(profile.birthYear).toBe(1985);
      expect(activity.record).toHaveBeenCalledWith(
        actor,
        expect.objectContaining({
          action: 'account.birth_year_changed',
          details: { from: 1990, to: 1985 },
        }),
      );
      const everything = JSON.stringify([
        repository.updateShared.mock.calls,
        activity.record.mock.calls,
      ]);
      expect(everything).not.toContain('06-15');
    });

    it('does not log a correction that leaves the year as it was', async () => {
      await service.update(actor, { birthDate: '1990-12-31' }, NOW);
      expect(repository.updateShared).toHaveBeenCalled();
      expect(activity.record).not.toHaveBeenCalled();
    });

    it('works for an account with no year yet', async () => {
      repository.findUser.mockResolvedValue(user({ birthYear: null }));
      await service.update(actor, { birthDate: '1990-01-01' }, NOW);
      expect(activity.record).toHaveBeenCalledWith(
        actor,
        expect.objectContaining({ details: { from: null, to: 1990 } }),
      );
    });

    it('refuses under 18 with 403 and changes nothing, gender and country included', async () => {
      await expect(
        service.update(actor, { birthDate: '2008-12-01', gender: 'MAN', country: 'ES' }, NOW),
      ).rejects.toMatchObject({ status: 403 });
      expect(repository.updateShared).not.toHaveBeenCalled();
      expect(activity.record).not.toHaveBeenCalled();
    });

    it('refuses over 120 with 400 on birthDate', async () => {
      await expect(service.update(actor, { birthDate: '1800-01-01' }, NOW)).rejects.toMatchObject({
        status: 400,
        response: { errors: [{ path: 'birthDate' }] },
      });
      expect(repository.updateShared).not.toHaveBeenCalled();
    });
  });

  describe('completion (PUT /auth/me/completion)', () => {
    it('cannot change a value already set: 409 ALREADY_SET', async () => {
      await expect(service.complete(actor, { birthDate: '1990-01-01' }, NOW)).rejects.toMatchObject(
        {
          status: 409,
          response: { code: 'ALREADY_SET' },
        },
      );
      await expect(service.complete(actor, { username: 'other_name' }, NOW)).rejects.toMatchObject({
        status: 409,
        response: { code: 'ALREADY_SET' },
      });
      expect(repository.complete).not.toHaveBeenCalled();
    });

    it('saves the username and the year in one write and re-checks the verification', async () => {
      repository.findUser.mockResolvedValue(user({ birthYear: null, username: null }));
      await service.complete(actor, { birthDate: '1990-06-15', username: 'New_Name' }, NOW);
      expect(usernames.validate).toHaveBeenCalledWith(ME, 'New_Name', 'username', NOW);
      expect(repository.complete).toHaveBeenCalledTimes(1);
      expect(repository.complete).toHaveBeenCalledWith(
        ME,
        { username: 'new_name', birthYear: 1990 },
        NOW,
      );
      expect(verification.nameChanged).toHaveBeenCalledWith(ME, NOW);
    });

    it('writes nothing when the username is refused, so the whole form can be sent again', async () => {
      repository.findUser.mockResolvedValue(user({ birthYear: null, username: null }));
      usernames.validate.mockRejectedValueOnce(new ConflictException('taken'));
      await expect(
        service.complete(actor, { birthDate: '1990-06-15', username: 'taken_name' }, NOW),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(repository.complete).not.toHaveBeenCalled();
    });

    it('answers 409 USERNAME_TAKEN when two people claim the name together', async () => {
      repository.findUser.mockResolvedValue(user({ username: null }));
      repository.complete.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      await expect(service.complete(actor, { username: 'new_name' }, NOW)).rejects.toMatchObject({
        status: 409,
        response: { code: 'USERNAME_TAKEN', errors: [{ path: 'username' }] },
      });
    });

    it('lets an account with a dotted username choose a new one', async () => {
      repository.findUser.mockResolvedValue(user({ username: 'pier.fan' }));
      await service.complete(actor, { username: 'pier_fan' }, NOW);
      expect(repository.complete).toHaveBeenCalled();
    });

    it('asks for the date again when the year has no confirmation time', async () => {
      repository.findUser.mockResolvedValue(user({ adultConfirmedAt: null }));
      expect(missingOf(user({ adultConfirmedAt: null }))).toEqual(['birthDate']);
      await service.complete(actor, { birthDate: '1990-06-15' }, NOW);
      expect(repository.complete).toHaveBeenCalledWith(ME, { birthYear: 1990 }, NOW);
    });

    it('refuses under 18 with 403 before anything is validated or written', async () => {
      repository.findUser.mockResolvedValue(user({ birthYear: null, username: null }));
      await expect(
        service.complete(actor, { birthDate: '2010-01-01', username: 'new_name' }, NOW),
      ).rejects.toMatchObject({ status: 403 });
      expect(usernames.validate).not.toHaveBeenCalled();
      expect(repository.complete).not.toHaveBeenCalled();
    });
  });

  describe('entry to an app', () => {
    it("hands over the account's name, year, gender and country", async () => {
      repository.findUser.mockResolvedValue(user({ gender: 'MAN', country: 'ES' }));
      expect(await service.forEntry(ME)).toEqual({
        username: 'pier_fan',
        birthYear: 1990,
        gender: 'MAN',
        country: 'ES',
      });
    });

    it('answers 409 ACCOUNT_INCOMPLETE for each thing the account lacks', async () => {
      for (const over of [{ birthYear: null }, { username: null }, { username: 'pier.fan' }]) {
        repository.findUser.mockResolvedValue(user(over));
        await expect(service.forEntry(ME)).rejects.toMatchObject({
          status: 409,
          response: { code: 'ACCOUNT_INCOMPLETE' },
        });
      }
    });
  });

  describe('an admin correcting an age', () => {
    it('mirrors it, leaves adultConfirmedAt alone and logs the old and new year', async () => {
      await service.setBirthYearAsAdmin(actor, ME, 1985, NOW);
      expect(repository.updateShared).toHaveBeenCalledWith(
        ME,
        { birthYear: 1985, stampAge: false },
        NOW,
      );
      expect(activity.record).toHaveBeenCalledWith(
        actor,
        expect.objectContaining({
          action: 'user.birth_year_changed',
          details: { from: 1990, to: 1985 },
        }),
      );
    });

    it('is only a correction: 409 when the person never gave a year', async () => {
      repository.findUser.mockResolvedValue(user({ birthYear: null }));
      await expect(service.setBirthYearAsAdmin(actor, ME, 1985, NOW)).rejects.toMatchObject({
        status: 409,
      });
      expect(repository.updateShared).not.toHaveBeenCalled();
    });

    it('never makes anyone under 18, by year and on the safe side, or over 120', async () => {
      // Anyone born in 2009 is under 18 for part of 2026 at least: refused by year.
      await expect(service.setBirthYearAsAdmin(actor, ME, 2008, NOW)).rejects.toMatchObject({
        status: 403,
      });
      await service.setBirthYearAsAdmin(actor, ME, 2007, NOW);
      await expect(service.setBirthYearAsAdmin(actor, ME, 1900, NOW)).rejects.toMatchObject({
        status: 400,
      });
      expect(repository.updateShared).toHaveBeenCalledTimes(1);
    });
  });
});
