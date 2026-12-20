import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { ActivityService } from '../activity/activity.service.js';
import type { CruisingRepository } from '../cruising/cruising.repository.js';
import type { MailMessage, MailService } from '../mail/mail.service.js';
import type { NotificationsRepository } from '../notifications/notifications.repository.js';
import type { SwipeRepository } from '../swipe/swipe.repository.js';
import type { VideochatRepository } from '../videochat/videochat.repository.js';
import { AdultEvents } from './adult-events.js';
import { AdultSafetyService, BANNED_ENTRY_MESSAGE } from './adult-safety.service.js';
import type { AdultQuarantineFiles } from './adult-quarantine.files.js';
import type { AdultVerificationService } from './adult-verification.service.js';
import type { AdultRepository } from './adult.repository.js';
import { emailHash } from './adult.rules.js';

const NOW = new Date('2026-11-17T12:00:00Z');
const HOUR = 60 * 60 * 1000;
const KEY = 'k'.repeat(40);
const admin: AuthUser = {
  id: 'admin',
  email: 'a@neoqlick.com',
  name: 'Admin',
  role: 'ADMIN',
};

/** One app's repository as the shared safety sees it, recording what it was asked. */
function store(
  app: string,
  state: { suspendedAt: Date | null; suspendedUntil: Date | null } | null,
) {
  return {
    app,
    applyBlock: vi.fn().mockResolvedValue(undefined),
    nameIn: vi.fn().mockResolvedValue(null),
    clearBetween: vi.fn().mockResolvedValue(undefined),
    removeBlock: vi.fn().mockResolvedValue(true),
    suspensionState: vi.fn().mockResolvedValue(state),
    setSuspension: vi.fn().mockResolvedValue(undefined),
    clearSuspensionAt: vi.fn().mockResolvedValue(undefined),
    namesOf: vi.fn().mockResolvedValue(new Map()),
    blocksMadeBy: vi.fn().mockResolvedValue([]),
  };
}

function build() {
  const db = {
    tx: true,
    $executeRaw: vi.fn().mockResolvedValue(1),
    // The locked accounts' rows, locked after the pair (FOR KEY SHARE).
    $queryRaw: vi.fn().mockImplementation((_strings: unknown, a?: unknown, b?: unknown) => {
      if (typeof a === 'string' && typeof b === 'string') {
        return Promise.resolve(a === b ? [{ id: a }] : [{ id: a }, { id: b }]);
      }
      return Promise.resolve([{ id: 'a' }, { id: 'b' }]);
    }),
  };
  const repository = {
    transaction: vi.fn().mockImplementation((work: (db: unknown) => unknown) => work(db)),
    findUser: vi
      .fn()
      .mockResolvedValue({ id: 'u1', email: 'u1@example.com', name: 'U', locale: 'EN' }),
    liftSuspensions: vi.fn().mockResolvedValue([]),
    createSuspension: vi
      .fn()
      .mockImplementation((_db: unknown, data: Record<string, unknown>) =>
        Promise.resolve({ id: 's1', liftedAt: null, ...data }),
      ),
    activeSuspension: vi.fn().mockResolvedValue(null),
    isBannedHash: vi.fn().mockResolvedValue(false),
    createBannedEmail: vi.fn().mockResolvedValue(undefined),
    deleteBannedHash: vi.fn().mockResolvedValue(1),
  };
  const cruising = store('CRUISING', { suspendedAt: null, suspendedUntil: null });
  const swipe = store('SWIPE', null);
  const videochat = store('VIDEOCHAT', {
    suspendedAt: new Date(NOW.getTime() - HOUR),
    suspendedUntil: null,
  });
  const verification = {
    withdrawSilently: vi.fn().mockResolvedValue(undefined),
    forgetPhoto: vi.fn().mockResolvedValue(undefined),
    photoToForget: vi.fn().mockResolvedValue({ photoKey: 'k.webp' }),
  };
  const sent: MailMessage[] = [];
  const mail = {
    send: vi.fn().mockImplementation((m: MailMessage) => (sent.push(m), Promise.resolve())),
  };
  const activity = {
    record: vi.fn().mockResolvedValue(undefined),
    recordRequired: vi.fn().mockResolvedValue(undefined),
  };
  const notifications = {
    blockedBetween: vi.fn().mockResolvedValue(false),
    clearBetween: vi.fn().mockResolvedValue(undefined),
  };
  const quarantine = {
    hasReportedCase: vi.fn().mockResolvedValue(false),
    releaseAfterLift: vi.fn().mockResolvedValue(undefined),
  };
  const events = new AdultEvents();
  const config = {
    isTest: true,
    adultBanHashKey: KEY,
    siteUrl: 'https://neoqlick.com',
  };
  const service = new AdultSafetyService(
    repository as unknown as AdultRepository,
    verification as unknown as AdultVerificationService,
    quarantine as unknown as AdultQuarantineFiles,
    events,
    activity as unknown as ActivityService,
    mail as unknown as MailService,
    config as unknown as AppConfigService,
    cruising as unknown as CruisingRepository,
    swipe as unknown as SwipeRepository,
    videochat as unknown as VideochatRepository,
    notifications as unknown as NotificationsRepository,
  );
  return {
    service,
    notifications,
    repository,
    cruising,
    swipe,
    videochat,
    verification,
    quarantine,
    sent,
    activity,
    events,
    db,
  };
}

