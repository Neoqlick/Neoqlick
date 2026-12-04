import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COUNT_BY_SUBSCRIBER_KEY } from '../../common/decorators/count-by-subscriber.decorator.js';
import { DAY_THROTTLER } from '../../common/throttlers.js';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator.js';
import { CruisingMapController } from './cruising-map.controller.js';

const proto = CruisingMapController.prototype;
const limit = (handler: object, name: string): unknown =>
  Reflect.getMetadata(`THROTTLER:LIMIT${name}`, handler);
const ttl = (handler: object, name: string): unknown =>
  Reflect.getMetadata(`THROTTLER:TTL${name}`, handler);

describe('the satellite routes', () => {
  it('are public (the map is) and bounded by their own limits', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, CruisingMapController)).toBe(true);
    // The token: 6 an hour per address.
    expect(limit(proto.token, 'default')).toBe(6);
    expect(ttl(proto.token, 'default')).toBe(3_600_000);
    // The tile: 600 a minute and 1,500 a day per address.
    expect(limit(proto.tile, 'default')).toBe(600);
    expect(ttl(proto.tile, 'default')).toBe(60_000);
    expect(limit(proto.tile, DAY_THROTTLER)).toBe(1_500);
    expect(ttl(proto.tile, DAY_THROTTLER)).toBe(86_400_000);
    // The quotas count the network, not the address.
    expect(Reflect.getMetadata(COUNT_BY_SUBSCRIBER_KEY, proto.token)).toBe(true);
    expect(Reflect.getMetadata(COUNT_BY_SUBSCRIBER_KEY, proto.tile)).toBe(true);
  });

  it('write nothing to disk: the tile code does not even import the file system', () => {
    for (const file of [
      'cruising-map.controller.ts',
      'esri-tile.service.ts',
      'esri-usage.repository.ts',
      'map-token.service.ts',
      'map-tiles.rules.ts',
      '../../common/network.ts',
      'satellite-limit.filter.ts',
    ]) {
      const source = readFileSync(join(import.meta.dirname, file), 'utf8');
      expect(source).not.toMatch(/node:fs|from 'fs'|writeFile|createWriteStream|appendFile/);
    }
  });
});
