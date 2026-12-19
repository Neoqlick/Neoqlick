import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Role } from '../src/generated/prisma/client.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SwipeFlashLifeService } from '../src/modules/swipe/swipe-flash-life.service.js';
import { HOUR, type FlashData, type Person } from './flash-harness.js';
import { bootPlaces, type PlacesHarness } from './places-harness.js';

const PLACE: FlashData = {
  placeKey: 'W4532022',
  placeName: 'Kölner Dom',
  placeKind: 'place_of_worship',
  placeLat: 50.9413035,
  placeLon: 6.958138,
  placeX: 0.5,
  placeY: 0.4,
  placeW: 0.3,
  placeH: 0.08,
  placeRot: 0.02,
};
const LABEL: FlashData = {
  placeName: 'My terrace',
  placeX: 0.4,
  placeY: 0.6,
  placeW: 0.3,
  placeH: 0.08,
  placeRot: 0,
};
const PLACE_COLUMNS = [
  'placeKey',
  'placeName',
  'placeKind',
  'placeLat',
  'placeLon',
  'placeX',
  'placeY',
  'placeW',
  'placeH',
  'placeRot',
] as const;

describe('Places: what lives and dies with the Flash (e2e)', () => {
  let h: PlacesHarness;
  beforeAll(async () => {
    h = await bootPlaces();
  });
  afterEach(async () => {
    await h.prisma.swipeHighlight.deleteMany({
      where: { owner: { email: { endsWith: `${h.tag}@neoqlick.test` } } },
    });
    await h.clean();
  });
  afterAll(() => h.close());

  const placeOf = async (id: string) => {
    const row = await h.prisma.swipeFlash.findUniqueOrThrow({ where: { id } });
    return { row, place: Object.fromEntries(PLACE_COLUMNS.map((column) => [column, row[column]])) };
  };
  const hasPlace = async (id: string) => (await placeOf(id)).row.placeName !== null;
  const gone = async (id: string) => {
    const { row, place } = await placeOf(id);
    expect(row.storageKey).toBeNull();
    expect(Object.values(place)).toEqual(Array(PLACE_COLUMNS.length).fill(null));
    return true;
  };
  const archived = (owner: Person, extra: FlashData = {}) =>
    h.flash(owner, { ...PLACE, status: 'EXPIRED', archivedAt: new Date(), ...extra });
  const admin = () => h.member({ role: Role.ADMIN });

  describe('the migration', () => {
    it('lets a write that knows nothing of places insert a Flash, as the previous API does', async () => {
      const owner = await h.member();
      await h.prisma.$executeRaw`
        INSERT INTO swipe_flashes (id, ref, owner_id, storage_key, width, height, hash, view_mode,
          audience, status, expires_at, created_at)
        VALUES (${randomUUID()}::uuid, ${`FR${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`},
          ${owner.id}::uuid, ${`${randomUUID()}.webp`}, 3, 4, 'f0f0f0f00f0f0f0f', 'WINDOW', 'DECK', 'LIVE',
          now() + interval '10 hours', now())`;
      const row = await h.prisma.swipeFlash.findFirstOrThrow({ where: { ownerId: owner.id } });
      expect(row.placeName).toBeNull();
      expect(row.placeKey).toBeNull();
    });

    it('indexes the key and has the trigger and the shape check', async () => {
      const index = await h.prisma.$queryRaw<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes WHERE tablename = 'swipe_flashes' AND indexname = 'swipe_flashes_place_key_idx'`;
      expect(index).toHaveLength(1);
      const trigger = await h.prisma.$queryRaw<{ tgname: string }[]>`
        SELECT tgname FROM pg_trigger WHERE tgname = 'swipe_flashes_clear_place' AND NOT tgisinternal`;
      expect(trigger).toHaveLength(1);
      const check = await h.prisma.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint WHERE conname = 'swipe_flashes_place_shape'`;
      expect(check).toHaveLength(1);
    });

    it('clears the whole place when the key goes from set to null, in Prisma and in plain SQL', async () => {
      const owner = await h.member();
      const one = await h.flash(owner, PLACE);
      await h.prisma.swipeFlash.update({ where: { id: one.id }, data: { storageKey: null } });
      expect(await gone(one.id)).toBe(true);
      const two = await h.flash(owner, LABEL);
      await h.prisma
        .$executeRaw`UPDATE swipe_flashes SET storage_key = NULL WHERE id = ${two.id}::uuid`;
      expect(await gone(two.id)).toBe(true);
    });

    it('leaves the place alone for any other update, including a key that changes to another', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await h.prisma.swipeFlash.update({ where: { id: f.id }, data: { status: 'HIDDEN' } });
      expect(await hasPlace(f.id)).toBe(true);
      await h.prisma.swipeFlash.update({
        where: { id: f.id },
        data: { storageKey: `${randomUUID()}.webp` },
      });
      expect(await hasPlace(f.id)).toBe(true);
    });

    it('has no place in the case the team holds', () => {
      const schema = readFileSync(join(import.meta.dirname, '../prisma/schema.prisma'), 'utf8');
      const model = /model SwipeHeldCase \{[^}]*\}/.exec(schema)![0];
      expect(model).toContain('storageKey');
      expect(model).not.toMatch(/place/i);
    });
  });

  describe('every way the file goes takes the place with it', () => {
    it('the author deletes a Flash', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await h.del(owner, f.id).expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('the author deletes a label Flash', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, LABEL);
      await h.del(owner, f.id).expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('the Flash ends and nobody keeps it', async () => {
      const owner = await h.member();
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { keepArchive: false },
      });
      const f = await h.flash(owner, {
        ...PLACE,
        createdAt: new Date(Date.now() - 3 * HOUR),
        expiresAt: new Date(Date.now() - HOUR),
      });
      await h.app.get(SwipeFlashLifeService).expireFlashes(new Date());
      expect(await gone(f.id)).toBe(true);
    });

    it('the Flash ends and is kept in the archive: the place stays', async () => {
      const owner = await h.member();
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { keepArchive: true },
      });
      const f = await h.flash(owner, {
        ...PLACE,
        createdAt: new Date(Date.now() - 3 * HOUR),
        expiresAt: new Date(Date.now() - HOUR),
      });
      await h.app.get(SwipeFlashLifeService).expireFlashes(new Date());
      const { row } = await placeOf(f.id);
      expect(row.archivedAt).not.toBeNull();
      expect(row.storageKey).not.toBeNull();
      expect(row.placeName).toBe('Kölner Dom');
    });

    it('the author deletes one from the archive', async () => {
      const owner = await h.member();
      const f = await archived(owner);
      await request(h.server()).delete(`/v1/swipe/archive/${f.id}`).set(owner.auth).expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('the author deletes several from the archive', async () => {
      const owner = await h.member();
      const a = await archived(owner);
      const b = await archived(owner, LABEL);
      const res = await request(h.server())
        .post('/v1/swipe/archive/delete')
        .set(owner.auth)
        .send({ ids: [a.id, b.id] })
        .expect(200);
      expect(res.body.deleted).toBe(2);
      expect(await gone(a.id)).toBe(true);
      expect(await gone(b.id)).toBe(true);
    });

    it('the author deletes the whole archive', async () => {
      const owner = await h.member();
      const a = await archived(owner);
      await request(h.server())
        .delete('/v1/swipe/archive')
        .set(owner.auth)
        .send({ confirm: 'DELETE_ARCHIVE' })
        .expect(200);
      expect(await gone(a.id)).toBe(true);
    });

    it('the team removes a Flash that is not a serious one', async () => {
      const team = await admin();
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await request(h.server())
        .post(`/v1/admin/swipe/flashes/${f.id}/remove`)
        .set(team.auth)
        .send({ reason: 'Against the rules' })
        .expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('the team removes a serious one and keeps the file for the authority: the place stays with it', async () => {
      const team = await admin();
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await request(h.server())
        .post(`/v1/admin/swipe/flashes/${f.id}/remove`)
        .set(team.auth)
        .send({ reason: 'Non-consensual content', category: 'NON_CONSENSUAL' })
        .expect(204);
      const { row } = await placeOf(f.id);
      expect(row.status).toBe('REMOVED');
      expect(row.storageKey).not.toBeNull();
      expect(row.placeName).toBe('Kölner Dom');
    });

    it('a Flash kept for the authority (preserved) keeps its place when it is removed', async () => {
      const team = await admin();
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await request(h.server())
        .post(`/v1/admin/swipe/flashes/${f.id}/preserve`)
        .set(team.auth)
        .send({ on: true, note: 'Request #1' })
        .expect(204);
      await request(h.server())
        .post(`/v1/admin/swipe/flashes/${f.id}/remove`)
        .set(team.auth)
        .send({ reason: 'Against the rules' })
        .expect(204);
      expect((await placeOf(f.id)).row.placeName).toBe('Kölner Dom');
    });

    it('a held Flash that the team releases after its end loses its place with the file', async () => {
      const team = await admin();
      const owner = await h.member();
      const f = await h.flash(owner, {
        ...PLACE,
        status: 'HELD',
        createdAt: new Date(Date.now() - 3 * HOUR),
        expiresAt: new Date(Date.now() - HOUR),
      });
      expect((await placeOf(f.id)).row.placeName).toBe('Kölner Dom');
      await request(h.server())
        .post(`/v1/admin/swipe/flashes/${f.id}/release`)
        .set(team.auth)
        .expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('the team dismissing the report of a held Flash after its end clears the place with the file', async () => {
      const team = await admin();
      const owner = await h.member();
      const reporter = await h.member();
      const f = await h.flash(owner, PLACE);
      await h.serve(reporter, f.id);
      await request(h.server())
        .post('/v1/swipe/reports')
        .set(reporter.auth)
        .send({ flashId: f.id, reason: 'MINOR' })
        .expect(204);
      await h.prisma.swipeFlash.update({
        where: { id: f.id },
        data: {
          createdAt: new Date(Date.now() - 3 * HOUR),
          expiresAt: new Date(Date.now() - HOUR),
        },
      });
      await h.app.get(SwipeFlashLifeService).expireFlashes(new Date());
      // The end of its time found an open case: the file and the place are held for it.
      const held = (await placeOf(f.id)).row;
      expect(held.status).toBe('HELD');
      expect(held.placeName).toBe('Kölner Dom');
      const report = await h.prisma.swipeReport.findFirstOrThrow({ where: { flashId: f.id } });
      await request(h.server())
        .post(`/v1/admin/swipe/reports/${report.id}/dismiss`)
        .set(team.auth)
        .expect(204);
      expect(await gone(f.id)).toBe(true);
    });

    it('deleting the account takes every Flash and its place', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      await h.prisma.user.delete({ where: { id: owner.id } });
      expect(await h.prisma.swipeFlash.findUnique({ where: { id: f.id } })).toBeNull();
    });

    it('a block or a suspension takes nothing from the author', async () => {
      const owner = await h.member();
      const other = await h.member();
      const f = await h.flash(owner, PLACE);
      await h.block(other, owner);
      await h.prisma.swipeProfile.update({
        where: { userId: owner.id },
        data: { suspendedAt: new Date(), suspensionReason: 'test' },
      });
      const { row } = await placeOf(f.id);
      expect(row.placeName).toBe('Kölner Dom');
      expect(row.storageKey).not.toBeNull();
    });
  });

  describe('the places in the reads', () => {
    const SHAPE = ['h', 'key', 'kind', 'name', 'rot', 'w', 'x', 'y'];

    it('is in the viewer, with the box and no coordinates', async () => {
      const country = await h.newCountry();
      const owner = await h.member({ country });
      const viewer = await h.member({ country });
      const f = await h.flash(owner, PLACE);
      const res = await h.open(viewer, f.id).expect(200);
      expect(res.body.place).toEqual({
        key: 'W4532022',
        name: 'Kölner Dom',
        kind: 'place_of_worship',
        x: 0.5,
        y: 0.4,
        w: 0.3,
        h: 0.08,
        rot: 0.02,
      });
      expect(Object.keys(res.body.place).toSorted()).toEqual(SHAPE);
      expect(JSON.stringify(res.body)).not.toMatch(/50\.94|6\.958|"lat"|"lon"/);
    });

    it('is a label with no key and no kind, and null for a Flash with no place', async () => {
      const country = await h.newCountry();
      const owner = await h.member({ country });
      const viewer = await h.member({ country });
      const label = await h.flash(owner, LABEL);
      const plain = await h.flash(owner, {});
      const one = await h.open(viewer, label.id).expect(200);
      expect(one.body.place).toEqual({
        key: null,
        name: 'My terrace',
        kind: null,
        x: 0.4,
        y: 0.6,
        w: 0.3,
        h: 0.08,
        rot: 0,
      });
      const two = await h.open(viewer, plain.id).expect(200);
      expect(two.body.place).toBeNull();
    });

    it('is in the own list of the author', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      const plain = await h.flash(owner, {});
      const res = await h.mine(owner).expect(200);
      const items = res.body.items as { id: string; place: unknown }[];
      expect(items.find((item) => item.id === f.id)!.place).toMatchObject({ key: 'W4532022' });
      expect(items.find((item) => item.id === plain.id)!.place).toBeNull();
      expect(JSON.stringify(res.body)).not.toMatch(/50\.94|6\.958/);
    });

    it('is in the archive and in a Destacado, never with coordinates', async () => {
      const owner = await h.member();
      const f = await archived(owner);
      const highlight = await h.prisma.swipeHighlight.create({
        data: { ownerId: owner.id, title: 'Trip' },
      });
      await h.prisma.swipeHighlightItem.create({
        data: { highlightId: highlight.id, flashId: f.id },
      });
      const list = await request(h.server()).get('/v1/swipe/archive').set(owner.auth).expect(200);
      const text = JSON.stringify(list.body);
      expect(text).toContain('W4532022');
      expect(text).not.toMatch(/50\.94|6\.958/);
      const view = await request(h.server())
        .get(`/v1/swipe/highlights/${highlight.id}`)
        .set(owner.auth)
        .expect(200);
      expect(JSON.stringify(view.body)).toContain('W4532022');
      expect(JSON.stringify(view.body)).not.toMatch(/50\.94|6\.958/);
    });
  });

  describe('the export', () => {
    it('has the place, with the label and the position the member chose, and never the box', async () => {
      const owner = await h.member();
      const f = await h.flash(owner, PLACE);
      const l = await h.flash(owner, LABEL);
      const a = await archived(owner);
      const plain = await h.flash(owner, {});
      const res = await request(h.server()).get('/v1/auth/me/export').set(owner.auth).expect(200);
      const flashes = res.body.swipe.flashes as { ref: string; place: unknown }[];
      expect(flashes.find((item) => item.ref === f.ref)!.place).toEqual({
        name: 'Kölner Dom',
        kind: 'place_of_worship',
        key: 'W4532022',
        lat: 50.9413035,
        lon: 6.958138,
        label: null,
      });
      expect(flashes.find((item) => item.ref === l.ref)!.place).toEqual({
        name: null,
        kind: null,
        key: null,
        lat: null,
        lon: null,
        label: 'My terrace',
      });
      expect(flashes.find((item) => item.ref === plain.ref)!.place).toBeNull();
      const archive = res.body.swipe.archive as { ref: string; place: unknown }[];
      expect(archive.find((item) => item.ref === a.ref)!.place).toMatchObject({ key: 'W4532022' });
      expect(JSON.stringify(res.body)).not.toMatch(/placeX|placeY|placeW|placeH|placeRot|"rot"/);
    });

    it('has nothing of the place for the Flashes the member opened of others, and nothing once cleared', async () => {
      const country = await h.newCountry();
      const owner = await h.member({ country });
      const viewer = await h.member({ country });
      const f = await h.flash(owner, PLACE);
      await h.serve(viewer, f.id);
      const theirs = await request(h.server())
        .get('/v1/auth/me/export')
        .set(viewer.auth)
        .expect(200);
      expect(theirs.body.swipe.flashesOpened).toHaveLength(1);
      const opened = JSON.stringify(theirs.body.swipe.flashesOpened);
      expect(opened).not.toMatch(/place|W4532022|Kölner|50\.94|6\.958/i);
      await h.del(owner, f.id).expect(204);
      const mine = await request(h.server()).get('/v1/auth/me/export').set(owner.auth).expect(200);
      const text = JSON.stringify(mine.body);
      expect(text).not.toMatch(/W4532022|Kölner|50\.94|6\.958/);
    });
  });
});
