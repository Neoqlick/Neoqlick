import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { PlaceMapTokens } from './swipe-places.map-token.js';
import {
  issuePlaceToken,
  placesFrom,
  readPlaceToken,
  type PlaceCandidate,
} from './swipe-places.rules.js';
import {
  PLACES_CACHE_MAX,
  PLACES_CACHE_TTL_MS,
  SwipePlacesService,
} from './swipe-places.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const SECRET = 's'.repeat(40);
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/fixtures', name), 'utf8'));
const venues = placesFrom(fixture('photon-search.json'));

const profile = { termsVersion: SWIPE_TERMS_VERSION, suspendedAt: null, suspendedUntil: null };

function build(
  options: { secret?: string | undefined; from?: string | null; allowed?: boolean } = {},
) {
  const upstream = {
    nearby: vi.fn((_lat: number, _lon: number): Promise<PlaceCandidate[]> =>
      Promise.resolve(venues),
    ),
    search: vi.fn((_q: string, _near?: { lat: number; lon: number }): Promise<PlaceCandidate[]> =>
      Promise.resolve(venues),
    ),
  };
  const config = {
    placeTokenSecret: 'secret' in options ? options.secret : SECRET,
  } as AppConfigService;
  const service = new SwipePlacesService(
    config,
    { findProfile: () => Promise.resolve(profile as SwipeProfile) } as never,
    { viewerAllowed: () => Promise.resolve(options.allowed ?? true) } as never,
    {} as never,
    upstream as never,
    {} as never,
    new PlaceMapTokens(),
    'from' in options ? options.from! : SWIPE_TERMS_VERSION,
  );
  let time = Date.UTC(2026, 11, 19, 12, 0, 0);
  service.now = () => time;
  return {
    service,
    upstream,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('the two lookups and what they remember', () => {
  it('never keep an answer that carries a position, for anybody', async () => {
    const { service, upstream } = build();
    await service.nearby('a', { lat: 41.385, lon: 2.173 });
    await service.nearby('a', { lat: 41.385, lon: 2.173 });
    await service.nearby('b', { lat: 41.385, lon: 2.173 });
    expect(upstream.nearby).toHaveBeenCalledTimes(3);
    await service.search('a', { q: 'bar sol', lat: 41.385, lon: 2.173 });
    await service.search('a', { q: 'bar sol', lat: 41.385, lon: 2.173 });
    await service.search('b', { q: 'bar sol', lat: 41.385, lon: 2.173 });
    expect(upstream.search).toHaveBeenCalledTimes(3);
    expect((service as never as { cache: Map<string, unknown> }).cache.size).toBe(0);
  });

  it('keep a search with no position ten minutes, by its normalised text, for everybody', async () => {
    const { service, upstream, advance } = build();
    await service.search('a', { q: 'Bar  Sol' });
    await service.search('b', { q: 'bar sol' });
    expect(upstream.search).toHaveBeenCalledTimes(1);
    advance(PLACES_CACHE_TTL_MS - 1);
    await service.search('b', { q: ' BAR SOL ' });
    expect(upstream.search).toHaveBeenCalledTimes(1);
    advance(1);
    await service.search('b', { q: 'bar sol' });
    expect(upstream.search).toHaveBeenCalledTimes(2);
  });

  it('sign every answer again: a cached search never carries an old token', async () => {
    const { service, advance } = build();
    const first = await service.search('a', { q: 'bar sol' });
    advance(5 * 60 * 1000);
    const second = await service.search('b', { q: 'bar sol' });
    expect(second.items[0]!.token).not.toBe(first.items[0]!.token);
    const now = Date.UTC(2026, 11, 19, 12, 5, 0);
    expect(readPlaceToken(SECRET, second.items[0]!.token, now)).not.toBeNull();
    // The first token would have run out 5 minutes before the second.
    expect(readPlaceToken(SECRET, first.items[0]!.token, now + 26 * 60 * 1000)).toBeNull();
    expect(readPlaceToken(SECRET, second.items[0]!.token, now + 26 * 60 * 1000)).not.toBeNull();
  });

  it('hold at most 500 searches', async () => {
    const { service } = build();
    for (let i = 0; i < PLACES_CACHE_MAX + 100; i++) {
      await service.search('a', { q: `query ${i}` });
    }
    expect((service as never as { cache: Map<string, unknown> }).cache.size).toBe(PLACES_CACHE_MAX);
  });

  it('answer a search that was not found with an empty list, and keep that too', async () => {
    const { service, upstream } = build();
    upstream.search.mockResolvedValue([]);
    await expect(service.search('a', { q: 'nothing here' })).resolves.toEqual({ items: [] });
    await service.search('a', { q: 'nothing here' });
    expect(upstream.search).toHaveBeenCalledTimes(1);
  });

  it('never cache a failure', async () => {
    const { service, upstream } = build();
    upstream.search.mockRejectedValueOnce(new Error('down'));
    await expect(service.search('a', { q: 'bar sol' })).rejects.toThrow(/\S/);
    await service.search('a', { q: 'bar sol' });
    expect(upstream.search).toHaveBeenCalledTimes(2);
  });

  it('share one request between identical requests of the same member only', async () => {
    const { service, upstream } = build();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    upstream.nearby.mockImplementation(async () => {
      await gate;
      return venues;
    });
    const same = [1, 2, 3].map(() => service.nearby('a', { lat: 41.385, lon: 2.173 }));
    const other = service.nearby('b', { lat: 41.385, lon: 2.173 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(upstream.nearby).toHaveBeenCalledTimes(2);
    release();
    await Promise.all([...same, other]);
    // A new request after they finished asks again (nothing was kept).
    await service.nearby('a', { lat: 41.385, lon: 2.173 });
    expect(upstream.nearby).toHaveBeenCalledTimes(3);
  });

  it('say each place with a token, a name, a kind and an area, and nothing else', async () => {
    const { service } = build();
    const { items } = await service.nearby('a', { lat: 41.385, lon: 2.173 });
    expect(items).toHaveLength(venues.length);
    for (const item of items) {
      expect(Object.keys(item).toSorted()).toEqual(['area', 'kind', 'name', 'token']);
    }
  });

  it('key what comes from the input by an HMAC under a key of the process, not by the input', async () => {
    const one = build();
    const two = build();
    const hmac = (built: ReturnType<typeof build>, ...parts: string[]) =>
      (built.service as never as { hmac: (...parts: string[]) => string }).hmac(...parts);
    expect(hmac(one, 'search', 'bar sol')).toBe(hmac(one, 'search', 'bar sol'));
    expect(hmac(one, 'search', 'bar sol')).not.toBe(hmac(two, 'search', 'bar sol'));
    await one.service.search('a', { q: 'SECRET query text' });
    const cache = (one.service as never as { cache: Map<string, unknown> }).cache;
    const dump = JSON.stringify([...cache.keys()]);
    expect(dump).not.toMatch(/secret|query|text/i);
  });

  it('answer 503 without a secret, before a bad body is read', async () => {
    const { service, upstream } = build({ secret: undefined });
    for (const call of [
      () => service.nearby('a', { nonsense: true }),
      () => service.search('a', { q: 'x' }),
    ]) {
      await expect(call()).rejects.toMatchObject({ status: 503 });
    }
    expect(upstream.nearby).not.toHaveBeenCalled();
  });

  it('answer 400 for a bad body and call nobody', async () => {
    const { service, upstream } = build();
    for (const body of [undefined, null, {}, { lat: 41.3851, lon: 2 }]) {
      await expect(service.nearby('a', body)).rejects.toMatchObject({ status: 400 });
    }
    await expect(service.search('a', { q: 'ab' })).rejects.toBeInstanceOf(HttpException);
    expect(upstream.nearby).not.toHaveBeenCalled();
    expect(upstream.search).not.toHaveBeenCalled();
  });

  it('answers 409 for the terms before 403 for a suspended or inactive account', async () => {
    const later = build({ from: '2099-01-01.1', allowed: false });
    await expect(later.service.nearby('a', { lat: 1, lon: 2 })).rejects.toMatchObject({
      status: 409,
    });
    await expect(later.service.page('a', 'N1', {})).rejects.toMatchObject({ status: 409 });
    const current = build({ allowed: false });
    await expect(current.service.nearby('a', { lat: 1, lon: 2 })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('are closed for everybody when no terms version is the first', async () => {
    const { service, upstream } = build({ from: null });
    await expect(service.nearby('a', { lat: 1, lon: 2 })).rejects.toMatchObject({ status: 409 });
    expect(upstream.nearby).not.toHaveBeenCalled();
  });
});

const problem = (call: () => unknown): { status: number; body: Record<string, unknown> } => {
  try {
    call();
  } catch (error) {
    const exception = error as HttpException;
    return {
      status: exception.getStatus(),
      body: exception.getResponse() as Record<string, unknown>,
    };
  }
  throw new Error('did not refuse');
};

describe('the place of a publish', () => {
  const box = { placeX: '0.5', placeY: '0.5', placeW: '0.3', placeH: '0.1', placeRot: '0' };
  const kept = { termsVersion: SWIPE_TERMS_VERSION };
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);
  const token = (place: PlaceCandidate = venues[0]!) => issuePlaceToken(SECRET, place, now);

  it('stores the token data and the box, and nothing the client says about the place', () => {
    const { service } = build();
    const stored = service.forPublish(
      {
        placeToken: token(),
        ...box,
        // Not fields of the form: a client that sends them changes nothing.
        ...({ placeName: 'Evil', placeLat: '1', placeLon: '1', placeKey: 'N1' } as object),
      },
      kept,
    );
    expect(stored).toEqual({
      placeKey: venues[0]!.key,
      placeName: venues[0]!.name,
      placeKind: venues[0]!.kind,
      placeLat: venues[0]!.lat,
      placeLon: venues[0]!.lon,
      placeX: 0.5,
      placeY: 0.5,
      placeW: 0.3,
      placeH: 0.1,
      placeRot: 0,
    });
  });

  it('stores a plain label with its box and no key, kind or position', () => {
    const { service } = build();
    expect(service.forPublish({ placeText: '  Bar Sol ', ...box }, kept)).toEqual({
      placeKey: null,
      placeName: 'Bar Sol',
      placeKind: null,
      placeLat: null,
      placeLon: null,
      placeX: 0.5,
      placeY: 0.5,
      placeW: 0.3,
      placeH: 0.1,
      placeRot: 0,
    });
  });

  it('says nothing when there is no place field, even with the box', () => {
    const { service } = build({ from: '2999-01-01.1' });
    expect(service.forPublish({}, kept)).toBeNull();
    expect(service.forPublish({ placeText: '', placeToken: '' }, kept)).toBeNull();
    expect(service.forPublish({ ...box }, kept)).toBeNull();
  });

  it('refuses a token and a label together', () => {
    const { service } = build();
    expect(
      problem(() => service.forPublish({ placeToken: token(), placeText: 'x', ...box }, kept)),
    ).toMatchObject({ status: 400, body: { code: 'PLACE_CONFLICT' } });
  });

  it('refuses a token that is expired, forged, of another kind or garbage, even without a secret', () => {
    const { service } = build();
    const expired = issuePlaceToken(SECRET, venues[0]!, now - 31 * 60 * 1000);
    for (const bad of [
      expired,
      `${token()}x`,
      'garbage',
      'x'.repeat(2048),
      issuePlaceToken('o'.repeat(40), venues[0]!, now),
    ]) {
      expect(problem(() => service.forPublish({ placeToken: bad, ...box }, kept))).toMatchObject({
        status: 400,
        body: { code: 'PLACE_TOKEN_INVALID' },
      });
    }
    const without = build({ secret: undefined }).service;
    expect(problem(() => without.forPublish({ placeToken: token(), ...box }, kept))).toMatchObject({
      status: 400,
      body: { code: 'PLACE_TOKEN_INVALID' },
    });
    // A label needs no secret.
    expect(without.forPublish({ placeText: 'Bar Sol', ...box }, kept)).not.toBeNull();
  });

  it('requires the box for a token and for a label', () => {
    const { service } = build();
    const bad = [
      {},
      { placeX: '1.01' },
      { placeX: '-0.1' },
      { placeX: 'abc' },
      { placeX: 'NaN' },
      { placeW: '0' },
      { placeRot: '2' },
    ];
    for (const change of bad) {
      for (const base of [{ placeToken: token() }, { placeText: 'Bar Sol' }]) {
        const fields = { ...base, ...(Object.keys(change).length === 0 ? {} : box), ...change };
        expect(problem(() => service.forPublish(fields, kept))).toMatchObject({
          status: 400,
          body: { code: 'PLACE_BOX_INVALID' },
        });
      }
    }
  });

  it('refuses a label that is too long, empty, or gives a way to contact someone', () => {
    const { service } = build();
    for (const placeText of ['a'.repeat(41), '   ']) {
      expect(problem(() => service.forPublish({ placeText, ...box }, kept)).status).toBe(400);
    }
    expect(
      problem(() => service.forPublish({ placeText: 'WhatsApp +34 600 000 000', ...box }, kept)),
    ).toMatchObject({ status: 400, body: { code: 'CONTACT_SHARING' } });
  });

  it('answers 409 for a place field before the terms of the places, and not for none', () => {
    const { service } = build({ from: '2999-01-01.1' });
    expect(problem(() => service.forPublish({ placeText: 'Bar', ...box }, kept)).status).toBe(409);
    expect(service.forPublish({}, kept)).toBeNull();
    const closed = build({ from: null }).service;
    expect(problem(() => closed.forPublish({ placeToken: token(), ...box }, kept)).status).toBe(
      409,
    );
  });

  it('takes the same token twice: it is not single use', () => {
    const { service } = build();
    const one = token();
    expect(service.forPublish({ placeToken: one, ...box }, kept)).not.toBeNull();
    expect(service.forPublish({ placeToken: one, ...box }, kept)).not.toBeNull();
  });
});
