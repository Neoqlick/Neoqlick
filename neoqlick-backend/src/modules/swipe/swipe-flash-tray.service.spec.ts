import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type {
  CircleRow,
  SwipeFlashLifeRepository,
  TrayPersonRow,
} from './swipe-flash-life.repository.js';
import { SwipeFlashLifeService } from './swipe-flash-life.service.js';
import { ageHours, TRAY_FLASHES_MAX, TRAY_PEOPLE_MAX } from './swipe-flash.rules.js';
import type { SwipeRepository } from './swipe.repository.js';
import type { FlashStorage } from './swipe.storage.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';

const HOUR = 60 * 60_000;
const NOW = new Date('2026-12-04T12:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

describe('ageHours', () => {
  it.each([
    [0, 0],
    [59 * 60_000, 0],
    [HOUR - 1, 0],
    [HOUR, 1],
    [HOUR + 1, 1],
    [5.5 * HOUR, 5],
    [23.99 * HOUR, 23],
    [-5 * HOUR, 0],
  ])('says %i ms ago is %i whole hours, never negative', (ms, hours) => {
    expect(ageHours(new Date(NOW.getTime() - ms), NOW)).toBe(hours);
  });

  it('is the 30 people of 3 Flashes of the spec', () => {
    expect([TRAY_PEOPLE_MAX, TRAY_FLASHES_MAX]).toEqual([30, 3]);
  });
});

describe('the tray as the service shapes it', () => {
  const profile = {
    userId: 'viewer-id',
    nickname: 'viewer_nick',
    termsVersion: SWIPE_TERMS_VERSION,
    adultConfirmedAt: new Date(),
    seeking: [],
    ageMin: 18,
    ageMax: 99,
    sameCountry: false,
    country: null,
    suspendedAt: null,
    suspendedUntil: null,
  };

  function build(rows: TrayPersonRow[], circles: { fromMatch: boolean; row: CircleRow }[] = []) {
    const repository = {
      viewerAllowed: vi.fn(async () => true),
      circles: vi.fn(async () => circles),
      tray: vi.fn(async () => rows),
      ownTray: vi.fn(async () => ({ photoId: 'my-photo', live: 2 })),
    };
    const service = new SwipeFlashLifeService(
      repository as unknown as SwipeFlashLifeRepository,
      { findProfile: async () => profile } as unknown as SwipeRepository,
      {} as FlashStorage,
      { nodeEnv: 'test' } as AppConfigService,
    );
    return { service, repository };
  }

  it('turns the rows into people: unseen counted, the newest age, once, whole hours', async () => {
    const { service, repository } = build([
      {
        nickname: 'ana',
        verified: true,
        fromMatch: true,
        photoId: 'p1',
        flashes: [
          { id: 'f1', viewMode: 'ONCE', seen: false, createdAt: at(5.9) },
          { id: 'f2', viewMode: 'WINDOW', seen: true, createdAt: at(0.2) },
        ],
      },
    ]);
    const body = await service.circles('viewer-id', NOW);
    expect(body.people).toStrictEqual([
      {
        nickname: 'ana',
        verified: true,
        fromMatch: true,
        photoId: 'p1',
        unseen: 1,
        ageHours: 0,
        flashes: [
          { id: 'f1', once: true, seen: false, ageHours: 5 },
          { id: 'f2', once: false, seen: true, ageHours: 0 },
        ],
      },
    ]);
    expect(body.mine).toStrictEqual({ photoId: 'my-photo', nickname: 'viewer_nick', live: 2 });
    expect(repository.tray).toHaveBeenCalledWith(expect.anything(), NOW, 30, 3);
  });

  it('answers items exactly as before, from the same rows, and adds nothing to them', async () => {
    const { service } = build(
      [],
      [
        {
          fromMatch: true,
          row: { id: 'a', viewMode: 'ONCE', nickname: 'x', verified: false, seen: false },
        },
        {
          fromMatch: false,
          row: { id: 'b', viewMode: 'WINDOW', nickname: null, verified: true, seen: true },
        },
      ],
    );
    const body = await service.circles('viewer-id', NOW);
    expect(JSON.stringify(body.items)).toBe(
      '[{"id":"a","nickname":"x","verified":false,"fromMatch":true,"once":true,"seen":false},' +
        '{"id":"b","nickname":null,"verified":true,"fromMatch":false,"once":false,"seen":true}]',
    );
    expect(body.people).toEqual([]);
  });

  it('refuses a caller with no standing before reading any tray', async () => {
    const { service, repository } = build([]);
    repository.viewerAllowed.mockResolvedValue(false);
    await expect(service.circles('viewer-id', NOW)).rejects.toMatchObject({ status: 403 });
    expect(repository.tray).not.toHaveBeenCalled();
    expect(repository.ownTray).not.toHaveBeenCalled();
  });
});
