import 'reflect-metadata';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Role } from '../src/generated/prisma/client.js';
import { PasswordService } from '../src/modules/auth/password.service.js';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { bootFlash, type FlashHarness, type Person } from './flash-harness.js';

describe('Flash notices, appeals, suspensions, metrics, highlights & held cases (e2e)', () => {
  let h: FlashHarness;
  let admin: Person;
  let png: Buffer;

  beforeAll(async () => {
    h = await bootFlash();
    png = await sharp({
      create: { width: 600, height: 500, channels: 3, background: { r: 80, g: 140, b: 220 } },
    })
      .png()
      .toBuffer();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    h.arrange();
    await h.prisma.swipeHeldCase.deleteMany();
    await h.prisma.swipeSocialDay.deleteMany();
    await h.clean();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('creates automatic hide notice with null reason, allows appealing while suspended/off, and restores Flash on accept', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const viewer = await h.member();
    const flash = await h.flash(author);
    await h.serve(viewer, flash.id);

    // Automatic hide on NON_CONSENSUAL report -> notice with automatic=true and reason=null
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(viewer.auth)
      .send({ flashId: flash.id, reason: 'NON_CONSENSUAL' })
      .expect(204);

    // The member can read notices & appeal
    const noticesRes = await request(h.server())
      .get('/v1/swipe/notices')
      .set(author.auth)
      .expect(200);
    expect(noticesRes.body.items).toHaveLength(1);
    expect(noticesRes.body.items[0]).toMatchObject({
      kind: 'FLASH_HIDDEN',
      flashRef: flash.ref,
      automatic: true,
      reason: null,
    });

    // Admin removes Flash (blocking its hash) and closes report
    const rep = await h.prisma.swipeReport.findFirstOrThrow({ where: { flashId: flash.id } });
    await request(h.server())
      .post(`/v1/admin/swipe/reports/${rep.id}/action`)
      .set(admin.auth)
      .send({ removeFlash: true, blockImage: true })
      .expect(204);

    const notices2 = await request(h.server())
      .get('/v1/swipe/notices')
      .set(author.auth)
      .expect(200);
    const removedNotice = notices2.body.items.find(
      (n: { kind: string }) => n.kind === 'FLASH_REMOVED',
    );
    expect(removedNotice).toBeTruthy();

    // Member appeals the FLASH_REMOVED notice
    const appealRes = await request(h.server())
      .post('/v1/swipe/appeals')
      .set(author.auth)
      .send({ noticeId: removedNotice.id, message: 'This is my own photo, please restore it.' })
      .expect(201);

    // Duplicate appeal -> 409
    await request(h.server())
      .post('/v1/swipe/appeals')
      .set(author.auth)
      .send({ noticeId: removedNotice.id, message: 'Duplicate' })
      .expect(409);

    // Admin lists open appeals and accepts it -> unblocks hash and restores Flash to LIVE!
    const adminAppeals = await request(h.server())
      .get('/v1/admin/swipe/appeals?status=OPEN')
      .set(admin.auth)
      .expect(200);
    expect(adminAppeals.body.items.map((a: { id: string }) => a.id)).toContain(appealRes.body.id);

    await request(h.server())
      .post(`/v1/admin/swipe/appeals/${appealRes.body.id}/accept`)
      .set(admin.auth)
      .send({ answer: 'Confirmed yours, restored.' })
      .expect(204);

    const restored = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(restored.status).toBe('LIVE');
    expect(
      await h.prisma.swipeBlockedHash.findUnique({ where: { hash: restored.hash } }),
    ).toBeNull();

    // GDPR export includes notices & appeals
    const exp = await request(h.server()).get('/v1/auth/me/export').set(author.auth).expect(200);
    expect(exp.body.swipe.notices.length).toBeGreaterThanOrEqual(2);
    expect(exp.body.swipe.appeals).toHaveLength(1);
  });

  it('holds Flashes on serious suspension, hides on non-serious suspension, lifts via appeal, and reports stats/health', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const flash = await h.flash(author);

    // Non-serious suspension hides LIVE Flash with cause SUSPENSION
    await request(h.server())
      .post(`/v1/admin/swipe/users/${author.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Spam behavior', duration: '24h', category: 'SPAM' })
      .expect(204);

    const afterNonSerious = await h.prisma.swipeFlash.findUniqueOrThrow({
      where: { id: flash.id },
    });
    expect(afterNonSerious.status).toBe('HIDDEN');
    expect(afterNonSerious.hiddenCause).toBe('SUSPENSION');

    // Serious suspension moves Flashes with a file to HELD (fileKeepUntil null)
    await request(h.server())
      .post(`/v1/admin/swipe/users/${author.id}/suspend`)
      .set(admin.auth)
      .send({ reason: 'Serious breach', duration: '7d', category: 'ILLEGAL' })
      .expect(204);

    const afterSerious = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id: flash.id } });
    expect(afterSerious.status).toBe('HELD');

    // Suspended user can still read notices & appeal suspension -> accepting lifts shared suspension
    const notices = await request(h.server()).get('/v1/swipe/notices').set(author.auth).expect(200);
    const suspNotice = notices.body.items.find((n: { kind: string }) => n.kind === 'SUSPENDED');
    expect(suspNotice).toBeTruthy();

    const appeal = await request(h.server())
      .post('/v1/swipe/appeals')
      .set(author.auth)
      .send({ noticeId: suspNotice.id, message: 'Mistaken identity' })
      .expect(201);

    await request(h.server())
      .post(`/v1/admin/swipe/appeals/${appeal.body.id}/accept`)
      .set(admin.auth)
      .send({ answer: 'Lifted' })
      .expect(204);

    const profileAfter = await h.prisma.swipeProfile.findUniqueOrThrow({
      where: { userId: author.id },
    });
    expect(profileAfter.suspendedAt).toBeNull();

    // Admin social stats & health endpoints respond 200
    const stats = await request(h.server())
      .get('/v1/admin/swipe/social/stats')
      .set(admin.auth)
      .expect(200);
    expect(Array.isArray(stats.body.items)).toBe(true);

    const health = await request(h.server())
      .get('/v1/admin/swipe/social/health')
      .set(admin.auth)
      .expect(200);
    expect(health.body.heldFlashes).toBeGreaterThanOrEqual(1);
  });

  it('supports album highlights (Destacadas) on PATCH /swipe/photos/:id and GET /swipe/people/:username', async () => {
    const owner = await h.member();
    const visitor = await h.member();

    // Upload one public photo (so profile is visible) and one album photo
    await request(h.server())
      .post('/v1/swipe/photos')
      .set(owner.auth)
      .field('consent', 'true')
      .field('album', 'false')
      .attach('file', png, 'pub.png')
      .expect(201);

    const png2 = await sharp({
      create: { width: 600, height: 500, channels: 3, background: { r: 220, g: 40, b: 90 } },
    })
      .png()
      .toBuffer();
    const albRes = await request(h.server())
      .post('/v1/swipe/photos')
      .set(owner.auth)
      .field('consent', 'true')
      .field('album', 'true')
      .attach('file', png2, 'alb.png')
      .expect(201);
    const albId = albRes.body.id as string;

    // Highlight album photo
    const patched = await request(h.server())
      .patch(`/v1/swipe/photos/${albId}`)
      .set(owner.auth)
      .send({ highlight: true })
      .expect(200);
    expect(patched.body.highlight).toBe(true);

    // Visitor sees highlight on owner's profile page and can fetch its image file
    const page = await request(h.server())
      .get(`/v1/swipe/people/${owner.nickname}`)
      .set(visitor.auth)
      .expect(200);
    expect(page.body.highlights.map((p: { id: string }) => p.id)).toContain(albId);

    await request(h.server()).get(`/v1/swipe/photos/${albId}/file`).set(visitor.auth).expect(200);

    // Moving out of album clears highlight automatically
    const movedOut = await request(h.server())
      .patch(`/v1/swipe/photos/${albId}`)
      .set(owner.auth)
      .send({ album: false })
      .expect(200);
    expect(movedOut.body.inAlbum).toBe(false);
    expect(movedOut.body.highlight).toBe(false);
  });

  it('detaches SwipeHeldCase atomically on account deletion, protects file from orphan sweep, and supports admin decide/preserve', async () => {
    admin = await h.member({ role: Role.ADMIN });
    const author = await h.member();
    const reporter = await h.member();
    const mentioned = await h.member();
    const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
    const flash = await h.flash(author, {
      stickers: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          type: 'POLL',
          prompt: 'Tea or coffee?',
          options: ['Tea', 'Coffee'],
          ...at,
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'MENTION',
          userId: mentioned.id,
          ...at,
        },
      ],
    });
    await h.serve(reporter, flash.id);

    // Open serious MINOR report on author's Flash
    await request(h.server())
      .post('/v1/swipe/reports')
      .set(reporter.auth)
      .send({ flashId: flash.id, reason: 'MINOR' })
      .expect(204);

    // Admin deletes author's account -> detaches SwipeHeldCase!
    await request(h.server()).delete(`/v1/admin/users/${author.id}`).set(admin.auth).expect(204);

    // Flash row cascaded away, but SwipeHeldCase exists with the file key
    expect(await h.prisma.swipeFlash.findUnique({ where: { id: flash.id } })).toBeNull();
    const casesRes = await request(h.server())
      .get('/v1/admin/swipe/held-cases')
      .set(admin.auth)
      .expect(200);
    const held = casesRes.body.items.find((c: { flashRef: string }) => c.flashRef === flash.ref);
    expect(held).toBeTruthy();
    expect(held.hasFile).toBe(true);
    // The team reads what the stickers said, and a held case keeps no mention.
    expect(held.stickers.map((sticker: { type: string }) => sticker.type)).toEqual(['POLL']);
    expect(held.stickers[0].prompt).toBe('Tea or coffee?');
    for (const key of ['x', 'y', 'scale', 'rotation']) {
      expect(held.stickers[0]).not.toHaveProperty(key);
    }
    expect(JSON.stringify(held)).not.toContain(mentioned.id);

    // Orphan sweep must NOT delete the file referenced by SwipeHeldCase
    const life = h.app.get(SwipeFlashLifeService);
    await life.sweepOrphans(new Date(Date.now() + 48 * 60 * 60 * 1000));

    // Moderator opens held case file -> logged as swipe.held_case_opened and returns WebP
    const fileRes = await request(h.server())
      .get(`/v1/admin/swipe/held-cases/${held.id}/file`)
      .set(admin.auth)
      .expect(200);
    expect(fileRes.headers['content-type']).toContain('image/webp');
    expect(
      await h.prisma.activityLog.findFirst({
        where: { action: 'swipe.held_case_opened', targetId: held.id },
      }),
    ).not.toBeNull();

    // Decide NO_ACTION -> deletes file at once
    await request(h.server())
      .post(`/v1/admin/swipe/held-cases/${held.id}/decide`)
      .set(admin.auth)
      .send({ decision: 'NO_ACTION' })
      .expect(204);

    await request(h.server())
      .get(`/v1/admin/swipe/held-cases/${held.id}/file`)
      .set(admin.auth)
      .expect(404);
  });

  it('nulls reporterId on Flash reports when reporter deletes their account and detaches held cases via DELETE /auth/me', async () => {
    const author = await h.member();
    const reporter = await h.member();
    const passwordHash = await h.app.get(PasswordService).hash('Password123!');
    await h.prisma.user.updateMany({
      where: { id: { in: [author.id, reporter.id] } },
      data: { passwordHash },
    });
    const flash = await h.flash(author);
    await h.serve(reporter, flash.id);

    await request(h.server())
      .post('/v1/swipe/reports')
      .set(reporter.auth)
      .send({ flashId: flash.id, reason: 'MINOR' })
      .expect(204);

    // Reporter deletes their own account -> report stays with reporterId = null and NO held case
    await request(h.server())
      .delete('/v1/auth/me')
      .set(reporter.auth)
      .send({ password: 'Password123!' })
      .expect(204);

    const remainingReport = await h.prisma.swipeReport.findFirstOrThrow({
      where: { flashId: flash.id },
    });
    expect(remainingReport.reporterId).toBeNull();
    expect(await h.prisma.swipeHeldCase.count({ where: { flashRef: flash.ref } })).toBe(0);

    // Now author deletes their own account via DELETE /auth/me -> detaches SwipeHeldCase!
    await request(h.server())
      .delete('/v1/auth/me')
      .set(author.auth)
      .send({ password: 'Password123!' })
      .expect(204);

    const held = await h.prisma.swipeHeldCase.findFirst({ where: { flashRef: flash.ref } });
    expect(held).not.toBeNull();
    expect(held?.storageKey).not.toBeNull();
  });
});
