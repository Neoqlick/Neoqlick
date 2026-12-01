import 'reflect-metadata';
import { Writable } from 'node:stream';
import { Controller, Get, Post, type INestApplication } from '@nestjs/common';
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

const ID = '3f8a2b1c-0d4e-4f5a-8b6c-7d8e9f0a1b2c';
const TOKEN = 'Zk3Q9x_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
const NICKNAME = 'secretnick_77';
const REF = 'FQ7ZK3M9XA';
const SECRETS = [ID, TOKEN, NICKNAME, REF];

/** What the database driver says: the name and code of Prisma's error, and the values of the query. */
class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2010';
  constructor() {
    super(
      `Invalid \`prisma.swipeFlashView.findUnique()\` invocation: where: { tokenHash: "${TOKEN}", flashId: "${ID}" } nickname ${NICKNAME} ref ${REF}`,
    );
    this.name = 'PrismaClientKnownRequestError';
  }
}

/** The routes of Flash that fail, and a route that is not Flash's, failing the same way. */
@Controller('swipe')
class FailingController {
  @Post('flashes/:id/view')
  view(): never {
    throw new PrismaClientKnownRequestError();
  }

  @Get('flash-files/:token')
  file(): never {
    throw new Error(`forced ${TOKEN} ${ID} ${REF} twice ${ID}`);
  }

  @Get('flashes/:id')
  closed(): never {
    throw new PrismaClientKnownRequestError();
  }

  @Get('flashes/:id/fine')
  fine() {
    return { ok: true };
  }

  @Get('other/:id')
  other(): never {
    throw new Error('forced other');
  }
}

describe('what the logs say about Flash (design flash-v3, 9)', () => {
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
    } as AppConfigService) as {
      pinoHttp: Record<string, unknown>;
    };
    const moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [pinoHttp, stream] as never })],
      controllers: [FailingController],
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

  const logged = () => output;

  it('writes no request line for any Flash member route, whatever the letters, success or error', async () => {
    output = '';
    const server = app.getHttpServer();
    await request(server).get(`/v1/swipe/flashes/${ID}/fine`).expect(200);
    await request(server).post(`/v1/swipe/flashes/${ID}/view`).expect(500);
    await request(server).get(`/v1/swipe/flash-files/${TOKEN}`).expect(500);
    await request(server).get(`/v1/SWIPE/Flashes/${ID}?nick=${NICKNAME}`).expect(500);
    await request(server).get(`/v1/Swipe/Flash-Files/${TOKEN}`).expect(500);
    for (const secret of SECRETS) expect(logged()).not.toContain(secret);
    // The control: a request to any other route is still logged, with its own path.
    output = '';
    await request(server).get('/v1/swipe/other/abc').expect(500);
    expect(logged()).toContain('/v1/swipe/other/abc');
    expect(logged()).toContain('"req"');
  });

  it('says the reduced path, a database error by its name and code, and no value of a query, on a 500', async () => {
    output = '';
    record.mockClear();
    const server = app.getHttpServer();
    await request(server).post(`/v1/swipe/flashes/${ID}/view`).expect(500);
    await request(server).get(`/v1/swipe/flashes/${ID}`).expect(500);
    await request(server).get(`/v1/swipe/flash-files/${TOKEN}`).expect(500);
    for (const secret of SECRETS) expect(logged()).not.toContain(secret);
    expect(logged()).toContain('Unhandled error on POST /v1/swipe/flashes/[redacted]/view');
    expect(logged()).toContain('Unhandled error on GET /v1/swipe/flashes/[redacted]');
    expect(logged()).toContain('Unhandled error on GET /v1/swipe/flash-files/[redacted]');
    expect(logged()).toContain('database error P2010');
    expect(logged()).toContain('forced [redacted] [redacted] [redacted] twice [redacted]');
    // The error group and the mail it makes carry the same: nothing but the reduced path.
    expect(record).toHaveBeenCalledTimes(3);
    for (const [input] of record.mock.calls) {
      const text = JSON.stringify(input);
      for (const secret of SECRETS) expect(text).not.toContain(secret);
      expect(input.path).toMatch(/^\/v1\/swipe\/flash(es|-files)(\/\[redacted\](\/view)?)?$/);
    }
  });

  it('keeps the whole path and message of an error anywhere else', async () => {
    output = '';
    record.mockClear();
    await request(app.getHttpServer()).get('/v1/swipe/other/abc?q=1').expect(500);
    expect(logged()).toContain('Unhandled error on GET /v1/swipe/other/abc?q=1');
    expect(logged()).toContain('forced other');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/v1/swipe/other/abc', message: 'Error: forced other' }),
    );
  });

  it('marks the 500 private as well', async () => {
    const res = await request(app.getHttpServer())
      .get(`/v1/swipe/flash-files/${TOKEN}`)
      .expect(500);
    expect(res.headers['cache-control']).toBe('no-store, private');
  });
});
