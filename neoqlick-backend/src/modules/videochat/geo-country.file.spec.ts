import { describe, expect, it } from 'vitest';
import { GeoCountryService } from './geo-country.service.js';

/**
 * The real DB-IP file's shape (`country.iso_code`). It runs only when `GEOIP_TEST_DB` names the
 * file (the Backend workflow downloads the pinned one); on a machine without it, it is skipped.
 */
describe.skipIf(!process.env['GEOIP_TEST_DB'])('the real country database', () => {
  it('answers ISO codes for public addresses and null for private ones', async () => {
    const geo = new GeoCountryService({ geoipDbPath: process.env['GEOIP_TEST_DB'] } as never);
    await geo.onModuleInit();
    expect(geo.country('8.8.8.8')).toBe('US');
    expect(geo.country('81.2.69.142')).toBe('GB');
    expect(geo.country('2a00:1450:4007:80f::200e')).toMatch(/^[A-Z]{2}$/);
    expect(geo.country('10.0.0.1')).toBeNull();
  });
});
