import { describe, expect, it } from 'vitest';
import {
  clockMinutes,
  dataFits,
  entriesOver,
  expiresAtFor,
  inQuietHours,
  isValidTimeZone,
  localDay,
  localMinutes,
  MAX_NOTIFICATIONS,
  mergeData,
  NOTIFICATION_KEEP_MS,
} from './notification.rules.js';

const at = (iso: string) => new Date(iso);

describe('notification rules', () => {
  it('expires an entry 30 days after it was created', () => {
    const created = new Date('2026-12-18T10:00:00Z');
    expect(expiresAtFor(created).toISOString()).toBe('2027-01-17T10:00:00.000Z');
    expect(NOTIFICATION_KEEP_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });

  it('keeps 200 entries and says how many go', () => {
    expect(MAX_NOTIFICATIONS).toBe(200);
    expect(entriesOver(200)).toBe(0);
    expect(entriesOver(201)).toBe(1);
    expect(entriesOver(5, 3)).toBe(2);
  });

  it('limits data to 1 KB', () => {
    expect(dataFits({ a: 'x'.repeat(900) })).toBe(true);
    expect(dataFits({ a: 'x'.repeat(1100) })).toBe(false);
  });

  it('adds up counted kinds and replaces the others', () => {
    expect(mergeData(true, { count: 2 }, { count: 1 })).toEqual({ count: 3 });
    expect(mergeData(true, null, { count: 1 })).toEqual({ count: 1 });
    expect(mergeData(false, { spotId: 'a' }, { spotId: 'b' })).toEqual({ spotId: 'b' });
  });

  it('checks the time zone against the platform list', () => {
    expect(isValidTimeZone('Europe/Madrid')).toBe(true);
    for (const zone of [
      'UTC',
      'Etc/UTC',
      'Asia/Kolkata',
      'Europe/Kyiv',
      'Asia/Ho_Chi_Minh',
      'America/Argentina/Buenos_Aires',
    ]) {
      expect(isValidTimeZone(zone)).toBe(true);
    }
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    for (const offset of ['+01', '-05', 'GMT', 'EST']) expect(isValidTimeZone(offset)).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(5)).toBe(false);
    expect(isValidTimeZone("Europe/Madrid'; DROP TABLE")).toBe(false);
    expect(isValidTimeZone(`Europe/${'x'.repeat(70)}`)).toBe(false);
    expect(isValidTimeZone('Europe/Madrid ')).toBe(false);
  });

  it('reads the local day and clock of a zone, whatever the machine', () => {
    // 23:30 UTC on 18 December is already the 19th in Madrid (UTC+1) and still the 18th in Lima.
    const now = new Date('2026-12-18T23:30:00Z');
    expect(localDay(now, 'UTC')).toBe('2026-12-18');
    expect(localDay(now, 'Europe/Madrid')).toBe('2026-12-19');
    expect(localDay(now, 'America/Lima')).toBe('2026-12-18');
    expect(localMinutes(now, 'Europe/Madrid')).toBe(30);
    expect(localMinutes(now, 'America/Lima')).toBe(18 * 60 + 30);
    // Midnight is 0, never 24.
    expect(localMinutes(new Date('2026-12-18T00:05:00Z'), 'UTC')).toBe(5);
  });

  it('parses clock times', () => {
    expect(clockMinutes('23:00')).toBe(1380);
    expect(clockMinutes('00:00')).toBe(0);
    expect(clockMinutes('24:00')).toBeNull();
    expect(clockMinutes('7:00')).toBeNull();
  });

  describe('quiet hours', () => {
    const base = { timeZone: 'Europe/Madrid', quietFrom: '23:00', quietTo: '08:00' };

    it('are off unless the person turned them on', () => {
      expect(inQuietHours(at('2026-12-18T23:30:00Z'), { ...base, quietEnabled: false })).toBe(
        false,
      );
    });

    it('cross midnight on the local clock', () => {
      const on = { ...base, quietEnabled: true };
      // Madrid is UTC+1 in December: 22:30Z is 23:30 local (quiet), 06:59Z is 07:59 (quiet),
      // 07:00Z is 08:00 (over), 21:59Z is 22:59 (not yet).
      expect(inQuietHours(at('2026-12-18T22:30:00Z'), on)).toBe(true);
      expect(inQuietHours(at('2026-12-19T06:59:00Z'), on)).toBe(true);
      expect(inQuietHours(at('2026-12-19T07:00:00Z'), on)).toBe(false);
      expect(inQuietHours(at('2026-12-18T21:59:00Z'), on)).toBe(false);
      expect(inQuietHours(at('2026-12-18T22:00:00Z'), on)).toBe(true);
    });

    it('never apply without a zone', () => {
      expect(
        inQuietHours(at('2026-12-18T22:30:00Z'), { ...base, timeZone: null, quietEnabled: true }),
      ).toBe(false);
    });

    it('follow a change of zone', () => {
      const now = at('2026-12-18T22:30:00Z');
      expect(inQuietHours(now, { ...base, quietEnabled: true })).toBe(true);
      expect(inQuietHours(now, { ...base, quietEnabled: true, timeZone: 'America/Lima' })).toBe(
        false,
      );
    });

    it('work inside one day and an empty interval is never quiet', () => {
      const day = { ...base, quietEnabled: true, quietFrom: '13:00', quietTo: '15:00' };
      expect(inQuietHours(at('2026-12-18T12:30:00Z'), day)).toBe(true);
      expect(inQuietHours(at('2026-12-18T14:00:00Z'), day)).toBe(false);
      expect(
        inQuietHours(at('2026-12-18T12:30:00Z'), { ...day, quietFrom: '13:00', quietTo: '13:00' }),
      ).toBe(false);
    });
  });
});
