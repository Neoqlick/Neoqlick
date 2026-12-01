import 'reflect-metadata';
import { Controller, Get, type ExecutionContext, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard, ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SwipeController } from '../modules/swipe/swipe.controller.js';
import { PEOPLE_PER_DAY, PEOPLE_PER_MINUTE } from '../modules/swipe/swipe.schemas.js';
import { DAY_THROTTLER, THROTTLERS } from './throttlers.js';

const DAY = 24 * 60 * 60 * 1000;

@Controller('t')
class Probe {
  @Get('plain')
  plain(): string {
    return 'ok';
  }

  @Get('daily')
  @Throttle({ default: { limit: 1000, ttl: 60_000 }, [DAY_THROTTLER]: { limit: 3, ttl: DAY } })
  daily(): string {
    return 'ok';
  }

  @Get('minute')
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  minute(): string {
    return 'ok';
  }
}

describe('the day throttler', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(THROTTLERS)],
      controllers: [Probe],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (path: string) => request(app.getHttpServer()).get(`/t/${path}`);

  it('stops a route that sets it after its own limit, however slowly the minute goes', async () => {
    for (let index = 0; index < 3; index += 1) expect((await get('daily')).status).toBe(200);
    expect((await get('daily')).status).toBe(429);
  });

  it('lets a member in as the window slides: no block beyond it', async () => {
    const storage = app.get(ThrottlerStorage) as unknown as {
      storage: Map<
        string,
        { isBlocked: boolean; blockExpiresAt: number; totalHits: Map<string, number> }
      >;
    };
    for (let index = 0; index < 5; index += 1) await get('daily');
    const records = [...storage.storage.values()].filter((record) =>
      record.totalHits.has(DAY_THROTTLER),
    );
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record).toMatchObject({ isBlocked: false, blockExpiresAt: 0 });
    }
  });

  it('is not counted on a route that does not set it (the minute alone decides)', async () => {
    expect((await get('minute')).status).toBe(200);
    expect((await get('minute')).status).toBe(200);
    expect((await get('minute')).status).toBe(429);
    for (let index = 0; index < 20; index += 1) expect((await get('plain')).status).toBe(200);
  });
});

const on = (handler: object) => ({ getHandler: () => handler }) as unknown as ExecutionContext;

describe('where the day throttler counts', () => {
  const day = THROTTLERS.find((throttler) => throttler.name === DAY_THROTTLER)!;

  it('only on the routes that set it', () => {
    expect(day.skipIf?.(on(Probe.prototype.plain))).toBe(true);
    expect(day.skipIf?.(on(Probe.prototype.minute))).toBe(true);
    expect(day.skipIf?.(on(Probe.prototype.daily))).toBe(false);
  });
});

const limits = (name: 'person' | 'blockPerson') => {
  const handler = SwipeController.prototype[name] as unknown as object;
  const read = (key: string): unknown => Reflect.getMetadata(key, handler);
  return {
    minute: [read('THROTTLER:LIMITdefault'), read('THROTTLER:TTLdefault')],
    day: [read(`THROTTLER:LIMIT${DAY_THROTTLER}`), read(`THROTTLER:TTL${DAY_THROTTLER}`)],
  };
};

describe('the limits of a person page and of the block from it', () => {
  it.each(['person', 'blockPerson'] as const)('%s: 30 a minute and 300 a day', (name) => {
    expect(limits(name)).toEqual({ minute: [30, 60_000], day: [300, DAY] });
    expect([PEOPLE_PER_MINUTE, PEOPLE_PER_DAY]).toEqual([30, 300]);
  });
});
