import { BlockList, isIP } from 'node:net';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import maxmind, { type CountryResponse } from 'maxmind';
import { AppConfigService } from '../../config/app-config.service.js';

/** The part of a country database the lookup needs (the `maxmind` reader fits it). */
export interface CountryDatabase {
  get(ip: string): { country?: { iso_code?: string } } | null;
}

/** Addresses that belong to nobody's country: private, loopback, link-local, documentation... */
const RESERVED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const) {
  RESERVED.addSubnet(network, prefix, 'ipv6');
}

const MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const ISO_ALPHA2 = /^[A-Z]{2}$/;

/**
 * The country a connection comes from, looked up in a local database (DB-IP "IP to Country Lite",
 * architecture 6.1). A pure lookup: nothing is stored or logged, and the address never leaves the
 * server. Without a database every answer is null.
 */
@Injectable()
export class GeoCountryService implements OnModuleInit {
  private readonly logger = new Logger(GeoCountryService.name);
  private database: CountryDatabase | null = null;

  constructor(private readonly config: AppConfigService) {}

  async onModuleInit(): Promise<void> {
    try {
      this.database = await maxmind.open<CountryResponse>(this.config.geoipDbPath);
    } catch {
      this.logger.warn('No country database: the video chat will not show countries');
    }
  }

  /** Uses `database` instead of the file (tests). */
  use(database: CountryDatabase | null): void {
    this.database = database;
  }

  /** ISO 3166-1 alpha-2 (upper case) of `ip`, or null: unknown, private or reserved, or failed. */
  country(ip: string | undefined): string | null {
    if (!this.database || !ip) return null;
    const address = MAPPED.exec(ip)?.[1] ?? ip;
    const family = isIP(address);
    if (family === 0 || RESERVED.check(address, family === 4 ? 'ipv4' : 'ipv6')) return null;
    try {
      const code = this.database.get(address)?.country?.iso_code?.toUpperCase();
      return code && ISO_ALPHA2.test(code) ? code : null;
    } catch {
      return null;
    }
  }
}
