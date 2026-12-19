import 'reflect-metadata';
import { Writable } from 'node:stream';
import { Body, Controller, Get, Post, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LoggerModule, Logger } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ProblemDetailsFilter,
  type ErrorRecorder,
} from '../../common/filters/problem-details.filter.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import { buildLoggerParams } from '../../config/logger.js';
import { flashPrivateHeaders } from './swipe-flash.headers.js';

const FLASH = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const KEY = 'W4532022';
const TOKEN = 'Zk3Q9x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const QUERY = 'SECRETQUERYTEXT';
const SECRETS = [FLASH, KEY, TOKEN, QUERY, '41.385', '31337', '27182'];

/**
 * The routes of the sticker, working or failing, and a control route that is logged. What a failure
 * says is what a library or a driver would: an id or a token, never a position (the code of the
 * places never puts one in a message).
 */
@Controller('swipe')
class Routes {
  @Post('places/search')
  search(@Body() body: unknown) {
    return { ok: true, echoed: Object.keys(body as object) };
  }

  @Post('places/nearby')
  nearby(): never {
    throw new Error('forced nearby');
  }

  @Get('places/:key')
  page(): never {
    throw new Error(`forced ${FLASH} twice ${FLASH}`);
  }

  @Get('tiles/:layer/:z/:x/:y')
  tile(): never {
    throw new Error(`forced ${TOKEN}`);
  }

  @Get('me')
  me() {
    return { ok: true };
  }
}

describe('what the logs say about the places and their tiles', () => {
  let app: INestApplication;
  let output = '';
  const record = vi.fn<ErrorRecorder['record']>().mockResolvedValue();

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const { pinoHttp } = buildLoggerParams({
      logLevel: 'info',
      isDevelopment: false,
    } as AppConfigService) as { pinoHttp: Record<string, unknown> };
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [pinoHttp, stream] as never })],
      controllers: [Routes],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    app.setGlobalPrefix('v1');
    app.use(flashPrivateHeaders);
    app.useGlobalFilters(new ProblemDetailsFilter({ record }));
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });

  it('write no request line for a lookup, a page or a tile, and still write one for another route', async () => {
    output = '';
    const server = app.getHttpServer();
    await request(server)
      .post('/v1/swipe/places/search')
      .send({ q: QUERY, lat: 41.385, lon: 2.173 })
      .expect(201);
    await request(server)
      .post('/v1/swipe/places/nearby')
      .send({ lat: 41.385, lon: 2.173 })
      .expect(500);
    await request(server).get(`/v1/swipe/places/${KEY}?flash=${FLASH}`).expect(500);
    await request(server)
      .get(`/V1/SWIPE/PLACES/${KEY}?flash=${FLASH}&highlight=${FLASH}`)
      .expect(500);
    await request(server).get(`/v1/swipe/tiles/osm/15/31337/27182.png?t=${TOKEN}`).expect(500);
    await request(server).get(`/v1/Swipe/Tiles/SAT/15/31337/27182.png?t=${TOKEN}`).expect(500);
    for (const secret of SECRETS) expect(output).not.toContain(secret);
    expect(output).not.toContain('request completed');
    // The control: the logger writes a line for any other route, so the silence above is on purpose.
    output = '';
    await request(server).get('/v1/swipe/me').expect(200);
    expect(output).toContain('/v1/swipe/me');
    expect(output).toContain('request completed');
  });

  it('says the reduced path of a failure, with nothing the query or the path carried', async () => {
    output = '';
    record.mockClear();
    const server = app.getHttpServer();
    await request(server)
      .post('/v1/swipe/places/nearby')
      .send({ lat: 41.385, lon: 2.173 })
      .expect(500);
    await request(server).get(`/v1/swipe/places/${KEY}?flash=${FLASH}`).expect(500);
    await request(server).get(`/v1/swipe/tiles/osm/15/31337/27182.png?t=${TOKEN}`).expect(500);
    expect(output).toContain('Unhandled error on POST /v1/swipe/places/nearby');
    expect(output).toContain('Unhandled error on GET /v1/swipe/places/[redacted]');
    expect(output).toContain('Unhandled error on GET /v1/swipe/tiles/[redacted]');
    for (const secret of SECRETS) expect(output).not.toContain(secret);
    expect(record).toHaveBeenCalledTimes(3);
    for (const [input] of record.mock.calls) {
      const text = JSON.stringify(input);
      for (const secret of SECRETS) expect(text).not.toContain(secret);
      expect(input.path).toMatch(
        /^\/v1\/swipe\/(places\/(nearby|\[redacted\])|tiles\/\[redacted\])$/,
      );
    }
  });

  it('marks even a failure private, and keeps the whole path of a route that is not one of them', async () => {
    const res = await request(app.getHttpServer())
      .get(`/v1/swipe/places/${KEY}?flash=${FLASH}`)
      .expect(500);
    expect(res.headers['cache-control']).toBe('no-store, private');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });
});
