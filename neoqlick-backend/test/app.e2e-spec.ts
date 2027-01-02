import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { hashRefreshToken, REFRESH_REPLAY_MS } from '../src/modules/auth/auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const suffix = randomUUID().slice(0, 8);
const admin = {
  email: `e2e-admin-${suffix}@neoqlick.test`,
  password: 'e2e-admin-password-1234',
  name: 'E2E Admin',
};
const clientEmail = `e2e-client-${suffix}@neoqlick.test`;

describe('Neoqlick API (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();

    prisma = app.get(PrismaService);
    await prisma.user.create({
      data: {
        email: admin.email,
        name: admin.name,
        role: Role.ADMIN,
        passwordHash: await argon2.hash(admin.password, { type: argon2.argon2id }),
      },
    });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({ where: { email: { in: [admin.email, clientEmail] } } });
    }
    await app?.close();
  });

  it('GET /v1/health reports the database as up', async () => {
    const res = await request(app.getHttpServer()).get('/v1/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.info?.database?.status).toBe('up');
  });

  it('POST /v1/auth/register with an invalid body returns a 400 problem+json', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ name: '', email: 'not-an-email', password: 'short', locale: 'fr' })
      .expect(400);

    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.body).toMatchObject({
      type: 'about:blank',
      status: 400,
      instance: '/v1/auth/register',
    });
    expect(Array.isArray(res.body.errors)).toBe(true);
    expect(res.body.errors.length).toBeGreaterThan(0);
  });

  it('POST /v1/auth/login with wrong credentials returns 401', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ email: admin.email, password: 'definitely-wrong' })
      .expect(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
  });

  it('resets a forgotten password with a one-time token', async () => {
    const server = app.getHttpServer();
    const email = `e2e-reset-${suffix}@neoqlick.test`;
    const user = await prisma.user.create({
      data: {
        email,
        name: 'E2E Reset',
        role: Role.CLIENT,
        passwordHash: await argon2.hash('forgotten-password-1', { type: argon2.argon2id }),
      },
    });
    try {
      // Same answer whether or not the account exists.
      await request(server)
        .post('/v1/auth/password-reset/request')
        .send({ email: `nobody-${suffix}@neoqlick.test`, locale: 'es' })
        .expect(202);
      await request(server)
        .post('/v1/auth/password-reset/request')
        .send({ email, locale: 'es' })
        .expect(202);
      const issued = await prisma.passwordResetToken.findMany({ where: { userId: user.id } });
      expect(issued).toHaveLength(1);
      expect(issued[0]?.usedAt).toBeNull();

      // The emailed token never reaches the test, so plant one with a known value.
      const token = `e2e-token-${randomUUID()}`;
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(token),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const expired = `e2e-expired-${randomUUID()}`;
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(expired),
          expiresAt: new Date(Date.now() - 1000),
        },
      });
      // A session opened with the old password. Created directly: /auth/login is rate limited
      // and the admin flow below needs its attempts.
      const session = await prisma.session.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(`e2e-session-${randomUUID()}`),
          familyId: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        },
      });

      await request(server)
        .post('/v1/auth/password-reset/confirm')
        .send({ token: expired, newPassword: 'brand-new-password-2' })
        .expect(400);
      await request(server)
        .post('/v1/auth/password-reset/confirm')
        .send({ token, newPassword: 'short' })
        .expect(400);
      await request(server)
        .post('/v1/auth/password-reset/confirm')
        .send({ token, newPassword: 'brand-new-password-2' })
        .expect(204);
      // One use only.
      await request(server)
        .post('/v1/auth/password-reset/confirm')
        .send({ token, newPassword: 'another-password-3' })
        .expect(400);

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        include: { sessions: true },
      });
      expect(await argon2.verify(after.passwordHash, 'brand-new-password-2')).toBe(true);
      expect(after.sessions.find((item) => item.id === session.id)?.revokedAt).not.toBeNull();
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it('rejects admin routes without a token', async () => {
    const res = await request(app.getHttpServer()).get('/v1/admin/users').expect(401);
    expect(res.body.status).toBe(401);
  });

  it('runs an admin flow: login, me, users, password, refresh, logout', async () => {
    const server = app.getHttpServer();

    const login = await request(server)
      .post('/v1/auth/login')
      .send({ email: admin.email.toUpperCase(), password: admin.password })
      .expect(200);
    expect(login.body.user).toMatchObject({ email: admin.email, role: 'ADMIN', name: admin.name });
    expect(login.body.expiresIn).toBe(900);
    const auth = { Authorization: `Bearer ${login.body.accessToken as string}` };

    const me = await request(server).get('/v1/auth/me').set(auth).expect(200);
    expect(me.body).toMatchObject({ email: admin.email, role: 'ADMIN' });

    const created = await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({
        email: clientEmail,
        name: 'E2E Client',
        password: 'client-password-1234',
        role: 'CLIENT',
      })
      .expect(201);
    expect(created.body).not.toHaveProperty('passwordHash');
    await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({ email: clientEmail, name: 'Dup', password: 'client-password-1234', role: 'CLIENT' })
      .expect(409);

    const clientLogin = await request(server)
      .post('/v1/auth/login')
      .send({ email: clientEmail, password: 'client-password-1234' })
      .expect(200);
    const clientAuth = { Authorization: `Bearer ${clientLogin.body.accessToken as string}` };
    await request(server).get('/v1/admin/users').set(clientAuth).expect(403);

    // Changing the password keeps the calling session and signs out the others.
    const otherDevice = await request(server)
      .post('/v1/auth/login')
      .send({ email: clientEmail, password: 'client-password-1234' })
      .expect(200);
    const wrongCurrent = await request(server)
      .post('/v1/auth/password')
      .set(clientAuth)
      .send({
        currentPassword: 'not-my-password',
        newPassword: 'client-password-5678',
        refreshToken: clientLogin.body.refreshToken,
      })
      .expect(400);
    expect(wrongCurrent.body.errors).toEqual([
      { path: 'currentPassword', message: 'Current password is incorrect' },
    ]);
    await request(server)
      .post('/v1/auth/password')
      .set(clientAuth)
      .send({
        currentPassword: 'client-password-1234',
        newPassword: 'client-password-5678',
        refreshToken: clientLogin.body.refreshToken,
      })
      .expect(204);
    // Read from the database: /auth/refresh is rate limited and this flow already uses it.
    const activeSessions = await prisma.session.findMany({
      where: { user: { email: clientEmail }, revokedAt: null },
    });
    expect(activeSessions.map((session) => session.tokenHash)).toEqual([
      hashRefreshToken(clientLogin.body.refreshToken as string),
    ]);
    expect(otherDevice.body.refreshToken).not.toBe(clientLogin.body.refreshToken);
    await request(server)
      .post('/v1/auth/login')
      .send({ email: clientEmail, password: 'client-password-1234' })
      .expect(401);

    // Two tabs renew at once, and a third a moment later: one replacement for all.
    const renew = () =>
      request(server)
        .post('/v1/auth/refresh')
        .send({ refreshToken: login.body.refreshToken })
        .expect(200);
    const [refreshed, other] = await Promise.all([renew(), renew()]);
    expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);
    expect(other.body.refreshToken).toBe(refreshed.body.refreshToken);
    expect((await renew()).body.refreshToken).toBe(refreshed.body.refreshToken);

    // Later, the rotated token revokes the whole family, including the new token.
    await prisma.session.update({
      where: { tokenHash: hashRefreshToken(login.body.refreshToken as string) },
      data: { revokedAt: new Date(Date.now() - REFRESH_REPLAY_MS) },
    });
    await request(server)
      .post('/v1/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(401);
    await request(server)
      .post('/v1/auth/refresh')
      .send({ refreshToken: refreshed.body.refreshToken })
      .expect(401);

    await request(server)
      .post('/v1/auth/logout')
      .set(clientAuth)
      .send({ refreshToken: clientLogin.body.refreshToken })
      .expect(204);
    await request(server)
      .post('/v1/auth/refresh')
      .send({ refreshToken: clientLogin.body.refreshToken })
      .expect(401);
  });
});
