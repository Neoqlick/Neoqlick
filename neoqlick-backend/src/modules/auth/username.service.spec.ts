import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../generated/prisma/client.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { AccountProfileRepository } from './account-profile.repository.js';
import { NICKNAME_HOLD_MS } from './auth.schemas.js';
import { UsernameService } from './username.service.js';

const NOW = new Date('2026-11-30T12:00:00Z');
const ME = '11111111-1111-4111-8111-111111111111';

const user = (over: Partial<User> = {}) =>
  ({
    id: ME,
    email: 'me@example.com',
    name: 'me',
    role: 'CLIENT',
    isActive: true,
    username: null,
    ...over,
  }) as User;

describe('UsernameService', () => {
  let repository: {
    findUser: ReturnType<typeof vi.fn>;
    taken: ReturnType<typeof vi.fn>;
    setUsername: ReturnType<typeof vi.fn>;
  };
  let activity: { record: ReturnType<typeof vi.fn> };
  let service: UsernameService;

  beforeEach(() => {
    repository = {
      findUser: vi.fn().mockResolvedValue(user()),
      taken: vi.fn().mockResolvedValue(false),
      setUsername: vi
        .fn()
        .mockImplementation((_id, username) => Promise.resolve(user({ username }))),
    };
    activity = { record: vi.fn().mockResolvedValue(undefined) };
    service = new UsernameService(
      repository as unknown as AccountProfileRepository,
      activity as unknown as ActivityService,
    );
  });

  describe('problem', () => {
    it("accepts Cruising's pattern only: 3 to 20 of a-z, 0-9 and _", async () => {
      expect(await service.problem(ME, 'pier_fan', NOW)).toBeNull();
      for (const bad of ['ab', 'a'.repeat(21), 'pier.fan', 'Pier', 'pier-fan', 'pier fan']) {
        expect(await service.problem(ME, bad, NOW)).toBe('invalid');
      }
    });

    it("refuses the platform's and Cruising's reserved words, except to admins", async () => {
      for (const word of [
        'admin',
        'neoqlick',
        'swipe',
        'member',
        'nickname',
        'ne_oqlick',
        'place',
      ]) {
        expect(await service.problem(ME, word, NOW)).toBe('reserved');
        expect(await service.problem(null, word, NOW)).toBe('reserved');
      }
      repository.findUser.mockResolvedValue(user({ role: 'ADMIN' }));
      expect(await service.problem(ME, 'neoqlick', NOW)).toBeNull();
    });

    it('refuses the address of a page at the root of an app host: a profile is <app host>/<name>', async () => {
      for (const word of [
        'chats',
        'create',
        'map',
        'login',
        'spots',
        'notifications',
        'robots',
        '_next',
        'sp_ots',
      ]) {
        expect(await service.problem(null, word, NOW)).toBe('reserved');
      }
    });

    it('is taken when another account, a Cruising nickname or the 14-day hold has it', async () => {
      repository.taken.mockResolvedValue(true);
      expect(await service.problem(ME, 'pier_fan', NOW)).toBe('taken');
      expect(repository.taken).toHaveBeenCalledWith(
        'pier_fan',
        ME,
        new Date(NOW.getTime() - NICKNAME_HOLD_MS),
      );
    });

    it('asks the same of someone signing up, who has no account yet', async () => {
      await service.problem(null, 'pier_fan', NOW);
      expect(repository.taken).toHaveBeenCalledWith('pier_fan', null, expect.any(Date));
    });
  });

  describe('claim', () => {
    it('sets the username on the account and its mirrors, and logs it', async () => {
      const result = await service.claim(ME, '@Pier_Fan', 'username', NOW);
      expect(repository.setUsername).toHaveBeenCalledWith(ME, 'pier_fan', NOW);
      expect(result.username).toBe('pier_fan');
      expect(activity.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'account.username_changed',
          details: { from: null, to: 'pier_fan' },
        }),
      );
    });

    it('syncs the apps when the same username is sent again, without logging a change', async () => {
      repository.findUser.mockResolvedValue(user({ username: 'pier_fan' }));
      await service.claim(ME, 'pier_fan', 'username', NOW);
      expect(repository.setUsername).toHaveBeenCalledWith(ME, 'pier_fan', NOW);
      expect(activity.record).not.toHaveBeenCalled();
    });

    it('leaves an old name the apps cannot take as it is when it is sent again', async () => {
      repository.findUser.mockResolvedValue(user({ username: 'pier.fan' }));
      await service.claim(ME, 'pier.fan', 'username', NOW);
      expect(repository.setUsername).not.toHaveBeenCalled();
    });

    it('answers 409 for a taken name and 400 on the field for a reserved or invalid one', async () => {
      repository.taken.mockResolvedValue(true);
      await expect(service.claim(ME, 'pier_fan', 'username', NOW)).rejects.toMatchObject({
        status: 409,
        response: { code: 'USERNAME_TAKEN', errors: [{ path: 'username' }] },
      });
      await expect(service.claim(ME, 'admin', 'username', NOW)).rejects.toMatchObject({
        response: { errors: [{ path: 'username' }] },
      });
      await expect(service.claim(ME, 'x', 'username', NOW)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(repository.setUsername).not.toHaveBeenCalled();
    });

    it('answers 409, not 500, when two people claim it together', async () => {
      repository.setUsername.mockRejectedValue(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      await expect(service.claim(ME, 'pier_fan', 'username', NOW)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('lets any other error through', async () => {
      repository.setUsername.mockRejectedValue(new Error('db down'));
      await expect(service.claim(ME, 'pier_fan', 'username', NOW)).rejects.toThrow('db down');
    });

    it('cannot remove a username once set', async () => {
      repository.findUser.mockResolvedValue(user({ username: 'pier_fan' }));
      await expect(service.claim(ME, null, 'username', NOW)).rejects.toMatchObject({
        status: 400,
        response: { errors: [{ path: 'username' }] },
      });
      expect(repository.setUsername).not.toHaveBeenCalled();
    });

    it('treats removing a username that was never set as nothing to do', async () => {
      await service.claim(ME, null, 'username', NOW);
      expect(repository.setUsername).not.toHaveBeenCalled();
    });
  });
});