const row = (blockedId: string, nameAtBlock: string | null, createdAt = NOW) => ({
  blockedId,
  sourceApp: 'CRUISING' as const,
  createdAt,
  nameAtBlock,
});
const oldRows = (sourceApp: 'CRUISING' | 'SWIPE' | null, nameAtBlock: string | null) => [
  { blockedId: 'b', sourceApp, createdAt: NOW, nameAtBlock },
];
const day = (n: number) => new Date(NOW.getTime() - n * HOUR);

describe('AdultSafetyService', () => {
  let t: ReturnType<typeof build>;
  beforeEach(() => {
    t = build();
  });

  describe('blocks', () => {
    it('writes the block and its side effects in the three apps, in one transaction', async () => {
      const seen: unknown[] = [];
      t.events.blocked.subscribe((event) => seen.push(event));
      await t.service.block('a', 'b', 'SWIPE');
      expect(t.repository.transaction).toHaveBeenCalledTimes(1);
      // The pair's lock is taken once, before any app writes (so a match in flight is excluded).
      expect(t.db.$executeRaw).toHaveBeenCalledTimes(1);
      expect(t.db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        t.swipe.applyBlock.mock.invocationCallOrder[0]!,
      );
      // The accounts are locked after the pair and before any name is read or row written.
      expect(t.db.$queryRaw).toHaveBeenCalledTimes(1);
      expect(t.db.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        t.db.$queryRaw.mock.invocationCallOrder[0]!,
      );
      expect(t.db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        t.cruising.applyBlock.mock.invocationCallOrder[0]!,
      );
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.applyBlock).toHaveBeenCalledWith(t.db, 'a', 'b', 'SWIPE', '');
      }
      // The video chat hears it after the commit (it ends a live call between them).
      expect(seen).toEqual([{ a: 'a', b: 'b', sourceApp: 'SWIPE' }]);
    });

    it('keeps the name the blocker saw, the same in the three rows, and reads no other', async () => {
      await t.service.block('a', 'b', 'CRUISING', 'bob');
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.applyBlock).toHaveBeenCalledWith(t.db, 'a', 'b', 'CRUISING', 'bob');
        expect(app.nameIn).not.toHaveBeenCalled();
      }
    });

    it('keeps nothing when they saw none (a hidden name): empty in the three rows', async () => {
      for (const app of [t.cruising, t.swipe, t.videochat]) app.nameIn.mockResolvedValue('has_one');
      await t.service.block('a', 'b', 'VIDEOCHAT', null);
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.applyBlock).toHaveBeenCalledWith(t.db, 'a', 'b', 'VIDEOCHAT', '');
      }
    });

    it('without a shown name reads the name in the source app only, under the locks', async () => {
      t.swipe.nameIn.mockResolvedValue('swipe_b');
      t.cruising.nameIn.mockResolvedValue('cruise_b');
      await t.service.block('a', 'b', 'SWIPE');
      expect(t.swipe.nameIn).toHaveBeenCalledWith(t.db, 'b');
      expect(t.cruising.nameIn).not.toHaveBeenCalled();
      expect(t.videochat.nameIn).not.toHaveBeenCalled();
      expect(t.db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        t.swipe.nameIn.mock.invocationCallOrder[0]!,
      );
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.applyBlock).toHaveBeenCalledWith(t.db, 'a', 'b', 'SWIPE', 'swipe_b');
      }
    });

    it('cuts the name to the column', async () => {
      await t.service.block('a', 'b', 'CRUISING', 'x'.repeat(40));
      expect(t.swipe.applyBlock).toHaveBeenCalledWith(t.db, 'a', 'b', 'CRUISING', 'x'.repeat(30));
    });

    it('writes nothing when an account is gone', async () => {
      t.db.$queryRaw.mockResolvedValue([{ id: 'a' }]);
      const seen: unknown[] = [];
      t.events.blocked.subscribe((event) => seen.push(event));
      await expect(t.service.block('a', 'b', 'SWIPE')).rejects.toMatchObject({ status: 404 });
      // A call or a chat in progress between them still ends.
      expect(seen).toEqual([{ a: 'a', b: 'b', sourceApp: 'SWIPE' }]);
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.applyBlock).not.toHaveBeenCalled();
      }
    });

    it('announces the block under the lock, before the writes and before the commit', async () => {
      const order: string[] = [];
      t.events.blocking.subscribe(() => order.push('blocking'));
      t.events.blocked.subscribe(() => order.push('blocked'));
      t.swipe.applyBlock.mockImplementationOnce(() => {
        order.push('write');
        return Promise.resolve();
      });
      await t.service.block('a', 'b', 'SWIPE');
      expect(order).toEqual(['blocking', 'write', 'blocked']);
    });

    it('announces the block and sends no blocked event when the write fails', async () => {
      const seen: string[] = [];
      t.events.blocking.subscribe(() => seen.push('blocking'));
      t.events.blocked.subscribe(() => seen.push('blocked'));
      t.swipe.applyBlock.mockRejectedValueOnce(new Error('write failed'));
      await expect(t.service.block('a', 'b', 'SWIPE')).rejects.toThrow('write failed');
      // Nothing takes the announcement back: the two stay apart in memory until they reconnect.
      expect(seen).toEqual(['blocking']);
    });

    it('announces nothing when an account is gone (nothing is written)', async () => {
      t.db.$queryRaw.mockResolvedValue([{ id: 'a' }]);
      const seen: unknown[] = [];
      t.events.blocking.subscribe((event) => seen.push(event));
      await expect(t.service.block('a', 'b', 'SWIPE')).rejects.toMatchObject({ status: 404 });
      expect(seen).toEqual([]);
    });

    it('cleans the notifications between the two inside the same transaction, after the apps', async () => {
      const order: string[] = [];
      t.swipe.applyBlock.mockImplementation(async () => void order.push('swipe'));
      t.notifications.clearBetween.mockImplementation(async (db: unknown) => {
        expect(db).toBe(t.db);
        order.push('notifications');
      });
      await t.service.block('a', 'b', 'SWIPE');
      expect(order).toEqual(['swipe', 'notifications']);
      // A first block takes the counted entries down.
      expect(t.notifications.clearBetween).toHaveBeenCalledWith(
        t.db,
        'a',
        'b',
        expect.any(Date),
        true,
      );
    });

    it('takes the counted entries down only once: a block made again changes none', async () => {
      t.notifications.blockedBetween.mockResolvedValue(true);
      await t.service.block('a', 'b', 'SWIPE');
      expect(t.notifications.clearBetween).toHaveBeenCalledWith(
        t.db,
        'a',
        'b',
        expect.any(Date),
        false,
      );
    });

    it('writes nothing in the centre when an account is gone', async () => {
      t.db.$queryRaw.mockResolvedValue([{ id: 'a' }]);
      await expect(t.service.block('a', 'b', 'SWIPE')).rejects.toMatchObject({ status: 404 });
      expect(t.notifications.clearBetween).not.toHaveBeenCalled();
    });

    it('refuses blocking oneself', async () => {
      await expect(t.service.block('a', 'a', 'CRUISING')).rejects.toMatchObject({ status: 400 });
      expect(t.cruising.applyBlock).not.toHaveBeenCalled();
    });

    it('lifts a block in the three apps', async () => {
      t.swipe.removeBlock.mockResolvedValue(false);
      expect(await t.service.unblock('a', 'b')).toBe(true);
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.removeBlock).toHaveBeenCalledWith(t.db, 'a', 'b');
      }
    });

    it('lists each person once; a row from before shows the current name only where it may', async () => {
      const older = new Date(NOW.getTime() - HOUR);
      t.cruising.blocksMadeBy.mockResolvedValue([
        { blockedId: 'b', sourceApp: null, createdAt: older, nameAtBlock: null },
        { blockedId: 'c', sourceApp: 'CRUISING', createdAt: NOW, nameAtBlock: null },
        { blockedId: 'd', sourceApp: 'SWIPE', createdAt: day(2), nameAtBlock: null },
      ]);
      t.swipe.blocksMadeBy.mockResolvedValue([
        { blockedId: 'b', sourceApp: null, createdAt: NOW, nameAtBlock: null },
      ]);
      t.cruising.namesOf.mockResolvedValue(
        new Map([
          ['b', 'now_b'],
          ['c', 'pier_fan'],
          ['d', 'now_d'],
        ]),
      );
      const { items } = await t.service.blocks('a', 'CRUISING');
      // b: no source app (the earlier row's), c: made in Cruising; d: made in Swipe, so nothing.
      expect(items.map((item) => item.name)).toEqual(['pier_fan', 'now_b', null]);
      expect(t.cruising.namesOf).toHaveBeenCalledWith(['b', 'c']);
      expect(JSON.stringify(items)).not.toContain('now_d');
    });

    it('shows what the row kept, whatever the app: a name, or nobody for an empty one', async () => {
      t.cruising.blocksMadeBy.mockResolvedValue([
        row('kept', 'seen_name', day(1)),
        row('hidden', '', day(2)),
      ]);
      t.swipe.blocksMadeBy.mockResolvedValue([
        row('kept', 'seen_name', day(1)),
        row('hidden', '', day(2)),
      ]);
      t.cruising.namesOf.mockResolvedValue(
        new Map([
          ['kept', 'now_name'],
          ['hidden', 'now_hidden'],
        ]),
      );
      for (const app of ['CRUISING', 'SWIPE'] as const) {
        const { items } = await t.service.blocks('a', app);
        expect(items.map((item) => item.name)).toEqual(['seen_name', null]);
      }
      expect(t.cruising.namesOf).toHaveBeenCalledWith([]);
    });

    it('lifts by the current name only a row that kept none, made in the asking app or nowhere', async () => {
      t.cruising.blocksMadeBy.mockResolvedValue(oldRows('CRUISING', null));
      expect(await t.service.unblockByCurrentName('a', 'b', 'CRUISING')).toBe(true);
      t.cruising.blocksMadeBy.mockResolvedValue(oldRows(null, null));
      expect(await t.service.unblockByCurrentName('a', 'b', 'CRUISING')).toBe(true);
      for (const refused of [
        oldRows('SWIPE', null),
        oldRows('CRUISING', 'seen'),
        oldRows('CRUISING', ''),
      ]) {
        t.cruising.removeBlock.mockClear();
        t.cruising.blocksMadeBy.mockResolvedValue(refused);
        expect(await t.service.unblockByCurrentName('a', 'b', 'CRUISING')).toBe(false);
        expect(t.cruising.removeBlock).not.toHaveBeenCalled();
      }
      t.cruising.blocksMadeBy.mockResolvedValue([]);
      expect(await t.service.unblockByCurrentName('a', 'b', 'CRUISING')).toBe(false);
    });
  });

  describe('shared suspensions', () => {
    it('refuses a category that is not shared', async () => {
      await expect(
        t.service.suspend(admin, 'u1', {
          category: 'SPAM' as never,
          sourceApp: 'SWIPE',
          reason: 'x',
          duration: '7d',
        }),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('writes the same end into each profile, never shortening a longer one', async () => {
      const suspended: string[] = [];
      t.events.suspended.subscribe((userId) => suspended.push(userId));
      await t.service.suspend(
        admin,
        'u1',
        {
          category: 'MINOR',
          sourceApp: 'CRUISING',
          reason: 'Minor',
          duration: '7d',
          reportId: 'r1',
        },
        NOW,
      );
      const until = new Date(NOW.getTime() + 7 * 24 * HOUR);
      expect(t.repository.createSuspension).toHaveBeenCalledWith(
        t.db,
        expect.objectContaining({ category: 'MINOR', until, reportId: 'r1', createdAt: NOW }),
      );
      expect(t.cruising.setSuspension).toHaveBeenCalledWith(t.db, 'u1', {
        at: NOW,
        until,
        reason: 'Minor',
        category: 'MINOR',
        byId: 'admin',
        reportId: 'r1',
      });
      // Swipe: never entered. Video chat: a permanent suspension of its own stays.
      expect(t.swipe.setSuspension).not.toHaveBeenCalled();
      expect(t.videochat.setSuspension).not.toHaveBeenCalled();
      expect(suspended).toEqual(['u1']);
      expect(t.verification.withdrawSilently).toHaveBeenCalled();
      expect(t.activity.record).toHaveBeenCalledWith(
        admin,
        expect.objectContaining({ action: 'adult.suspension', targetId: 'u1' }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0]?.subject).toBe("Your access to Neoqlick's 18+ apps is suspended");
      for (const app of ['Cruising', 'Swipe', 'Videochat', 'video chat']) {
        expect(t.sent[0]?.text).not.toContain(app);
      }
    });

    it('lifts it in the three apps with the reason, or answers 404', async () => {
      await expect(t.service.lift(admin, 'u1', 'Wrong report', NOW)).rejects.toMatchObject({
        status: 404,
      });
      const createdAt = new Date(NOW.getTime() - HOUR);
      t.repository.liftSuspensions.mockResolvedValue([{ id: 's1', createdAt }]);
      await t.service.lift(admin, 'u1', 'Wrong report', NOW);
      for (const app of [t.cruising, t.swipe, t.videochat]) {
        expect(app.clearSuspensionAt).toHaveBeenCalledWith(
          t.db,
          'u1',
          createdAt,
          'admin',
          'Wrong report',
        );
      }
      expect(t.activity.record).toHaveBeenCalledWith(
        admin,
        expect.objectContaining({
          action: 'adult.suspension_lifted',
          details: { reason: 'Wrong report', noAuthorityHold: false, hadReportedCase: false },
        }),
      );
    });

    it('logs the no-authority-hold confirmation first and fail closed, before anything is lifted', async () => {
      t.repository.liftSuspensions.mockResolvedValue([{ id: 's1', createdAt: NOW }]);
      t.quarantine.hasReportedCase.mockResolvedValue(true);
      t.activity.recordRequired.mockRejectedValueOnce(new Error('log down'));
      await expect(
        t.service.lift(admin, 'u1', 'Appeal accepted', NOW, { noAuthorityHold: true }),
      ).rejects.toThrow('log down');
      expect(t.repository.liftSuspensions).not.toHaveBeenCalled();
      expect(t.quarantine.releaseAfterLift).not.toHaveBeenCalled();

      await t.service.lift(admin, 'u1', 'Appeal accepted', NOW, { noAuthorityHold: true });
      expect(t.activity.recordRequired).toHaveBeenLastCalledWith(
        admin,
        expect.objectContaining({
          action: 'adult.suspension_lifted',
          details: { reason: 'Appeal accepted', noAuthorityHold: true, hadReportedCase: true },
        }),
      );
      // One entry only: the confirmed lift does not log a second time afterwards.
      expect(t.activity.record).not.toHaveBeenCalled();
    });

    it('refuses a reported case without the confirmation and logs nothing', async () => {
      t.quarantine.hasReportedCase.mockResolvedValue(true);
      await expect(t.service.lift(admin, 'u1', 'Appeal accepted', NOW)).rejects.toMatchObject({
        status: 400,
      });
      expect(t.activity.recordRequired).not.toHaveBeenCalled();
      expect(t.repository.liftSuspensions).not.toHaveBeenCalled();
    });

    it('applies an active one to an app entered later', async () => {
      t.repository.activeSuspension.mockResolvedValue({
        userId: 'u1',
        createdAt: NOW,
        until: null,
        liftedAt: null,
        reason: 'Minor',
        category: 'MINOR',
        sourceApp: 'VIDEOCHAT',
        byId: 'admin',
        reportId: 'r1',
      });
      await t.service.reapply('u1', NOW, ['CRUISING']);
      expect(t.cruising.setSuspension).toHaveBeenCalledWith(
        t.db,
        'u1',
        expect.objectContaining({ at: NOW, until: null, reportId: null }),
      );
      expect(t.videochat.setSuspension).not.toHaveBeenCalled();
    });
  });

  describe('deleted accounts', () => {
    it('keeps only a hash of the email when a shared suspension is in force', async () => {
      const until = new Date(NOW.getTime() + 30 * 24 * HOUR);
      t.repository.activeSuspension.mockResolvedValue({
        createdAt: NOW,
        until,
        liftedAt: null,
        category: 'ILLEGAL',
      });
      await t.service.beforeAccountDeletion('u1', 'Ana.Lopez+x@gmail.com', NOW);
      expect(t.repository.createBannedEmail).toHaveBeenCalledWith({
        emailHash: emailHash(KEY, 'analopez@gmail.com'),
        category: 'ILLEGAL',
        expiresAt: until,
      });
      expect(t.verification.forgetPhoto).not.toHaveBeenCalled();
      // The file is dealt with only after the deletion has committed.
      await t.service.afterAccountDeletion('u1', { photoKey: 'k.webp' } as never, 'a@b.test', NOW);
      expect(t.verification.forgetPhoto).toHaveBeenCalledWith(
        { photoKey: 'k.webp' },
        'a@b.test',
        NOW,
      );
    });

    it('keeps nothing without one', async () => {
      await t.service.beforeAccountDeletion('u1', 'u1@example.com', NOW);
      expect(t.repository.createBannedEmail).not.toHaveBeenCalled();
    });

    it('refuses entry with a matching email, with a neutral message', async () => {
      t.repository.isBannedHash.mockResolvedValue(true);
      await expect(t.service.checkEntry('analopez@gmail.com', NOW)).rejects.toMatchObject({
        status: 403,
        message: BANNED_ENTRY_MESSAGE,
      });
      expect(t.repository.isBannedHash).toHaveBeenCalledWith(
        emailHash(KEY, 'analopez@gmail.com'),
        NOW,
      );
    });

    it('lets the team delete a hash on an accepted appeal, logging no address', async () => {
      await t.service.deleteBannedEmail(admin, 'someone@example.com');
      expect(JSON.stringify(t.activity.record.mock.calls)).not.toContain('someone@example.com');
      t.repository.deleteBannedHash.mockResolvedValue(0);
      await expect(t.service.deleteBannedEmail(admin, 'x@example.com')).rejects.toMatchObject({
        status: 404,
      });
    });
  });
});
