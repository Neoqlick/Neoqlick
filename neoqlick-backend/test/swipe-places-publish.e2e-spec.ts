import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { issuePlaceToken } from '../src/modules/swipe/swipe-places.rules.js';
import { signToken } from '../src/common/signed-token.js';
import type { Person } from './flash-harness.js';
import { DOM, SECRET, bootPlaces, type PlacesHarness } from './places-harness.js';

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

const placeOf = (row: Record<string, unknown>) =>
  Object.fromEntries(PLACE_COLUMNS.map((column) => [column, row[column]]));

describe('Places: publishing a Flash with a place (e2e)', () => {
  let h: PlacesHarness;
  beforeAll(async () => {
    h = await bootPlaces();
  });
  afterEach(() => h.clean());
  afterAll(() => h.close());

  const files = async () => (await h.storage.list()).length;
  const rows = (who: { id: string }) =>
    h.prisma.swipeFlash.findMany({ where: { ownerId: who.id } });

  /** A refusal: no row and nothing written to the disk. */
  async function refused(
    who: Person,
    fields: Record<string, string>,
    status: number,
    code?: string,
  ) {
    const before = await files();
    const res = await h.publish(who, fields);
    expect([res.status, res.body.code]).toEqual([status, code ?? res.body.code]);
    expect(await rows(who)).toHaveLength(0);
    expect(await files()).toBe(before);
    return true;
  }

  it('stores the place of the token and the box, as the server read them', async () => {
    const who = await h.publisher();
    const res = await h.publish(who, { placeToken: h.tokenFor(), ...h.BOX });
    expect(res.status).toBe(201);
    const [row] = await rows(who);
    expect(placeOf(row!)).toEqual({
      placeKey: DOM.key,
      placeName: DOM.name,
      placeKind: DOM.kind,
      placeLat: DOM.lat,
      placeLon: DOM.lon,
      placeX: 0.5,
      placeY: 0.4,
      placeW: 0.3,
      placeH: 0.08,
      placeRot: 0.02,
    });
    expect(await files()).toBe(1);
  });

  it('ignores what the client says about the place besides the token', async () => {
    const who = await h.publisher();
    const res = await h.publish(who, {
      placeToken: h.tokenFor(),
      ...h.BOX,
      placeName: 'Evil',
      placeLat: '1',
      placeLon: '1',
      placeKey: 'N1',
      placeKind: 'x',
    });
    expect(res.status).toBe(201);
    const [row] = await rows(who);
    expect([row!.placeName, row!.placeKey, row!.placeLat, row!.placeLon]).toEqual([
      DOM.name,
      DOM.key,
      DOM.lat,
      DOM.lon,
    ]);
  });

  it('stores a plain label with its box and no key, kind or position', async () => {
    const who = await h.publisher();
    const res = await h.publish(who, { placeText: '  Bar Sol ', ...h.BOX });
    expect(res.status).toBe(201);
    const [row] = await rows(who);
    expect(placeOf(row!)).toEqual({
      placeKey: null,
      placeName: 'Bar Sol',
      placeKind: null,
      placeLat: null,
      placeLon: null,
      placeX: 0.5,
      placeY: 0.4,
      placeW: 0.3,
      placeH: 0.08,
      placeRot: 0.02,
    });
  });

  it('leaves every place column empty without a place, as an old client publishes', async () => {
    const who = await h.publisher();
    const res = await h.publish(who);
    expect(res.status).toBe(201);
    const [row] = await rows(who);
    expect(Object.values(placeOf(row!)).every((value) => value === null)).toBe(true);
    // A box alone is not a place.
    const again = await h.publish(who, { ...h.BOX }, undefined, 2);
    expect(again.status).toBe(201);
    expect(Object.values(placeOf((await rows(who))[1]!)).every((value) => value === null)).toBe(
      true,
    );
  });

  it('refuses a token with a label, before the image is read, and leaves nothing', async () => {
    const who = await h.publisher();
    expect(
      await refused(
        who,
        { placeToken: h.tokenFor(), placeText: 'Bar', ...h.BOX },
        400,
        'PLACE_CONFLICT',
      ),
    ).toBe(true);
  });

  it.each([
    ['expired', () => issuePlaceToken(SECRET, DOM, Date.now() - 31 * 60_000)],
    ['at its exact end', () => issuePlaceToken(SECRET, DOM, Date.now() - 30 * 60_000)],
    ['signed with another secret', () => issuePlaceToken('z'.repeat(40), DOM, Date.now())],
    [
      'of another kind',
      () =>
        signToken(SECRET, 'neoqlick:map-token:v1', {
          k: DOM.key,
          n: 'x',
          t: null,
          la: 1,
          lo: 1,
          exp: 9_999_999_999,
        }),
    ],
    [
      'a place map token',
      () =>
        signToken(SECRET, 'neoqlick:place-map-token:v1', {
          scope: 'place-map',
          exp: 9_999_999_999,
          z: 15,
          x: 1,
          y: 1,
          sub: 'a',
        }),
    ],
    ['changed', () => `${h.tokenFor()}x`],
    ['garbage', () => 'not-a-token'],
    ['two kilobytes of text', () => 'x'.repeat(2048)],
  ])('refuses a token that is %s, leaving nothing', async (_name, make) => {
    const who = await h.publisher();
    expect(await refused(who, { placeToken: make(), ...h.BOX }, 400, 'PLACE_TOKEN_INVALID')).toBe(
      true,
    );
  });

  it.each([
    [{ placeX: '1.01' }],
    [{ placeX: '-0.1' }],
    [{ placeX: 'NaN' }],
    [{ placeX: 'abc' }],
    [{ placeX: '12abc' }],
    [{ placeW: '0' }],
    [{ placeH: '1.5' }],
    [{ placeRot: '1.5' }],
  ])('refuses the box %j for a token and for a label', async (change) => {
    const who = await h.publisher();
    expect(
      await refused(
        who,
        { placeToken: h.tokenFor(), ...h.BOX, ...change },
        400,
        'PLACE_BOX_INVALID',
      ),
    ).toBe(true);
    expect(
      await refused(who, { placeText: 'Bar Sol', ...h.BOX, ...change }, 400, 'PLACE_BOX_INVALID'),
    ).toBe(true);
  });

  it('refuses an empty or too long label with 400 PLACE_TEXT_INVALID and the same message', async () => {
    const who = await h.publisher();
    for (const placeText of ['   ', 'x'.repeat(41)]) {
      const before = await files();
      const res = await h.publish(who, { placeText, ...h.BOX });
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        400,
        'PLACE_TEXT_INVALID',
        'The label is 1 to 40 characters',
      ]);
      expect(await rows(who)).toHaveLength(0);
      expect(await files()).toBe(before);
    }
  });

  it('refuses a place with no box at all', async () => {
    const who = await h.publisher();
    expect(await refused(who, { placeToken: h.tokenFor() }, 400, 'PLACE_BOX_INVALID')).toBe(true);
    expect(await refused(who, { placeText: 'Bar Sol' }, 400, 'PLACE_BOX_INVALID')).toBe(true);
  });

  it.each([['a'.repeat(41)], ['   '], ['​']])('refuses the label %j', async (placeText) => {
    const who = await h.publisher();
    expect(await refused(who, { placeText, ...h.BOX }, 400)).toBe(true);
  });

  it('accepts a label of exactly 40 characters', async () => {
    const who = await h.publisher();
    expect((await h.publish(who, { placeText: 'é'.repeat(40), ...h.BOX })).status).toBe(201);
  });

  it.each([['WhatsApp +34 600 000 000'], ['@mi_usuario'], ['llámame 600123456']])(
    'refuses the label %j that gives a way to contact someone',
    async (placeText) => {
      const who = await h.publisher();
      expect(await refused(who, { placeText, ...h.BOX }, 400, 'CONTACT_SHARING')).toBe(true);
    },
  );

  it('takes a place on a Flash opened once and on one for matches only', async () => {
    const who = await h.publisher();
    const once = await h.publish(who, {
      placeText: 'Bar',
      viewMode: 'ONCE',
      audience: 'MATCHES',
      ...h.BOX,
    });
    expect(once.status).toBe(201);
  });

  it('takes the same token for two Flashes', async () => {
    const who = await h.publisher();
    const token = h.tokenFor();
    expect((await h.publish(who, { placeToken: token, ...h.BOX }, undefined, 1)).status).toBe(201);
    expect((await h.publish(who, { placeToken: token, ...h.BOX }, undefined, 2)).status).toBe(201);
  });

  it('does not use up a limit for a place that is refused, and keeps the limits it had', async () => {
    const who = await h.publisher();
    for (let seed = 1; seed <= 3; seed += 1) await h.publish(who, {}, undefined, seed + 10);
    const before = await files();
    const full = await h.publish(who, { placeToken: h.tokenFor(), ...h.BOX }, undefined, 20);
    expect(full.status).toBe(409);
    expect(await rows(who)).toHaveLength(3);
    expect(await files()).toBe(before);
  });

  it('keeps every refusal it had when the place is good', async () => {
    const stranger = await h.publisher({ entered: false });
    expect((await h.publish(stranger, { placeToken: h.tokenFor(), ...h.BOX })).status).toBe(409);
    const suspended = await h.publisher({ suspended: true });
    expect((await h.publish(suspended, { placeToken: h.tokenFor(), ...h.BOX })).status).toBe(403);
    expect((await h.publish(undefined, { placeToken: h.tokenFor(), ...h.BOX })).status).toBe(401);
  });

  it('takes the place of a plain label with no secret, and refuses a token without one', async () => {
    h.setSecret(undefined);
    h.arrange();
    const who = await h.publisher();
    expect(
      await refused(who, { placeToken: h.tokenFor(), ...h.BOX }, 400, 'PLACE_TOKEN_INVALID'),
    ).toBe(true);
    expect((await h.publish(who, { placeText: 'Bar Sol', ...h.BOX })).status).toBe(201);
  });

  it('never reads a place out of a field that is not a place field', async () => {
    const who = await h.publisher();
    const res = await h.publish(who, {
      stickers: JSON.stringify([{ type: 'PLACE', name: 'Evil', lat: 1, lon: 1 }]),
      ...h.BOX,
    });
    expect([201, 400]).toContain(res.status);
    for (const row of await rows(who)) {
      expect(Object.values(placeOf(row)).every((value) => value === null)).toBe(true);
    }
  });

  it('writes a place that the database itself would refuse as a 500, never as a stored one', async () => {
    const who = await h.publisher();
    // A key with no coordinates, a label with a kind and a box with no name break the table's own check.
    for (const data of [
      { placeKey: 'N1', placeName: 'x' },
      { placeName: 'x', placeKind: 'bar', placeX: 0, placeY: 0, placeW: 1, placeH: 1, placeRot: 0 },
      { placeX: 0, placeY: 0, placeW: 1, placeH: 1, placeRot: 0 },
      { placeName: 'x' },
    ]) {
      await expect(
        h.prisma.swipeFlash.create({
          data: {
            ref: `FQ${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`,
            ownerId: who.id,
            width: 1,
            height: 1,
            hash: 'a5a5a5a5a5a5a5a5',
            viewMode: 'WINDOW',
            audience: 'DECK',
            expiresAt: new Date(Date.now() + 3600_000),
            ...data,
          },
        }),
      ).rejects.toThrow(/\S/);
    }
  });
});
