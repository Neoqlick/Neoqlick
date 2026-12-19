import 'reflect-metadata';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { bootPlaces, type PlacesHarness } from './places-harness.js';

const HERE = { lat: 50.941, lon: 6.958 };

/** Before the terms version that archives ships, every place route answers 409, to everybody. */
describe.each([
  ['a terms version later than the member has', '2099-01-01.1'],
  ['no terms version set at all', null],
])('Places: with %s (e2e)', (_name, from) => {
  let h: PlacesHarness | undefined;
  const boot = async () => (h ??= await bootPlaces({ from }));
  afterEach(async () => {
    await h?.clean();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('answers 409 on every route of the places, for a member who has entered', async () => {
    const harness = await boot();
    const who = await harness.publisher();
    const nearby = await harness.nearby(who, HERE);
    const search = await harness.search(who, { q: 'koeln' });
    expect([nearby.status, nearby.body.code]).toEqual([409, 'TERMS_NOT_ACCEPTED']);
    expect([search.status, search.body.code]).toEqual([409, 'TERMS_NOT_ACCEPTED']);
    expect((await harness.page(who, 'W4532022', `flash=${crypto.randomUUID()}`)).status).toBe(409);
    expect(harness.fake.calls).toHaveLength(0);
  });

  it('answers 409 to a publish with a place field, leaves nothing on disk, and still takes a plain one', async () => {
    const harness = await boot();
    const who = await harness.publisher();
    const before = await harness.uploadedFiles();
    for (const fields of [
      { placeToken: harness.tokenFor(), ...harness.BOX },
      { placeText: 'My terrace', ...harness.BOX },
    ]) {
      const res = await harness.publish(who, fields);
      expect([res.status, res.body.code, res.body.detail]).toEqual([
        409,
        'TERMS_NOT_ACCEPTED',
        'Confirm your age and accept the rules first',
      ]);
    }
    expect(await harness.uploadedFiles()).toBe(before);
    expect(await harness.prisma.swipeFlash.count({ where: { ownerId: who.id } })).toBe(0);
    const plain = await harness.publish(who, {}, undefined, 9);
    expect(plain.status).toBe(201);
    expect(plain.body.place ?? null).toBeNull();
  });
});
