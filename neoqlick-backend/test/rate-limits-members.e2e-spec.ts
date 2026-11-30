import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';

// Its own file, so its own app and its own throttler counters. `POST /auth/2fa/enable` needs a
// session and is limited to 5 a minute; `POST /auth/login` is public and limited to 5 a minute
// per IP. The web container is one address for every member, so the tests send the same
// `X-Forwarded-For` for everybody (one trusted proxy hop).
const WEB = '198.51.100.10';
const LIMIT = 5;

const forged = (): string =>
  new JwtService({ secret: 'not-the-api-secret-not-the-api-secret' }).sign({
    sub: randomUUID(),
    email: 'a@neoqlick.test',
    name: 'Forged',
    role: 'ADMIN',
  });
const expired = (jwt: JwtService): string =>
  jwt.sign(
    { sub: randomUUID(), email: 'a@neoqlick.test', name: 'Old', role: 'CLIENT' },
    { expiresIn: -60 },
  );

describe('Rate limits per member (e2e)', () => {
  let app: NestExpressApplication;
  let jwt: JwtService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    await app?.close();
  });

  const token = (sub: string = randomUUID(), sid: string = randomUUID()): string =>
    jwt.sign({ sub, email: `${sub}@neoqlick.test`, name: 'Member', role: 'CLIENT', sid });

  async function hit(ip: string, bearer?: string): Promise<number> {
    const req = request(app.getHttpServer()).post('/v1/auth/2fa/enable').set('X-Forwarded-For', ip);
    if (bearer) req.set('Authorization', `Bearer ${bearer}`);
    return (await req.send({})).status;
  }

  async function burst(count: number, ip: string, bearer: () => string | undefined) {
    const statuses: number[] = [];
    for (let i = 0; i < count; i += 1) statuses.push(await hit(ip, bearer()));
    return statuses;
  }

  it('does not share the allowance between two members behind one address', async () => {
    const ada = token();
    const grace = token();
    const adaStatuses = await burst(LIMIT + 1, WEB, () => ada);
    expect(adaStatuses.slice(0, LIMIT)).not.toContain(429);
    expect(adaStatuses[LIMIT]).toBe(429);
    // Ada used hers up; Grace, behind the same address, still has her own.
    expect(await hit(WEB, grace)).not.toBe(429);
  });

  it('counts one member with two sessions (and two addresses) once', async () => {
    const sub = randomUUID();
    const phone = token(sub, 'session-phone');
    const laptop = token(sub, 'session-laptop');
    const statuses = [
      ...(await burst(3, '198.51.100.21', () => phone)),
      ...(await burst(2, '198.51.100.22', () => laptop)),
    ];
    expect(statuses).not.toContain(429);
    expect(await hit('198.51.100.23', phone)).toBe(429);
  });

  it('keeps limiting anonymous callers by address', async () => {
    const ip = '198.51.100.31';
    const statuses = await burst(LIMIT + 1, ip, () => undefined);
    expect(statuses.slice(0, LIMIT)).toEqual(Array(LIMIT).fill(401));
    expect(statuses[LIMIT]).toBe(429);
    expect(await hit('198.51.100.32')).toBe(401);
  });

  it('gives no fresh allowance for an invented, forged or expired token', async () => {
    const ip = '198.51.100.41';
    const attempts = [forged, () => expired(jwt), () => 'not-a-jwt', forged, () => expired(jwt)];
    const statuses: number[] = [];
    for (const attempt of attempts.slice(0, 5)) statuses.push(await hit(ip, attempt()));
    // Five different invented identities exhausted the one IP bucket: a real member behind
    // the same address is the only caller with a bucket of its own.
    expect(statuses).not.toContain(429);
    expect(await hit(ip, forged())).toBe(429);
    expect(await hit(ip, expired(jwt))).toBe(429);
    expect(await hit(ip)).toBe(429);
    expect(await hit(ip, token())).not.toBe(429);
  });

  it('limits sign-in per address whatever tokens come with it', async () => {
    const ip = '198.51.100.51';
    const login = async (bearer: string): Promise<number> =>
      (
        await request(app.getHttpServer())
          .post('/v1/auth/login')
          .set('X-Forwarded-For', ip)
          .set('Authorization', `Bearer ${bearer}`)
          .send({ email: 'nobody@neoqlick.test', password: 'wrong-password-123' })
      ).status;
    const statuses: number[] = [];
    for (let i = 0; i < LIMIT; i += 1) statuses.push(await login(token()));
    expect(statuses).not.toContain(429);
    // A different, valid member token does not open a new sign-in bucket.
    expect(await login(token())).toBe(429);
  });
});
