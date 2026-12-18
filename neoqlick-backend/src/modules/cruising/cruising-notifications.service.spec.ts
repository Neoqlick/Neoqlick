import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { NotificationPushService } from '../notifications/notification-push.service.js';
import type { NotificationsRepository } from '../notifications/notifications.repository.js';
import type { CruisingMediaRepository } from './cruising-media.repository.js';
import type { CruisingNotificationsRepository } from './cruising-notifications.repository.js';
import { CruisingNotificationsService } from './cruising-notifications.service.js';
import type { CruisingRepository } from './cruising.repository.js';
import { CruisingWinksService } from './cruising-winks.service.js';

const NOW = new Date('2026-11-16T12:00:00Z');
const VERSION = '2026-11-15.1';
const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const SPOT = '44444444-4444-4444-8444-444444444444';

const profile = (over: Record<string, unknown> = {}) => ({
  userId: ME,
  termsVersion: VERSION,
  suspendedAt: null,
  suspendedUntil: null,
  nickname: 'me_myself',
  showVisits: false,
  ...over,
});

const person = (nickname: string | null, over: Record<string, unknown> = {}) => ({
  cruisingProfile: {
    nickname,
    suspendedAt: null,
    suspendedUntil: null,
    termsVersion: VERSION,
    ...over,
  },
});

function build() {
  const store = {
    spotsByIds: vi.fn().mockResolvedValue([]),
    countWinksSince: vi.fn().mockResolvedValue(0),
    winkedSince: vi.fn().mockResolvedValue(false),
    createWink: vi.fn().mockResolvedValue({}),
    winksReceived: vi.fn().mockResolvedValue([]),
    winkedAt: vi.fn().mockResolvedValue(new Set()),
    deleteWinksBefore: vi.fn().mockResolvedValue(0),
    setShowVisits: vi.fn().mockResolvedValue({}),
    recordView: vi.fn().mockResolvedValue(true),
    visitors: vi.fn().mockResolvedValue([]),
    deleteViewsOf: vi.fn().mockResolvedValue({ count: 0 }),
    deleteViewsBefore: vi.fn().mockResolvedValue(0),
  };
  const repo = {
    findProfile: vi.fn().mockResolvedValue(profile()),
    findProfileByNickname: vi
      .fn()
      .mockResolvedValue(profile({ userId: OTHER, nickname: 'pier_fan' })),
    hiddenIds: vi.fn().mockResolvedValue([]),
    recipient: vi.fn().mockResolvedValue({ id: OTHER, locale: 'ES' }),
  };
  const config = { cruisingTermsVersion: VERSION };
  const mediaRepo = {
    badges: vi.fn().mockResolvedValue(new Map([[OTHER, { verified: true, coverId: null }]])),
  };
  // The shared centre: the repository of its rows and the one place that writes and pushes.
  const centre = {
    list: vi.fn().mockResolvedValue([]),
    markRead: vi.fn().mockResolvedValue(0),
    markAllRead: vi.fn().mockResolvedValue(0),
    markGroupRead: vi.fn().mockResolvedValue(undefined),
    deleteKind: vi.fn().mockResolvedValue(undefined),
  };
  const push = {
    notify: vi.fn().mockResolvedValue({ outcome: 'created', id: 'n' }),
    createOnly: vi.fn().mockResolvedValue({ outcome: 'created', id: 'n' }),
  };
  const notifications = new CruisingNotificationsService(
    store as unknown as CruisingNotificationsRepository,
    centre as unknown as NotificationsRepository,
    push as unknown as NotificationPushService,
    repo as unknown as CruisingRepository,
    config as unknown as AppConfigService,
  );
  const winks = new CruisingWinksService(
    store as unknown as CruisingNotificationsRepository,
    repo as unknown as CruisingRepository,
    mediaRepo as unknown as CruisingMediaRepository,
    notifications,
    config as unknown as AppConfigService,
  );
  return { notifications, winks, store, repo, push, centre };
}

const on = (userId: string) => ({ userId, showVisits: true });
const status = (error: unknown) => (error as HttpException).getStatus();

