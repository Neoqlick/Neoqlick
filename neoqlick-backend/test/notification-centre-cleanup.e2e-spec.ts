import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationsCleanupService } from '../src/modules/notifications/notifications-cleanup.service.js';
import { boot, type Harness } from './notification-centre-harness.js';

const DAY = 24 * 60 * 60 * 1000;

/** The hourly cleanup: the centre's expired entries and, until the contract step, the old Cruising table's 30 days. */
describe('Notification centre: cleanup (e2e)', () => {
  let h: Harness;
  let cleanup: NotificationsCleanupService;

  beforeAll(async () => {
    h = await boot();
    await h.forget();
    cleanup = h.app.get(NotificationsCleanupService);
  });

  afterAll(async () => {
    await h.close();
  });

  it('deletes the expired entries and the old Cruising rows past 30 days, and nothing newer', async () => {
    const me = await h.member('Cleaned');
    const now = new Date();
    const old = new Date(now.getTime() - 31 * DAY);
    const fresh = new Date(now.getTime() - 29 * DAY);
    await h.prisma.notification.createMany({
      data: [
        {
          userId: me.id,
          app: 'SWIPE',
          kind: 'MATCH',
          createdAt: old,
          expiresAt: new Date(now.getTime() - DAY),
        },
        {
          userId: me.id,
          app: 'SWIPE',
          kind: 'MATCH',
          createdAt: fresh,
          expiresAt: new Date(now.getTime() + DAY),
        },
      ],
    });
    await h.prisma.cruisingNotification.createMany({
      data: [
        { userId: me.id, kind: 'MESSAGE', createdAt: old },
        { userId: me.id, kind: 'MESSAGE', createdAt: fresh },
      ],
    });
    await cleanup.cleanup(now);
    expect(await h.prisma.notification.count({ where: { userId: me.id } })).toBe(1);
    const left = await h.prisma.cruisingNotification.findMany({ where: { userId: me.id } });
    expect(left.map((row) => row.createdAt.getTime())).toEqual([fresh.getTime()]);
  });
});
