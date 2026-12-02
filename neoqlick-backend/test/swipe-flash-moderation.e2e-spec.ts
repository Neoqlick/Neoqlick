import 'reflect-metadata';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Role } from '../src/generated/prisma/client.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { bootFlash, HOUR, type FlashHarness, type Person } from './flash-harness.js';

const DAY = 24 * HOUR;

describe('Flash moderation, reports & takedowns (A7 & A8 e2e)', () => {
  let h: FlashHarness;
  let admin: Person;
  let png: Buffer;

  beforeAll(async () => {
    h = await bootFlash();
    await h.setStage('FLASH', 'EVERYONE');
    png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 120, g: 80, b: 200 } },
    })
      .png()
      .toBuffer();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.setStage('FLASH', 'EVERYONE');
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('gates member Flash reports on switch & servedAt, hides on MINOR/NON_CONSENSUAL, enforces abuse rule', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const viewer1 = await h.member();
    const viewer2 = await h.member();
    const flash = await h.flash(author);

    // Off switch -> 404
    await h.setStage('FLASH', 'OFF');
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer1.auth)
      .send({ flashId: flash.id, reason: 'MINOR' })
      .expect(404);
    await h.setStage('FLASH', 'EVERYONE');

    // Never opened -> 404
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer1.auth)
      .send({ flashId: flash.id, reason: 'NON_CONSENSUAL' })
      .expect(404);

    // Serve to both viewers
    await h.serve(viewer1, flash.id);
    await h.serve(viewer2, flash.id);

    // STOLEN waits (does not hide)
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer1.auth)
      .send({ flashId: flash.id, reason: 'STOLEN' })
      .expect(204);
    expect((await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } })).status).toBe(
      'LIVE',
    );

    // Viewer1's view is marked reportedAt so circles hide it from viewer1
    const v1Circles = await request(h.server()).get('/v1/swipe/flashes').set(viewer1.auth);
    expect(v1Circles.body.items.map((i: { id: string }) => i.id)).not.toContain(flash.id);

    // NON_CONSENSUAL hides LIVE Flash at once
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer2.auth)
      .send({ flashId: flash.id, reason: 'NON_CONSENSUAL' })
      .expect(204);
    const hidden = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(hidden.status).toBe('HIDDEN');
    expect(hidden.hiddenCause).toBe('REPORT');

    // Admin sees it in /admin/swipe/flashes?status=hidden and can open the file (logged!)
    const queue = await request(h.server())
      .get('/v1/admin/swipe/flashes?status=hidden')
      .set(admin.auth)
      .expect(200);
    expect(queue.body.items.map((i: { id: string }) => i.id)).toContain(flash.id);

    const fileRes = await request(h.server())
      .get(`/v1/admin/swipe/flashes/${flash.id}/file`)
      .set(admin.auth)
      .expect(200);
    expect(fileRes.headers['content-type']).toContain('image/webp');
    const log = await h.prisma.activityLog.findFirst({
      where: { action: 'swipe.flash_opened', targetId: flash.id },
    });
    expect(log).not.toBeNull();

    // Dismissing the NON_CONSENSUAL report auto-restores the Flash (STOLEN is not a hiding reason)
    const ncReport = await h.prisma.swipeReport.findFirstOrThrow({
      where: { flashId: flash.id, reason: 'NON_CONSENSUAL', status: 'OPEN' },
    });
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${ncReport.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    const restored = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(restored.status).toBe('LIVE');
    expect(restored.restoredAt).not.toBeNull();

    // Abuse rule: same reason (NON_CONSENSUAL) after dismissal does NOT re-hide
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer2.auth)
      .send({ flashId: flash.id, reason: 'NON_CONSENSUAL' })
      .expect(204);
    expect((await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } })).status).toBe(
      'LIVE',
    );

    // MINOR always hides even after review
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer2.auth)
      .send({ flashId: flash.id, reason: 'MINOR' })
      .expect(204);
    expect((await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } })).status).toBe(
      'HIDDEN',
    );

    // Confirming MINOR report keeps O7 publishing block past 24 hours
    const minorReport = await h.prisma.swipeReport.findFirstOrThrow({
      where: { flashId: flash.id, reason: 'MINOR', status: 'OPEN' },
    });
    await h.prisma.swipeReport.update({
      where: { id: minorReport.id },
      data: { createdAt: new Date(Date.now() - 30 * HOUR) },
    });
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${minorReport.id}/confirm`)
      .set(admin.auth)
      .expect(204);
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${minorReport.id}/authorities`)
      .set(admin.auth)
      .expect(204);

    // Publishing is blocked (403) because MINOR report is confirmed despite being > 24h old
    const pub = await request(h.server())
      .post('/v1/swipe/flashes')
      .set(author.auth)
      .field('consent', 'true')
      .field('ackScreenshots', 'true')
      .field('viewMode', 'WINDOW')
      .field('audience', 'DECK')
      .attach('file', png, 'photo.png');
    expect(pub.status).toBe(403);
  });

  it('handles takedowns by Flash ref (O3), open-case with null reporter, remove/release/preserve, and 90-day expiry', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const flash = await h.flash(author);

    // Anonymous STOLEN takedown hides LIVE Flash (O3)
    const td = await request(h.server())
      .post('/v1/swipe/takedown')
      .send({
        email: 'claimant@example.com',
        photoRef: flash.ref,
        reason: 'STOLEN',
        details: 'This Flash uses my photograph without permission.',
        locale: 'en',
      })
      .expect(200);
    expect(td.body.id).toBeTruthy();

    const afterTd = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(afterTd.status).toBe('HIDDEN');
    expect(afterTd.hiddenCause).toBe('TAKEDOWN');

    // Open a report case from the takedown -> reporterId is null, GET /admin/swipe/reports returns reporter: null
    const opened = await request(h.server())
      .post(`/v1/admin/swipe/takedowns/${td.body.id}/open-case`)
      .set(admin.auth)
      .expect(201);
    const reportsRes = await request(h.server())
      .get('/v1/admin/swipe/reports?status=OPEN')
      .set(admin.auth)
      .expect(200);
    const created = reportsRes.body.items.find(
      (r: { id: string }) => r.id === opened.body.reportId,
    );
    expect(created).toBeTruthy();
    expect(created.reporter).toBeNull();
    expect(created.flash.ref).toBe(flash.ref);

    // Closing the takedown does not release while the opened report is still OPEN
    await request(h.server())
      .post(`/v1/admin/swipe/takedowns/${td.body.id}`)
      .set(admin.auth)
      .send({ remove: false })
      .expect(204);

    // Simulate Flash expiring while report is open -> becomes HELD
    await h.prisma.swipeFlash.update({
      where: { id: flash.id },
      data: { status: 'HELD', endedAt: new Date(Date.now() - 95 * DAY) },
    });

    // Release refuses while open case exists
    await request(h.server())
      .post(`/v1/admin/swipe/flashes/${flash.id}/release`)
      .set(admin.auth)
      .expect(409);

    // 90-day auto-expiry in flashCatchUp closes non-serious (STOLEN) report as EXPIRED and releases Flash
    const life = h.app.get(SwipeFlashLifeService);
    const counts = await life.flashCatchUp();
    expect(counts.expiredReports).toBe(1);
    expect(counts.released90d).toBe(1);

    const reportAfter = await h.prisma.swipeReport.findUniqueOrThrow({
      where: { id: opened.body.reportId },
    });
    expect(reportAfter.status).toBe('EXPIRED');
    const flashAfter = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(flashAfter.status).toBe('EXPIRED');
    expect(flashAfter.storageKey).toBeNull();
  });

  it('removes a Flash (serious keeps file 30d & blocks hash, unblock works, preserve blocks deletion)', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const flash = await h.flash(author);

    // Preserve on -> prevents file deletion even on non-serious remove
    await request(h.server())
      .post(`/v1/admin/swipe/flashes/${flash.id}/preserve`)
      .set(admin.auth)
      .send({ on: true, note: 'Authority request #42' })
      .expect(204);

    // Serious remove keeps file for 30 days and blocks hash by default
    await request(h.server())
      .post(`/v1/admin/swipe/flashes/${flash.id}/remove`)
      .set(admin.auth)
      .send({ reason: 'Non-consensual content', category: 'NON_CONSENSUAL' })
      .expect(204);

    const removed = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(removed.status).toBe('REMOVED');
    expect(removed.storageKey).not.toBeNull();
    expect(removed.fileKeepUntil).not.toBeNull();
    expect(removed.preserve).toBe(true);

    const blocked = await h.prisma.swipeBlockedHash.findUnique({ where: { hash: removed.hash } });
    expect(blocked).not.toBeNull();

    // Unblock hash
    await request(h.server())
      .delete(`/v1/admin/swipe/blocked-hashes/${removed.hash}`)
      .set(admin.auth)
      .expect(204);
    expect(
      await h.prisma.swipeBlockedHash.findUnique({ where: { hash: removed.hash } }),
    ).toBeNull();
  });

  it('never auto-expires serious reports (O8), holds HIDDEN on ACTIONED without remove, and handles parallel report + delete', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const viewer = await h.member();

    // O8: serious report (MINOR) on HELD Flash > 90 days stays OPEN and keeps file
    const heldFlash = await h.flash(author);
    await h.serve(viewer, heldFlash.id);
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ flashId: heldFlash.id, reason: 'MINOR' })
      .expect(204);
    await h.prisma.swipeFlash.update({
      where: { id: heldFlash.id },
      data: { status: 'HELD', endedAt: new Date(Date.now() - 120 * DAY) },
    });
    const life = h.app.get(SwipeFlashLifeService);
    const counts = await life.flashCatchUp();
    expect(counts.expiredReports ?? 0).toBe(0);
    const seriousStillHeld = await h.prisma.swipeFlash.findUniqueOrThrow({
      where: { id: heldFlash.id },
    });
    expect(seriousStillHeld.status).toBe('HELD');
    expect(seriousStillHeld.storageKey).not.toBeNull();

    // ACTIONED without remove on HIDDEN Flash switches hiddenCause to TEAM so a later dismiss cannot auto-restore
    const f2 = await h.flash(author);
    const viewer2 = await h.member();
    await h.serve(viewer2, f2.id);
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer2.auth)
      .send({ flashId: f2.id, reason: 'NON_CONSENSUAL' })
      .expect(204);
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer2.auth)
      .send({ flashId: f2.id, reason: 'SPAM' })
      .expect(204);
    const nc = await h.prisma.swipeReport.findFirstOrThrow({
      where: { flashId: f2.id, reason: 'NON_CONSENSUAL' },
    });
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${nc.id}/action`)
      .set(admin.auth)
      .send({ removeFlash: false, blockImage: false })
      .expect(204);
    const spam = await h.prisma.swipeReport.findFirstOrThrow({
      where: { flashId: f2.id, reason: 'SPAM' },
    });
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${spam.id}/dismiss`)
      .set(admin.auth)
      .expect(204);
    const f2After = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: f2.id } });
    expect(f2After.status).toBe('HIDDEN');
    expect(f2After.hiddenCause).toBe('TEAM');

    // Parallel report + author delete on same Flash completes cleanly without deadlock
    const f3 = await h.flash(author);
    await h.serve(viewer2, f3.id);
    const [repRes, delRes] = await Promise.all([
      request(h.server())
        .post('/v1/swipe/reports')
        .set(viewer2.auth)
        .send({ flashId: f3.id, reason: 'MINOR' }),
      request(h.server()).delete(`/v1/swipe/flashes/${f3.id}`).set(author.auth),
    ]);
    expect([204, 404]).toContain(repRes.status);
    expect(delRes.status).toBe(204);
  });
});