describe('Cruising winks, visits and notifications', () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  describe('the notification helper', () => {
    it('writes one notification per member, once each, ids only, through the shared centre', async () => {
      await t.notifications.notifyMany(
        [OTHER, THIRD, OTHER],
        'MEETUP_PLANNED',
        { spotId: SPOT },
        NOW,
      );
      expect(t.push.notify).toHaveBeenCalledTimes(2);
      expect(t.push.notify).toHaveBeenCalledWith({
        userId: OTHER,
        app: 'CRUISING',
        kind: 'MEETUP_PLANNED',
        actorId: null,
        data: { spotId: SPOT },
        now: NOW,
      });
      expect(t.push.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: THIRD }));
    });

    it('writes to at most eight members at once, all of them, and one failure does not stop the rest', async () => {
      let running = 0;
      let peak = 0;
      const ids = Array.from(
        { length: 30 },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      );
      t.push.notify.mockImplementation(async (input: { userId: string }) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running -= 1;
        if (input.userId === ids[3]) throw new Error('boom');
        return { outcome: 'created', id: 'n' };
      });
      await t.notifications.notifyMany(ids, 'MEDIA_REMOVED', {}, NOW);
      expect(t.push.notify).toHaveBeenCalledTimes(30);
      expect(peak).toBe(8);
    });

    it('names the other person only when the producer says so', async () => {
      await t.notifications.notify(OTHER, 'MESSAGE', { conversationId: SPOT }, NOW, {
        actorId: ME,
      });
      expect(t.push.notify).toHaveBeenCalledWith(expect.objectContaining({ actorId: ME }));
    });

    it("pushes only to the members the producer lets through, and writes the others' entry", async () => {
      await t.notifications.notifyMany([OTHER, THIRD], 'FAVORITE_ACTIVITY', { spotId: SPOT }, NOW, {
        pushTo: new Set([OTHER]),
      });
      expect(t.push.notify).toHaveBeenCalledTimes(1);
      expect(t.push.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: OTHER }));
      expect(t.push.createOnly).toHaveBeenCalledTimes(1);
      expect(t.push.createOnly).toHaveBeenCalledWith(expect.objectContaining({ userId: THIRD }));
    });

    it('never throws, and one failure does not stop the others', async () => {
      t.push.notify.mockRejectedValueOnce(new Error('db down'));
      await expect(
        t.notifications.notifyMany([OTHER, THIRD], 'MEDIA_REMOVED', {}, NOW),
      ).resolves.toBeUndefined();
      expect(t.push.notify).toHaveBeenCalledTimes(2);
    });

    it('marks a conversation read in the shared centre', async () => {
      await t.notifications.readConversation(ME, 'c1', NOW);
      expect(t.centre.markGroupRead).toHaveBeenCalledWith(ME, 'CRUISING', 'message:c1', NOW);
    });

    it('lists my notifications with the live spot they are about and the unread count', async () => {
      t.centre.list.mockResolvedValue([
        { id: 'a', kind: 'SPOT_PUBLISHED', data: { spotId: SPOT }, readAt: null, createdAt: NOW },
        { id: 'b', kind: 'SPOT_REMOVED', data: { spotId: 'gone' }, readAt: NOW, createdAt: NOW },
      ]);
      t.store.spotsByIds.mockResolvedValue([
        { id: SPOT, slug: 'cove', name: 'Cove', status: 'LIVE' },
        { id: 'gone', slug: 'gone', name: 'Gone', status: 'REMOVED' },
      ]);
      expect(await t.notifications.list(ME, NOW)).toEqual({
        unread: 1,
        items: [
          {
            id: 'a',
            kind: 'SPOT_PUBLISHED',
            data: { spotId: SPOT },
            spot: { slug: 'cove', name: 'Cove' },
            read: false,
            at: NOW.toISOString(),
          },
          {
            id: 'b',
            kind: 'SPOT_REMOVED',
            data: { spotId: 'gone' },
            spot: null,
            read: true,
            at: NOW.toISOString(),
          },
        ],
      });
      expect(t.centre.list).toHaveBeenCalledWith(ME, { app: 'CRUISING', take: 200, now: NOW });
    });

    it('marks some or all read, only for members who entered', async () => {
      await t.notifications.markRead(ME, ['a'], NOW);
      expect(t.centre.markRead).toHaveBeenCalledWith(ME, ['a'], NOW);
      await t.notifications.markRead(ME, undefined, NOW);
      expect(t.centre.markAllRead).toHaveBeenCalledWith(ME, 'CRUISING', NOW);
      t.repo.findProfile.mockResolvedValue(null);
      await expect(t.notifications.list(ME)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(t.notifications.markRead(ME, undefined)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('cleans up the winks and visits after 30 days (the centre cleans its own)', async () => {
      await t.notifications.cleanup(NOW);
      const monthAgo = new Date(NOW.getTime() - 30 * 24 * 3600_000);
      expect(t.store.deleteWinksBefore).toHaveBeenCalledWith(monthAgo);
      expect(t.store.deleteViewsBefore).toHaveBeenCalledWith(new Date('2026-10-17T00:00:00Z'));
    });
  });

  describe('winks', () => {
    it('winks and tells the recipient through the centre with no actor (a wink never says who)', async () => {
      await t.winks.wink(ME, 'pier_fan', NOW);
      expect(t.store.createWink).toHaveBeenCalledWith(ME, OTHER, NOW);
      expect(t.push.notify).toHaveBeenCalledWith({
        userId: OTHER,
        app: 'CRUISING',
        kind: 'WINK',
        actorId: null,
        data: { count: 1 },
        now: NOW,
      });
    });

    it('answers 404 and tells nobody when the store refuses the wink (blocked since)', async () => {
      t.store.createWink.mockResolvedValue(null);
      const error = await t.winks.wink(ME, 'pier_fan', NOW).catch((e: unknown) => e);
      expect(status(error)).toBe(404);
      expect(t.push.notify).not.toHaveBeenCalled();
    });

    it('changes nothing on a second wink the same day', async () => {
      t.store.winkedSince.mockResolvedValue(true);
      await t.winks.wink(ME, 'pier_fan', NOW);
      expect(t.store.createWink).not.toHaveBeenCalled();
      expect(t.push.notify).not.toHaveBeenCalled();
    });

    it('stops at 30 a day', async () => {
      t.store.countWinksSince.mockResolvedValue(30);
      const error = await t.winks.wink(ME, 'pier_fan', NOW).catch((e: unknown) => e);
      expect(status(error)).toBe(429);
      expect(t.store.createWink).not.toHaveBeenCalled();
    });

    it('needs a nickname, a visible member and someone else', async () => {
      t.repo.findProfile.mockResolvedValue(profile({ nickname: null }));
      await expect(t.winks.wink(ME, 'pier_fan', NOW)).rejects.toBeInstanceOf(ConflictException);
      t.repo.findProfile.mockResolvedValue(profile({ suspendedAt: NOW }));
      await expect(t.winks.wink(ME, 'pier_fan', NOW)).rejects.toBeInstanceOf(ForbiddenException);
      t.repo.findProfile.mockResolvedValue(profile());
      t.repo.hiddenIds.mockResolvedValue([OTHER]);
      await expect(t.winks.wink(ME, 'pier_fan', NOW)).rejects.toBeInstanceOf(NotFoundException);
      t.repo.hiddenIds.mockResolvedValue([]);
      t.repo.findProfileByNickname.mockResolvedValue(profile({ userId: OTHER, suspendedAt: NOW }));
      await expect(t.winks.wink(ME, 'pier_fan', NOW)).rejects.toBeInstanceOf(NotFoundException);
      t.repo.findProfileByNickname.mockResolvedValue(profile());
      await expect(t.winks.wink(ME, 'me_myself', NOW)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lists the latest wink of each visible member, and whether I winked back', async () => {
      t.store.winksReceived.mockResolvedValue([
        { senderId: OTHER, createdAt: NOW, sender: person('pier_fan') },
        { senderId: OTHER, createdAt: new Date(NOW.getTime() - 1000), sender: person('pier_fan') },
        { senderId: THIRD, createdAt: NOW, sender: person('gone', { suspendedAt: NOW }) },
      ]);
      t.store.winkedAt.mockResolvedValue(new Set([OTHER]));
      t.repo.hiddenIds.mockResolvedValue(['blocked']);
      expect(await t.winks.winks(ME, NOW)).toEqual({
        items: [{ nickname: 'pier_fan', verified: true, at: NOW.toISOString(), mutual: true }],
      });
      expect(t.store.winksReceived).toHaveBeenCalledWith(ME, expect.any(Date), ['blocked'], 500);
    });
  });

  describe('profile visits', () => {
    it('records a visit only when both turned visits on, and tells the day’s count', async () => {
      await t.winks.recordVisit({ userId: ME, showVisits: false }, on(OTHER), NOW);
      await t.winks.recordVisit(on(ME), { userId: OTHER, showVisits: false }, NOW);
      expect(t.store.recordView).not.toHaveBeenCalled();
      await t.winks.recordVisit(on(ME), on(OTHER), NOW);
      expect(t.store.recordView).toHaveBeenCalledWith(ME, OTHER, new Date('2026-11-16'), NOW);
      expect(t.push.notify).toHaveBeenCalledWith(
        expect.objectContaining({ userId: OTHER, kind: 'VISITS', data: { count: 1 } }),
      );
    });

    it('tells nothing on a second visit the same day', async () => {
      t.store.recordView.mockResolvedValue(false);
      await t.winks.recordVisit(on(ME), on(OTHER), NOW);
      expect(t.push.notify).not.toHaveBeenCalled();
    });

    it('shows visitors only with visits on, the latest visit of each', async () => {
      expect(await t.winks.visitors(ME, NOW)).toEqual({ showVisits: false, items: [] });
      expect(t.store.visitors).not.toHaveBeenCalled();
      t.repo.findProfile.mockResolvedValue(profile({ showVisits: true }));
      t.store.visitors.mockResolvedValue([
        { viewerId: OTHER, seenAt: NOW, viewer: person('pier_fan') },
        { viewerId: OTHER, seenAt: new Date('2026-11-15'), viewer: person('pier_fan') },
        { viewerId: THIRD, seenAt: NOW, viewer: person(null) },
      ]);
      expect(await t.winks.visitors(ME, NOW)).toEqual({
        showVisits: true,
        items: [{ nickname: 'pier_fan', verified: true, at: NOW.toISOString() }],
      });
    });

    it('turning visits off deletes them both ways', async () => {
      expect(await t.winks.setShowVisits(ME, true)).toEqual({ showVisits: true });
      expect(t.store.deleteViewsOf).not.toHaveBeenCalled();
      expect(await t.winks.setShowVisits(ME, false)).toEqual({ showVisits: false });
      expect(t.store.setShowVisits).toHaveBeenLastCalledWith(ME, false);
      expect(t.store.deleteViewsOf).toHaveBeenCalledWith(ME);
      expect(t.centre.deleteKind).toHaveBeenCalledWith(ME, 'CRUISING', 'VISITS');
    });
  });
});
