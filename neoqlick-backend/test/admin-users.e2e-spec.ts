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
import { PrismaService } from '../src/prisma/prisma.service.js';

// Its own file, so its own app: login is limited to 5 per minute and per IP.
const tag = randomUUID().slice(0, 8);
const password = 'manage-password-1';
const admin = { email: `e2e-mg-admin-${tag}@neoqlick.test`, password };

describe('Managing users from the admin panel (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  let adminId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await prisma.user.create({
      data: { email: admin.email, name: 'Luis', role: Role.ADMIN, passwordHash },
    });
    adminId = user.id;
    const login = await request(app.getHttpServer()).post('/v1/auth/login').send(admin).expect(200);
    auth = { Authorization: `Bearer ${login.body.accessToken as string}` };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.activityLog.deleteMany({ where: { targetLabel: { contains: `-${tag}@` } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    }
    await app?.close();
  });

  it('creates, lists, reads, updates and deletes a user', async () => {
    const server = app.getHttpServer();
    const email = `e2e-mg-member-${tag}@neoqlick.test`;
    const created = await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({ email, name: 'Leo', password: 'member-password-123', role: 'CLIENT', locale: 'es' })
      .expect(201);
    expect(created.body).toMatchObject({ email, role: 'CLIENT', locale: 'es', apps: [] });
    expect(created.body).not.toHaveProperty('passwordHash');
    const id = created.body.id as string;
    // The account's language is one of the six, kept as sent.
    const french = await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({
        email: `e2e-mg-fr-${tag}@neoqlick.test`,
        name: 'Léa',
        password: 'member-password-123',
        role: 'CLIENT',
        locale: 'fr',
      })
      .expect(201);
    expect(french.body).toMatchObject({ locale: 'fr' });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: french.body.id as string } })).locale,
    ).toBe('FR');
    await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({
        email: `e2e-mg-nl-${tag}@neoqlick.test`,
        name: 'X',
        password: 'member-password-123',
        role: 'CLIENT',
        locale: 'nl',
      })
      .expect(400);
    await request(server)
      .post('/v1/admin/users')
      .set(auth)
      .send({ email, name: 'Dup', password: 'member-password-123', role: 'CLIENT' })
      .expect(409);

    const found = await request(server)
      .get('/v1/admin/users')
      .query({ q: `member-${tag}`, role: 'CLIENT' })
      .set(auth)
      .expect(200);
    expect(found.body.items.map((item: { id: string }) => item.id)).toEqual([id]);
    await request(server).get(`/v1/admin/users/${id}`).set(auth).expect(200);

    // A session of the member ends when the admin deactivates the account.
    await prisma.session.create({
      data: {
        userId: id,
        tokenHash: randomUUID(),
        familyId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const updated = await request(server)
      .patch(`/v1/admin/users/${id}`)
      .set(auth)
      .send({ name: 'Leo Ruiz', isActive: false })
      .expect(200);
    expect(updated.body).toMatchObject({ name: 'Leo Ruiz', isActive: false });
    expect(await prisma.session.count({ where: { userId: id, revokedAt: null } })).toBe(0);

    await request(server).delete(`/v1/admin/users/${id}`).set(auth).expect(204);
    expect(await prisma.user.count({ where: { id } })).toBe(0);
    await request(server).get(`/v1/admin/users/${id}`).set(auth).expect(404);
  });

  it('keeps a French, German, Italian or Portuguese account language when the team edits it', async () => {
    const server = app.getHttpServer();
    const email = `e2e-mg-lang-${tag}@neoqlick.test`;
    const member = await prisma.user.create({
      data: { email, name: 'Léa', role: Role.CLIENT, locale: 'FR', passwordHash: 'x' },
    });
    const read = await request(server).get(`/v1/admin/users/${member.id}`).set(auth).expect(200);
    expect(read.body).toMatchObject({ locale: 'fr' });
    // The form sends the language it showed: renaming must not turn the account into English.
    await request(server)
      .patch(`/v1/admin/users/${member.id}`)
      .set(auth)
      .send({ name: 'Léa B', locale: 'fr' })
      .expect(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({
      name: 'Léa B',
      locale: 'FR',
    });
    for (const [value, stored] of [
      ['pt', 'PT'],
      ['de', 'DE'],
      ['it', 'IT'],
    ] as const) {
      const changed = await request(server)
        .patch(`/v1/admin/users/${member.id}`)
        .set(auth)
        .send({ locale: value })
        .expect(200);
      expect(changed.body).toMatchObject({ locale: value });
      expect((await prisma.user.findUniqueOrThrow({ where: { id: member.id } })).locale).toBe(
        stored,
      );
    }
    await request(server)
      .patch(`/v1/admin/users/${member.id}`)
      .set(auth)
      .send({ locale: 'nl' })
      .expect(400);
  });

  it('refuses an admin changing or removing their own account', async () => {
    const server = app.getHttpServer();
    const statuses = [
      (await request(server).delete(`/v1/admin/users/${adminId}`).set(auth)).status,
      (
        await request(server)
          .patch(`/v1/admin/users/${adminId}`)
          .set(auth)
          .send({ isActive: false })
      ).status,
      (await request(server).patch(`/v1/admin/users/${adminId}`).set(auth).send({ role: 'CLIENT' }))
        .status,
    ];
    expect(statuses).toEqual([400, 400, 400]);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: adminId } })).toMatchObject({
      role: 'ADMIN',
      isActive: true,
    });
  });

  it('keeps the user list for admins', async () => {
    const server = app.getHttpServer();
    const email = `e2e-mg-plain-${tag}@neoqlick.test`;
    await prisma.user.create({
      data: {
        email,
        name: 'Plain',
        role: Role.CLIENT,
        passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
      },
    });
    const login = await request(server)
      .post('/v1/auth/login')
      .set('X-Forwarded-For', '203.0.113.77')
      .send({ email, password })
      .expect(200);
    const asMember = await request(server)
      .get('/v1/admin/users')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`);
    expect(asMember.status).toBe(403);
    expect((await request(server).get('/v1/admin/users')).status).toBe(401);
  });
});
