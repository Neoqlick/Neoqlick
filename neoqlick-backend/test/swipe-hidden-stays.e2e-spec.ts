import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { bootHidden, STATES, type Hidden, type State } from './hidden-harness.js';

/**
 * Architecture 6.2, "what is hidden stays hidden": the table state x event, cell by cell. Each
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

  function notices() {
    const spy = vi.spyOn(
      h.swipe as unknown as { notifyUser: (...args: unknown[]) => unknown },
      'notifyUser',
    );
    return (kind: string) => spy.mock.calls.filter((call) => call[1] === kind).length;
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

    it('a photo nobody approved comes back PENDING, one a person approved comes back LIVE', async () => {
      const { owner, reporter } = await h.people('dr');
      const never = await h.build('HIDDEN_CASE', owner, reporter, { reviewed: false });
      await h.adm(`reports/${(await h.openCase(never.id)).id}/dismiss`).expect(204);
      expect((await h.look(never.id))?.status).toBe('PENDING');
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
          data: { reporterId: other.id, reportedId: owner.id, photoId: photo.id, reason: 'SPAM' },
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
      await h.report(reporter, photo.id, 'SPAM').expect(204);
      await h.adm(`takedowns/${first}`, { remove: false }).expect(204);
      expect((await h.look(photo.id))?.status).toBe('HIDDEN');
      await h.adm(`reports/${(await h.openCase(photo.id)).id}/dismiss`).expect(204);
      expect((await h.look(photo.id))?.status).toBe('LIVE');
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
        const before = told('photo-rejected');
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
        expect(told('photo-rejected') - before).toBe(state === 'REJECTED' ? 0 : 1);
        await h.prisma.swipeBlockedHash.deleteMany({ where: { hash: '5555aaaa5555aaaa' } });
      });
    }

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
        const before = told('photo-rejected');
        await h
          .adm(`reports/${(await h.openCase(photo.id)).id}/action`, { suspend: '24h' })
          .expect(204);
        expect(await h.look(photo.id)).toMatchObject(expected[state]);
        // Nothing was removed by this decision: nobody is told a photo was removed.
        expect(told('photo-rejected') - before).toBe(0);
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
    const expected: Record<State, number> = {
      PENDING: 409,
      LIVE: 204,
      HIDDEN_CASE: 409,
      HIDDEN_TEAM: 409,
      REJECTED: 409,
      KEPT: 409,
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('th');
        const photo = await h.build(state, owner, reporter);
        const before = await h.look(photo.id);
        await h.adm(`photos/${photo.id}/hide`).expect(expected[state]);
        const after = await h.look(photo.id);
        expect(after).toEqual(
          state === 'LIVE' ? { ...before, status: 'HIDDEN', hiddenByTeam: true } : before,
        );
      });
    }
  });

  describe('the team publishes', () => {
    const expected: Record<State, { http: number; look: object }> = {
      PENDING: { http: 204, look: { status: 'LIVE', hiddenByTeam: false } },
      LIVE: { http: 409, look: { status: 'LIVE' } },
      HIDDEN_CASE: { http: 409, look: { status: 'HIDDEN' } },
      HIDDEN_TEAM: { http: 204, look: { status: 'LIVE', hiddenByTeam: false } },
      REJECTED: { http: 409, look: { status: 'REJECTED' } },
      KEPT: { http: 409, look: { status: 'HIDDEN', kept: true } },
    };
    for (const state of STATES) {
      it(`${state}`, async () => {
        const { owner, reporter } = await h.people('pu');
        const photo = await h.build(state, owner, reporter);
        await h.adm(`photos/${photo.id}/approve`).expect(expected[state].http);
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
        const before = told('photo-rejected');
        await h.adm(`photos/${photo.id}/reject`, { reason: 'Not allowed' }).expect(204);
        const after = await h.look(photo.id);
        expect(after).toMatchObject({ status: 'REJECTED', file: false, kept: state === 'KEPT' });
        expect(told('photo-rejected') - before).toBe(state === 'REJECTED' ? 0 : 1);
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
