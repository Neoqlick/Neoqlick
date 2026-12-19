import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAY_THROTTLER } from '../../common/throttlers.js';
import {
  PLACE_LOOKUPS_PER_MINUTE,
  PLACE_PAGES_PER_MINUTE,
  PLACE_SATELLITE_PER_DAY,
  PLACE_TILES_PER_MINUTE,
  SwipePlacesController,
} from './swipe-places.controller.js';

const handler = (name: keyof SwipePlacesController) =>
  SwipePlacesController.prototype[name] as unknown as object;
const limit = (name: keyof SwipePlacesController, throttler = 'default') => ({
  limit: Reflect.getMetadata(`THROTTLER:LIMIT${throttler}`, handler(name)) as number | undefined,
  ttl: Reflect.getMetadata(`THROTTLER:TTL${throttler}`, handler(name)) as number | undefined,
});
const path = (name: keyof SwipePlacesController) =>
  Reflect.getMetadata('path', handler(name)) as string;
const isPublic = (name: keyof SwipePlacesController) =>
  Reflect.getMetadata('isPublic', handler(name)) as boolean | undefined;

describe('the routes of the location sticker', () => {
  it('limit each lookup to 30 a minute in its own bucket, the page to 60 and the tiles to 300', () => {
    expect(limit('nearby')).toEqual({ limit: 30, ttl: 60_000 });
    expect(limit('search')).toEqual({ limit: 30, ttl: 60_000 });
    expect(limit('page')).toEqual({ limit: 60, ttl: 60_000 });
    expect(limit('tile')).toEqual({ limit: 300, ttl: 60_000 });
    expect(limit('satelliteTile')).toEqual({ limit: 300, ttl: 60_000 });
    expect([
      PLACE_LOOKUPS_PER_MINUTE,
      PLACE_PAGES_PER_MINUTE,
      PLACE_TILES_PER_MINUTE,
      PLACE_SATELLITE_PER_DAY,
    ]).toEqual([30, 60, 300, 1500]);
  });

  it('count 1,500 satellite tiles a day, and only the satellite ones', () => {
    expect(limit('satelliteTile', DAY_THROTTLER)).toEqual({ limit: 1500, ttl: 86_400_000 });
    for (const name of ['tile', 'nearby', 'search', 'page'] as const) {
      expect(limit(name, DAY_THROTTLER).limit).toBeUndefined();
    }
  });

  it('are all behind the session', () => {
    for (const name of ['nearby', 'search', 'page', 'tile', 'satelliteTile'] as const) {
      expect(isPublic(name)).toBeUndefined();
    }
  });

  it('read a position and a text only from a body, never from the address', () => {
    expect(path('nearby')).toBe('places/nearby');
    expect(path('search')).toBe('places/search');
    expect(Reflect.getMetadata('method', handler('nearby'))).toBe(1); // POST
    expect(Reflect.getMetadata('method', handler('search'))).toBe(1);
    expect(Reflect.getMetadata('method', handler('page'))).toBe(0); // GET
  });

  it('serve the satellite layer from its own route, ahead of the generic one', () => {
    expect(path('satelliteTile')).toBe('tiles/sat/:z/:x/:y');
    expect(path('tile')).toBe('tiles/:layer/:z/:x/:y');
    const names = Object.getOwnPropertyNames(SwipePlacesController.prototype);
    expect(names.indexOf('satelliteTile')).toBeLessThan(names.indexOf('tile'));
  });
});

describe('what the tile folder is kept out of', () => {
  const root = join(import.meta.dirname, '../../../..');
  it('keeps the folder out of git and out of the API image', () => {
    const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');
    const dockerignore = readFileSync(join(root, 'neoqlick-backend/.dockerignore'), 'utf8');
    expect(gitignore).toMatch(/^neoqlick-backend\/swipe-tiles\/?$/m);
    expect(dockerignore).toMatch(/^swipe-tiles\/?$/m);
  });
});
