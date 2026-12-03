import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { bootHidden, STATES, type Hidden, type State } from './hidden-harness.js';
import { SwipeNoticesService } from '../src/modules/swipe/swipe-notices.service.js';

/**
 * "What is hidden stays hidden": the table state x event, cell by cell. Each
 * block is one row of the table; each `it` is one of its cells.
 */
describe('Swipe: what is hidden stays hidden (e2e)', () => {
  let h: Hidden;

  beforeAll(async () => {
    h = await bootHidden();
  });

  afterAll(async () => {
    await h.close();
  });

  async function pair(owner: { id: string }, hash: string) {
    return [await h.mk(owner.id, { hash }), await h.mk(owner.id, { hash })] as const;
  }

  /** How many notices of a kind the decisions recorded (the owner is told through the notice). */
  function notices() {
    const spy = vi.spyOn(h.app.get(SwipeNoticesService), 'recordNotice');
    return (kind: string) => spy.mock.calls.filter((call) => call[0].kind === kind).length;
  }

  describe('report of a reason that hides at once (MINOR, NON_CONSENSUAL, STOLEN)', () => {
    const expected: Record<State, { http: number; look: object }> = {
      PENDING: { http: 204, look: { status: 'HIDDEN' } },
      LIVE: { http: 204, look: { status: 'HIDDEN' } },
      HIDDEN_CASE: { http: 204, look: { status: 'HIDDEN' } },
      HIDDEN_TEAM: { http: 204, look: { status: 'HIDDEN', hiddenByTeam: true } },
      REJECTED: { http: 404, look: { status: 'REJECTED' } },
      KEPT: { http: 404, look: { status: 'HIDDEN', kept: true } },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('rh');
        const photo = await h.build(state, owner, reporter);
        const before = await h.prisma.swipeReport.count({ where: { photoId: photo.id } });
        const second = await h.member('rh2');
        const res = await h.report(second, photo.id, 'MINOR');
        expect(res.status).toBe(expected[state].http);
        expect(await h.look(photo.id)).toMatchObject(expected[state].look);
        const made = expected[state].http === 204;
        expect(await h.prisma.swipeReport.count({ where: { photoId: photo.id } })).toBe(
          before + (made ? 1 : 0),
        );
        // A refused report left no row about the pair either (nobody can tell from it).
        expect((await h.row(second.id, owner.id)) !== null).toBe(made);
      });
    }

    for (const reason of ['NON_CONSENSUAL', 'STOLEN'] as const) {
      it(`${reason} hides a live photo and tells the team like MINOR does`, async () => {
        const { owner, reporter } = await h.people('rr');
        const photo = await h.mk(owner.id);
        h.sent.length = 0;
        await h.report(reporter, photo.id, reason).expect(204);
        expect((await h.look(photo.id))?.status).toBe('HIDDEN');
        await vi.waitFor(() => expect(h.sent.length).toBe(1));
        expect(h.sent[0]?.subject).toMatch(
          reason === 'STOLEN' ? /reported as stolen/ : /non-consensual/,
        );
      });
    }
  });

  describe('report of another reason', () => {
    const expected: Record<State, { status: string; http: number }> = {
      PENDING: { status: 'PENDING', http: 204 },
      LIVE: { status: 'LIVE', http: 204 },
      HIDDEN_CASE: { status: 'HIDDEN', http: 204 },
      HIDDEN_TEAM: { status: 'HIDDEN', http: 204 },
      REJECTED: { status: 'REJECTED', http: 404 },
      KEPT: { status: 'HIDDEN', http: 404 },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('rs');
        const photo = await h.build(state, owner, reporter);
        const second = await h.member('rs2');
        const res = await h.report(second, photo.id, 'SPAM');
        expect(res.status).toBe(expected[state].http);
        expect((await h.look(photo.id))?.status).toBe(expected[state].status);
      });
    }
  });

  describe('removal request by reference', () => {
    const expected: Record<State, object> = {
      PENDING: { status: 'HIDDEN' },
      LIVE: { status: 'HIDDEN' },
      HIDDEN_CASE: { status: 'HIDDEN' },
      HIDDEN_TEAM: { status: 'HIDDEN', hiddenByTeam: true },
      REJECTED: { status: 'REJECTED' },
      KEPT: { status: 'HIDDEN', kept: true },
    };
    for (const state of STATES) {
      it(`${state}: the case is linked, the hide follows`, async () => {
        const { owner, reporter } = await h.people('tk');
        const photo = await h.build(state, owner, reporter);
        const id = await h.takedown(photo.ref, 'OTHER');
        const linked = await h.prisma.swipeTakedown.findUniqueOrThrow({ where: { id } });
        expect(linked.photoId).toBe(photo.id);
        expect(await h.look(photo.id)).toMatchObject(expected[state]);
      });
    }
  });

  describe('dismiss a report, no other case open', () => {
    /** What the photo is afterwards: null when the row and the file are gone. */
    const expected: Record<State, string | null> = {
      PENDING: 'PENDING',
      LIVE: 'LIVE',
      HIDDEN_CASE: 'LIVE',
      HIDDEN_TEAM: 'HIDDEN',
      REJECTED: 'REJECTED',
      KEPT: null,
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('ds');
        const photo = await h.build(state, owner, reporter, { withCase: true });
        const report = await h.openCase(photo.id);
        const hadFile = (await h.look(photo.id))?.file;
        await h.adm(`reports/${report.id}/dismiss`).expect(204);
        // Its owner had deleted it while the case was open: the row and the file go.
        expect((await h.look(photo.id))?.status ?? null).toBe(expected[state]);
        expect((await h.storage.size(photo.storageKey)) !== undefined).toBe(
          hadFile === true && expected[state] !== null,
        );
      });
    }

    it('a photo nobody approved comes back LIVE, like one a person approved', async () => {
      const { owner, reporter } = await h.people('dr');
      const never = await h.build('HIDDEN_CASE', owner, reporter, { reviewed: false });
      const approved = await h.build('HIDDEN_CASE', owner, reporter, { reviewed: true });
      await h.adm(`reports/${(await h.openCase(never.id)).id}/dismiss`).expect(204);
      await h.adm(`reports/${(await h.openCase(approved.id)).id}/dismiss`).expect(204);
      expect((await h.look(never.id))?.status).toBe('LIVE');
      expect((await h.look(approved.id))?.status).toBe('LIVE');
    });

    it('KEPT after a team hide: nothing would have restored it, so nothing deletes it', async () => {
      const { owner, reporter } = await h.people('dk');
      const photo = await h.build('KEPT', owner, reporter, { withCase: false });
      const other = await h.member('dk2');
      // A report cannot be made about a kept photo: the case is a row the team knew about.
      const report = await h.prisma.swipeReport.create({
        data: { reporterId: other.id, reportedId: owner.id, photoId: photo.id, reason: 'SPAM' },
      });
      await h.adm(`reports/${report.id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toMatchObject({
        status: 'HIDDEN',
        kept: true,
        hiddenByTeam: true,
      });
    });
  });

  describe('dismiss while another case is open', () => {
    for (const state of ['HIDDEN_CASE', 'KEPT'] as const) {
      it(`${state}: stays until the last one is decided`, async () => {
        const { owner, reporter } = await h.people('d2');
        const photo = await h.build(state, owner, reporter, { withCase: true });
        const other = await h.member('d2b');
        const second = await h.prisma.swipeReport.create({
          data: {
            reporterId: other.id,
            reportedId: owner.id,
            photoId: photo.id,
            reason: 'NON_CONSENSUAL',
          },
        });
        await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
        expect((await h.look(photo.id))?.status).toBe('HIDDEN');
        await h.adm(`reports/${second.id}/dismiss`).expect(204);
        expect((await h.look(photo.id))?.status ?? null).toBe(state === 'KEPT' ? null : 'LIVE');
      });
    }

    it('a removal request closed with nothing to remove restores like a dismissed report', async () => {
      const { owner, reporter } = await h.people('dt');
      const photo = await h.mk(owner.id);
      const first = await h.takedown(photo.ref, 'OTHER');
      expect((await h.look(photo.id))?.status).toBe('HIDDEN');
      await h.report(reporter, photo.id, 'STOLEN').expect(204);
      await h.adm(`takedowns/${first}`, { remove: false }).expect(204);
      expect((await h.look(photo.id))?.status).toBe('HIDDEN');
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });

    it('a case that never hid (SPAM) open does not keep a photo hidden by another case', async () => {
      const { owner, reporter } = await h.people('ds2');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      await h.report(await h.member('ds2b'), photo.id, 'SPAM').expect(204);
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      // The first report to be found open is the MINOR one: its dismissal is what restores.
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });
  });

  describe('a closing brings back only what its kind hides', () => {
    for (const reason of ['SPAM', 'HARASSMENT', 'ILLEGAL', 'OTHER'] as const) {
      it(`${reason} dismissed restores nothing: a photo whose hiding report went with its author stays hidden`, async () => {
        const { owner, reporter } = await h.people('ck');
        const photo = await h.build('HIDDEN_CASE', owner, reporter);
        await h.prisma.user.delete({ where: { id: reporter.id } });
        expect(await h.prisma.swipeReport.count({ where: { photoId: photo.id } })).toBe(0);
        await h.report(await h.member('ckb'), photo.id, reason).expect(204);
        await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: false });
      });
    }

    for (const reason of ['SPAM', 'HARASSMENT', 'ILLEGAL', 'OTHER'] as const) {
      it(`a LIVE photo with ${reason} open that its owner deletes is let go when it is dismissed`, async () => {
        const { owner, reporter } = await h.people('cl');
        const photo = await h.mk(owner.id, { hash: '0f0f0f0f12121212' });
        const copy = await h.mk(owner.id, { hash: '0f0f0f0f12121212' });
        await h.report(reporter, photo.id, reason).expect(204);
        await h.ownerDelete(owner, photo.id).expect(204);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
        await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
        expect(await h.look(photo.id)).toBeNull();
        expect((await h.look(copy.id))?.status).toBe('LIVE');
      });
    }

    it('a deleted photo is kept while any other case is open, and while the team holds it', async () => {
      const { owner, reporter } = await h.people('cm');
      const photo = await h.mk(owner.id);
      await h.report(reporter, photo.id, 'MINOR').expect(204);
      await h.report(await h.member('cmb'), photo.id, 'SPAM').expect(204);
      await h.ownerDelete(owner, photo.id).expect(204);
      await h.adm(`reports/${(await h.openCase(photo.id, 'MINOR')).id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toBeNull();

      const held = await h.build('HIDDEN_TEAM', owner, reporter, { withCase: true });
      await h.ownerDelete(owner, held.id).expect(204);
      await h.adm(`reports/${(await h.openCase(held.id)).id}/dismiss`).expect(204);
      expect(await h.look(held.id)).toMatchObject({ status: 'HIDDEN', kept: true });
    });

    it('a decision after the job makes the row one that stays', async () => {
      const { owner, reporter } = await h.people('cn');
      const photo = await h.mk(owner.id);
      await h.report(reporter, photo.id, 'MINOR').expect(204);
      await h.report(await h.member('cnb'), photo.id, 'MINOR').expect(204);
      await h.ownerDelete(owner, photo.id).expect(204);
      await h.swipe.purgeKeptPhotos(new Date(Date.now() + 31 * 24 * 60 * 60 * 1000));
      const [first, second] = await h.prisma.swipeReport.findMany({
        where: { photoId: photo.id },
        orderBy: { createdAt: 'asc' },
      });
      await h.adm(`reports/${first!.id}/action`, { removePhoto: true }).expect(204);
      await h.adm(`reports/${second!.id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('REJECTED');
    });

    it('STOLEN dismissed does restore: it is a case that hides', async () => {
      const { owner, reporter } = await h.people('ck2');
      const photo = await h.build('HIDDEN_CASE', owner, reporter, { reason: 'STOLEN' });
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });

    it('a case of another kind than the group never restores the copies (STOLEN dismissed)', async () => {
      const { owner, reporter } = await h.people('ck5');
      const x = await h.mk(owner.id, { hash: '7777000011112222' });
      const y = await h.mk(owner.id, { hash: '7777000011112222' });
      // y was hidden with x by a MINOR report whose author then went: nothing holds it but the hide.
      await h.report(reporter, x.id, 'MINOR').expect(204);
      await h.prisma.user.delete({ where: { id: reporter.id } });
      await h.report(await h.member('ck5b'), x.id, 'STOLEN').expect(204);
      await h.adm(`reports/${(await h.openCase(x.id)).id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('LIVE');
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
    });

    it('a STOLEN case about a copy does not hold the original: only its own kind of group does', async () => {
      const { owner, reporter } = await h.people('ck6');
      const x = await h.mk(owner.id, { hash: '3333000011112222' });
      const y = await h.mk(owner.id, { hash: '3333000011112222' });
      await h.report(reporter, x.id, 'MINOR').expect(204);
      await h.report(await h.member('ck6b'), y.id, 'STOLEN').expect(204);
      await h.adm(`reports/${(await h.openCase(x.id, 'MINOR')).id}/dismiss`).expect(204);
      expect((await h.look(x.id))?.status).toBe('LIVE');
      // The copy is still held by its own case.
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
    });

    it('a removal request closed with nothing to remove brings its photo back', async () => {
      const { owner } = await h.people('ck7');
      const photo = await h.mk(owner.id);
      const id = await h.takedown(photo.ref, 'OTHER');
      expect((await h.look(photo.id))?.status).toBe('HIDDEN');
      await h.adm(`takedowns/${id}`, { remove: false }).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });

    it('a team publish still brings that photo back', async () => {
      const { owner, reporter } = await h.people('ck3');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      await h.prisma.user.delete({ where: { id: reporter.id } });
      await h.adm(`photos/${photo.id}/approve`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });

    it('an old PENDING photo is not published by approve, with a report open or not (only a HIDDEN one is)', async () => {
      const { owner, reporter } = await h.people('ck4');
      const photo = await h.mk(owner.id, { status: 'PENDING', reviewed: false });
      await h.prisma.swipeReport.create({
        data: { reporterId: reporter.id, reportedId: owner.id, photoId: photo.id, reason: 'MINOR' },
      });
      const res = await h.adm(`photos/${photo.id}/approve`).expect(409);
      expect(res.body.code).toBe('PHOTO_CHANGED');
      expect((await h.look(photo.id))?.status).toBe('PENDING');
    });
  });

  describe('a decision against an image covers its group, whoever deleted what', () => {
    it('rejecting from the photos tab, with the report still open: dismissing it brings nothing back', async () => {
      const { owner, reporter } = await h.people('gp');
      const [x, y] = await pair(owner, '1111222233334444');
      await h.report(reporter, x.id, 'MINOR').expect(204);
      expect((await h.look(y.id))?.status).toBe('HIDDEN');
      await h.adm(`photos/${x.id}/reject`, { reason: 'No' }).expect(204);
      await h.adm(`reports/${(await h.openCase(x.id)).id}/dismiss`).expect(204);
      expect(await h.look(y.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      expect((await h.look(x.id))?.status).toBe('REJECTED');
    });

    it('its owner deleted the first: acting on one of two reports and dismissing the other leaves the copy hidden', async () => {
      const { owner, reporter } = await h.people('gq');
      const [x, y] = await pair(owner, '5555666677778888');
      await h.report(reporter, x.id, 'MINOR').expect(204);
      await h.report(await h.member('gqb'), x.id, 'MINOR').expect(204);
      await h.ownerDelete(owner, x.id).expect(204);
      const [first, second] = await h.prisma.swipeReport.findMany({
        where: { photoId: x.id },
        orderBy: { createdAt: 'asc' },
      });
      await h.adm(`reports/${first!.id}/action`, { suspend: '24h' }).expect(204);
      await h.adm(`reports/${second!.id}/dismiss`).expect(204);
      expect(await h.look(y.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
    });

    it('a copy its owner deleted is held too: the dismissal of the open report does not delete it', async () => {
      const { owner, reporter } = await h.people('gd');
      const [x, y] = await pair(owner, '4444555566667777');
      await h.report(reporter, x.id, 'MINOR').expect(204);
      await h.ownerDelete(owner, y.id).expect(204);
      await h.adm(`photos/${x.id}/reject`, { reason: 'No' }).expect(204);
      await h.adm(`reports/${(await h.openCase(x.id)).id}/dismiss`).expect(204);
      expect(await h.look(y.id)).toMatchObject({
        status: 'HIDDEN',
        kept: true,
        hiddenByTeam: true,
      });
    });

    it('with the image blocked the copies are hidden and held, without it they stay as they are', async () => {
      const { owner, reporter } = await h.people('gb');
      const [x, live] = await pair(owner, '9999aaaabbbbcccc');
      const pending = await h.mk(owner.id, {
        hash: '9999aaaabbbbcccc',
        status: 'PENDING',
        reviewed: false,
      });
      // SPAM hides nothing, so the copies are all shown when the team decides.
      await h.report(reporter, x.id, 'SPAM').expect(204);
      await h
        .adm(`reports/${(await h.openCase(x.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect((await h.look(live.id))?.status).toBe('LIVE');
      expect((await h.look(pending.id))?.status).toBe('PENDING');
      await h.report(reporter, live.id, 'SPAM').expect(204);
      await h
        .adm(`reports/${(await h.openCase(live.id)).id}/action`, {
          removePhoto: true,
          blockImage: true,
        })
        .expect(204);
      expect(await h.look(pending.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: '9999aaaabbbbcccc' } });
    });

    it('a rejection from the photos tab with the image blocked hides the live copies; without it, not', async () => {
      const { owner } = await h.people('gr');
      const [x, y] = await pair(owner, 'dddd0000eeee1111');
      await h.adm(`photos/${x.id}/reject`, { reason: 'No' }).expect(204);
      expect((await h.look(y.id))?.status).toBe('LIVE');
      await h.adm(`photos/${y.id}/reject`, { reason: 'No', block: true }).expect(204);
      const [a, b] = await pair(owner, '2222333344445555');
      await h.adm(`photos/${a.id}/reject`, { reason: 'No', block: true }).expect(204);
      expect(await h.look(b.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      await h.prisma.swipeBlockedHash.deleteMany({
        where: { hash: { in: ['dddd0000eeee1111', '2222333344445555'] } },
      });
    });

    it('a removal request that removes also hides the live copies', async () => {
      const { owner } = await h.people('gt');
      const [x, y] = await pair(owner, '6666777788889999');
      const id = await h.takedown(x.ref, 'OTHER');
      await h.adm(`takedowns/${id}`, { remove: true }).expect(204);
      expect(await h.look(y.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: '6666777788889999' } });
    });
  });

  describe('the team actions are told in the activity log and the alerts', () => {
    it('an action with removal and a removal request record swipe.photo_rejected', async () => {
      const { owner, reporter } = await h.people('al2');
      const a = await h.mk(owner.id);
      await h.report(reporter, a.id, 'SPAM').expect(204);
      await h
        .adm(`reports/${(await h.openCase(a.id)).id}/action`, { removePhoto: true })
        .expect(204);
      const b = await h.mk(owner.id);
      await h.adm(`takedowns/${await h.takedown(b.ref, 'OTHER')}`, { remove: true }).expect(204);
      for (const photo of [a, b]) {
        expect(
          await h.prisma.activityLog.count({
            where: { action: 'swipe.photo_rejected', targetId: photo.id },
          }),
        ).toBe(1);
      }
      await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: '0000000000000000' } });
    });

    it('a chat report of MINOR says it is a chat, not that a photo is hidden', async () => {
      const a = await h.member('chA');
      const b = await h.member('chB');
      const [userAId, userBId] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      const match = await h.prisma.swipeMatch.create({ data: { userAId, userBId } });
      h.sent.length = 0;
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(a.auth)
        .send({ matchId: match.id, reason: 'MINOR' })
        .expect(204);
      await vi.waitFor(() => expect(h.sent.length).toBe(1));
      expect(h.sent[0]?.text).toContain('No photo is hidden');
      expect(h.sent[0]?.text).not.toContain('It is hidden already');
    });
  });

  describe('action on a report, with removal (and the image blocked)', () => {
    const expected: Record<State, string> = {
      PENDING: 'REJECTED',
      LIVE: 'REJECTED',
      HIDDEN_CASE: 'REJECTED',
      HIDDEN_TEAM: 'REJECTED',
      REJECTED: 'REJECTED',
      KEPT: 'REJECTED',
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const told = notices();
        const { owner, reporter } = await h.people('ar');
        const photo = await h.build(state, owner, reporter, {
          withCase: true,
          hash: '5555aaaa5555aaaa',
        });
        const before = told('PHOTO_REMOVED');
        await h
          .adm(`reports/${(await h.openCase(photo.id)).id}/action`, {
            removePhoto: true,
            blockImage: true,
          })
          .expect(204);
        const after = await h.look(photo.id);
        expect(after?.status).toBe(expected[state]);
        expect(after?.file).toBe(false);
        expect(after?.kept).toBe(state === 'KEPT');
        expect(await h.prisma.swipeBlockedHash.count({ where: { hash: '5555aaaa5555aaaa' } })).toBe(
          1,
        );
        // Told once, and only when this decision is what removed it (and it had a file).
        expect(told('PHOTO_REMOVED') - before).toBe(state === 'REJECTED' ? 0 : 1);
        await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: '5555aaaa5555aaaa' } });
      });
    }

    for (const reason of ['MINOR', 'NON_CONSENSUAL'] as const) {
      it(`${reason}: removing always blocks the image, ticked or not, from the case or from the photos tab`, async () => {
        const { owner, reporter } = await h.people('ag');
        const hashes = ['4444cccc4444dddd', '9b9bcccc5555aaaa', '16e6cccc0666dddd'];
        const [first, second, third] = hashes;
        // Whatever a failed run left.
        await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: hashes } } });
        const a = await h.mk(owner.id, { hash: first });
        await h.report(reporter, a.id, reason).expect(204);
        await h
          .adm(`reports/${(await h.openCase(a.id)).id}/action`, { removePhoto: true })
          .expect(204);
        const b = await h.mk(owner.id, { hash: second });
        await h.report(reporter, b.id, reason).expect(204);
        await h.adm(`photos/${b.id}/reject`, { reason: 'No' }).expect(204);
        // The SPAM report is the one decided; the grave one is still open.
        const c = await h.mk(owner.id, { hash: third });
        await h.report(await h.member('agb'), c.id, 'SPAM').expect(204);
        await h.report(reporter, c.id, reason).expect(204);
        await h
          .adm(`reports/${(await h.openCase(c.id)).id}/action`, { removePhoto: true })
          .expect(204);
        const blocked = await h.prisma.swipeBlockedHash.findMany({
          where: { hash: { in: hashes } },
        });
        expect(blocked.map((one) => one.reason)).toEqual([reason, reason, reason]);
        await h.prisma.swipeBlockedHash.deleteMany({
          where: { hash: { in: hashes } },
        });
      });
    }

    it('a grave case closed without removing, or dismissed: removing later blocks only after the first', async () => {
      const { owner, reporter } = await h.people('ah');
      const hashes = ['7a7a0000cccc1111', '0c0cffff1e1e2222'];
      await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: hashes } } });
      const kept = await h.mk(owner.id, { hash: hashes[0] });
      await h.report(reporter, kept.id, 'MINOR').expect(204);
      await h
        .adm(`reports/${(await h.openCase(kept.id)).id}/action`, { removePhoto: false })
        .expect(204);
      await h.adm(`photos/${kept.id}/reject`, { reason: 'No' }).expect(204);
      const fine = await h.mk(owner.id, { hash: hashes[1] });
      await h.report(reporter, fine.id, 'MINOR').expect(204);
      await h.adm(`reports/${(await h.openCase(fine.id)).id}/dismiss`).expect(204);
      await h.adm(`photos/${fine.id}/reject`, { reason: 'No' }).expect(204);
      const blocked = await h.prisma.swipeBlockedHash.findMany({ where: { hash: { in: hashes } } });
      expect(blocked.map((one) => one.hash)).toEqual([hashes[0]]);
      await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: { in: hashes } } });
    });

    it('without blocking the image, nothing is blocked', async () => {
      const { owner, reporter } = await h.people('an');
      const photo = await h.build('LIVE', owner, reporter, {
        withCase: true,
        hash: '3333cccc3333cccc',
      });
      await h
        .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { removePhoto: true })
        .expect(204);
      expect(await h.prisma.swipeBlockedHash.count({ where: { hash: '3333cccc3333cccc' } })).toBe(
        0,
      );
    });
  });

  describe('action on a report, without removal', () => {
    const expected: Record<State, object> = {
      PENDING: { status: 'PENDING' },
      LIVE: { status: 'LIVE' },
      HIDDEN_CASE: { status: 'HIDDEN', hiddenByTeam: true },
      HIDDEN_TEAM: { status: 'HIDDEN', hiddenByTeam: true },
      REJECTED: { status: 'REJECTED' },
      KEPT: { status: 'REJECTED', kept: true, file: false },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const told = notices();
        const { owner, reporter } = await h.people('aw');
        const photo = await h.build(state, owner, reporter, { withCase: true });
        const before = told('PHOTO_REMOVED');
        await h
          .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { suspend: '24h' })
          .expect(204);
        expect(await h.look(photo.id)).toMatchObject(expected[state]);
        // Nothing was removed by this decision: nobody is told a photo was removed.
        expect(told('PHOTO_REMOVED') - before).toBe(0);
      });
    }

    it('a hidden photo stays hidden: a later dismissed report does not bring it back, the team can', async () => {
      const { owner, reporter } = await h.people('al');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      const other = await h.member('al2');
      await h.report(other, photo.id, 'SPAM').expect(204);
      const [first, second] = await h.prisma.swipeReport.findMany({
        where: { photoId: photo.id },
        orderBy: { createdAt: 'asc' },
      });
      await h.adm(`reports/${first!.id}/action`, { suspend: '24h' }).expect(204);
      await h.adm(`reports/${second!.id}/dismiss`).expect(204);
      expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', hiddenByTeam: true });
      await h.adm(`photos/${photo.id}/approve`).expect(204);
      expect(await h.look(photo.id)).toMatchObject({ status: 'LIVE', hiddenByTeam: false });
    });
  });

  describe('the team hides', () => {
    const expected: Record<State, { http: number; code?: string }> = {
      PENDING: { http: 409, code: 'PHOTO_CHANGED' },
      LIVE: { http: 204 },
      HIDDEN_CASE: { http: 409, code: 'PHOTO_CHANGED' },
      HIDDEN_TEAM: { http: 409, code: 'PHOTO_CHANGED' },
      REJECTED: { http: 409, code: 'PHOTO_CHANGED' },
      KEPT: { http: 409, code: 'PHOTO_DELETED' },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('th');
        const photo = await h.build(state, owner, reporter);
        const before = await h.look(photo.id);
        const res = await h.adm(`photos/${photo.id}/hide`);
        expect(res.status).toBe(expected[state].http);
        expect(res.body.code).toBe(expected[state].code);
        const after = await h.look(photo.id);
        expect(after).toEqual(
          state === 'LIVE' ? { ...before, status: 'HIDDEN', hiddenByTeam: true } : before,
        );
      });
    }
  });

  describe('the team publishes', () => {
    const expected: Record<State, { http: number; look: object; code?: string }> = {
      PENDING: { http: 409, look: { status: 'PENDING' }, code: 'PHOTO_CHANGED' },
      LIVE: { http: 409, look: { status: 'LIVE' }, code: 'PHOTO_CHANGED' },
      HIDDEN_CASE: { http: 409, look: { status: 'HIDDEN' }, code: 'PHOTO_CASE_OPEN' },
      HIDDEN_TEAM: { http: 204, look: { status: 'LIVE', hiddenByTeam: false } },
      REJECTED: { http: 409, look: { status: 'REJECTED' }, code: 'PHOTO_CHANGED' },
      KEPT: { http: 409, look: { status: 'HIDDEN', kept: true }, code: 'PHOTO_DELETED' },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('pu');
        const photo = await h.build(state, owner, reporter);
        const res = await h.adm(`photos/${photo.id}/approve`);
        expect(res.status).toBe(expected[state].http);
        expect(res.body.code).toBe(expected[state].code);
        expect(await h.look(photo.id)).toMatchObject(expected[state].look);
      });
    }

    it('a hidden photo with a case open stays hidden, and comes back once the case is closed with an action and the team publishes', async () => {
      const { owner, reporter } = await h.people('pc');
      const photo = await h.build('HIDDEN_CASE', owner, reporter);
      await h.adm(`photos/${photo.id}/approve`).expect(409);
      await h
        .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { suspend: '24h' })
        .expect(204);
      await h.adm(`photos/${photo.id}/approve`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
    });
  });

  describe('the team rejects', () => {
    for (const state of STATES) {
      it(`${state}`, async () => {
        const told = notices();
        const { owner, reporter } = await h.people('tr');
        const photo = await h.build(state, owner, reporter);
        const before = told('PHOTO_REMOVED');
        await h.adm(`photos/${photo.id}/reject`, { reason: 'Not allowed' }).expect(204);
        const after = await h.look(photo.id);
        expect(after).toMatchObject({ status: 'REJECTED', file: false, kept: state === 'KEPT' });
        expect(told('PHOTO_REMOVED') - before).toBe(state === 'REJECTED' ? 0 : 1);
      });
    }
  });

  describe("the owner's move to the album", () => {
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('mv');
        const photo = await h.build(state, owner, reporter);
        const res = await h.move(owner, photo.id, true);
        expect(res.status).toBe(state === 'KEPT' ? 404 : 200);
        const row = await h.prisma.swipePhoto.findUniqueOrThrow({ where: { id: photo.id } });
        expect(row.inAlbum).toBe(state !== 'KEPT');
      });
    }

    it('the room of the album is counted under the lock: the sixth is refused', async () => {
      const { owner } = await h.people('mr');
      for (let i = 0; i < 5; i += 1) await h.mk(owner.id, { inAlbum: true });
      const sixth = await h.mk(owner.id);
      expect((await h.move(owner, sixth.id, true)).status).toBe(409);
      // A hidden photo takes no room, so it can move whatever the count.
      const hidden = await h.mk(owner.id, { status: 'HIDDEN' });
      expect((await h.move(owner, hidden.id, true)).status).toBe(200);
    });
  });

  describe("the owner's delete", () => {
    for (const state of ['PENDING', 'LIVE'] as const) {
      it(`${state} with no case: the row and the file go at once`, async () => {
        const { owner, reporter } = await h.people('dl');
        const photo = await h.build(state, owner, reporter);
        await h.ownerDelete(owner, photo.id).expect(204);
        expect(await h.look(photo.id)).toBeNull();
        expect(await h.storage.size(photo.storageKey)).toBeUndefined();
      });
      it(`${state} with a case open: kept, hidden, with its file`, async () => {
        const { owner, reporter } = await h.people('dc');
        const photo = await h.build(state, owner, reporter, { withCase: true });
        await h.ownerDelete(owner, photo.id).expect(204);
        expect(await h.look(photo.id)).toMatchObject({ status: 'HIDDEN', kept: true, file: true });
      });
    }
    for (const state of ['HIDDEN_CASE', 'HIDDEN_TEAM', 'REJECTED'] as const) {
      it(`${state}: kept`, async () => {
        const { owner, reporter } = await h.people('dk');
        const photo = await h.build(state, owner, reporter);
        const status = (await h.look(photo.id))?.status;
        await h.ownerDelete(owner, photo.id).expect(204);
        expect(await h.look(photo.id)).toMatchObject({ status, kept: true });
      });
    }
    it('KEPT: 404, as if it were gone', async () => {
      const { owner, reporter } = await h.people('dg');
      const photo = await h.build('KEPT', owner, reporter);
      expect((await h.ownerDelete(owner, photo.id)).status).toBe(404);
    });
  });

  describe('a kept photo is seen by the team only', () => {
    it('not in its owner list, not in the deck or the file route, in the admin list and file', async () => {
      const { owner, reporter } = await h.people('ks');
      const viewer = await h.member('ksv');
      const photo = await h.build('KEPT', owner, reporter, { withCase: true });
      const mine = await request(h.server()).get('/v1/swipe/photos').set(owner.auth).expect(200);
      expect(mine.body.items.map((item: { id: string }) => item.id)).not.toContain(photo.id);
      await request(h.server())
        .get(`/v1/swipe/photos/${photo.id}/file`)
        .set(owner.auth)
        .expect(404);
      await request(h.server())
        .get(`/v1/swipe/photos/${photo.id}/file`)
        .set(viewer.auth)
        .expect(404);
      expect(await h.inDeck(viewer, owner)).toBe(false);
      await request(h.server())
        .get(`/v1/swipe/photos/${photo.id}/file`)
        .set(h.admin.auth)
        .expect(200);
      const listed = await request(h.server())
        .get('/v1/admin/swipe/photos?status=HIDDEN')
        .set(h.admin.auth)
        .expect(200);
      const item = listed.body.items.find((entry: { id: string }) => entry.id === photo.id);
      expect(item).toMatchObject({ hiddenByTeam: false });
      expect(item.deletedAt).toEqual(expect.any(String));
    });

    it('is not in the export list, and the export names it apart', async () => {
      const { owner, reporter } = await h.people('ke');
      const kept = await h.build('KEPT', owner, reporter, { withCase: true });
      const live = await h.mk(owner.id);
      const data = await request(h.server()).get('/v1/auth/me/export').set(owner.auth).expect(200);
      const refs = data.body.swipe.photos.map((photo: { ref: string }) => photo.ref);
      expect(refs).toContain(live.ref);
      expect(refs).not.toContain(kept.ref);
      expect(
        data.body.swipe.photosKeptAfterDeletion.map((photo: { ref: string }) => photo.ref),
      ).toEqual([kept.ref]);
    });
  });
});
