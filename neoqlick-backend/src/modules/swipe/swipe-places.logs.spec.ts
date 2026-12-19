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

const FLASH = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const KEY = 'W4532022';
const TOKEN = 'Zk3Q9x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const QUERY = 'SECRETQUERYTEXT';
/** What a body or a query token carries: none of it may ever reach a line. */
const NEVER = [QUERY, '41.385', '2.173', TOKEN];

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
  page() {
    return { ok: true };
  }

  @Get('tiles/:layer/:z/:x/:y')
  tile() {
    return { ok: true };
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
    app.useGlobalFilters(new ProblemDetailsFilter({ record }));
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });

  /** The request lines written since `output` was cleared, parsed. */
  const lines = () =>
    output
      .split('\n')
      .filter((line) => line.includes('request completed') || line.includes('request errored'))
      .map(
        (line) => JSON.parse(line) as { req: Record<string, unknown>; res: { statusCode: number } },
      );

  it('write a request line for a lookup, a page and a tile, with the path, the status and the address', async () => {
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
    await request(server).get(`/v1/swipe/places/${KEY}?flash=${FLASH}`).expect(200);
    await request(server).get(`/v1/swipe/tiles/osm/15/17001/11002.png?t=${TOKEN}`).expect(200);
    const written = lines();
    expect(written.map((line) => [line.req.method, line.res.statusCode])).toEqual([
      ['POST', 201],
      ['POST', 500],
      ['GET', 200],
      ['GET', 200],
    ]);
    expect(written.map((line) => line.req.url)).toEqual([
      '/v1/swipe/places/search',
      '/v1/swipe/places/nearby',
      `/v1/swipe/places/${KEY}?flash=${FLASH}`,
      '/v1/swipe/tiles/osm/15/17001/11002.png?t=[redacted]',
    ]);
    for (const line of written) expect(line.req.remoteAddress).toMatch(/127\.0\.0\.1|::1/);
  });

  it('never write a body, a position, a search text or the value of a token', async () => {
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
    await request(server)
      .get(`/v1/swipe/tiles/sat/15/17001/11002.png?t=${TOKEN}&token=${TOKEN}`)
      .expect(200);
    expect(lines()).toHaveLength(3);
    for (const secret of NEVER) expect(output).not.toContain(secret);
    expect(output).toContain('[redacted]');
  });

  it('keeps the error group and its mail free of a body too, and keeps the whole path', async () => {
    output = '';
    record.mockClear();
    await request(app.getHttpServer())
      .post('/v1/swipe/places/nearby')
      .send({ lat: 41.385, lon: 2.173 })
      .expect(500);
    expect(output).toContain('Unhandled error on POST /v1/swipe/places/nearby');
    expect(record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(record.mock.calls)).not.toMatch(/41\.385|2\.173/);
    expect(record.mock.calls[0]![0].path).toBe('/v1/swipe/places/nearby');
  });
});
