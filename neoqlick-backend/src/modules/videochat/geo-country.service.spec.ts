import { describe, expect, it, vi } from 'vitest';
import { GeoCountryService, type CountryDatabase } from './geo-country.service.js';

const TABLE: Record<string, string> = {
  '81.2.69.142': 'gb',
  '8.8.8.8': 'US',
  '2a00:1450:4007:80f::200e': 'IE',
};

/** A database that knows `TABLE`, answers an empty record for the rest and fails on garbage. */
const database: CountryDatabase = {
  get: vi.fn((ip: string) => {
    const code = TABLE[ip];
    return code ? { country: { iso_code: code } } : null;
  }),
};

function service(db: CountryDatabase | null = database) {
  const geo = new GeoCountryService({ geoipDbPath: '/nowhere' } as never);
  geo.use(db);
  return geo;
}

describe('GeoCountryService', () => {
  it('finds the country of a public IPv4 address, in upper case', () => {
    expect(service().country('81.2.69.142')).toBe('GB');
    expect(service().country('8.8.8.8')).toBe('US');
  });

  it('finds the country of an IPv6 address', () => {
    expect(service().country('2a00:1450:4007:80f::200e')).toBe('IE');
  });

  it('reads an IPv4-mapped IPv6 address as IPv4', () => {
    expect(service().country('::ffff:81.2.69.142')).toBe('GB');
  });

  it('is null for an address the database does not know', () => {
    expect(service().country('93.184.216.34')).toBeNull();
  });

  it.each([
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '127.0.0.1',
    '169.254.1.1',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '203.0.113.9',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '2001:db8::1',
    '::ffff:10.0.0.1',
  ])('is null for the private or reserved address %s without asking the database', (ip) => {
    const get = vi.fn(() => ({ country: { iso_code: 'ZZ' } }));
    expect(service({ get }).country(ip)).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it.each(['', 'unknown', 'not-an-ip', '999.1.1.1', '8.8.8'])('is null for %j', (ip) => {
    expect(service().country(ip)).toBeNull();
  });

  it('is null without an address', () => {
    expect(service().country(undefined)).toBeNull();
  });

  it('is null without a database', () => {
    expect(service(null).country('8.8.8.8')).toBeNull();
  });

  it('is null when the lookup fails or answers something that is not a country code', () => {
    const failing = service({
      get: () => {
        throw new Error('corrupt');
      },
    });
    expect(failing.country('8.8.8.8')).toBeNull();
    expect(
      service({ get: () => ({ country: { iso_code: 'USA' } }) }).country('8.8.8.8'),
    ).toBeNull();
    expect(service({ get: () => ({ country: {} }) }).country('8.8.8.8')).toBeNull();
  });

  it('starts without a database when the file is missing', async () => {
    const geo = new GeoCountryService({ geoipDbPath: '/nowhere/missing.mmdb' } as never);
    await expect(geo.onModuleInit()).resolves.toBeUndefined();
    expect(geo.country('8.8.8.8')).toBeNull();
  });
});
