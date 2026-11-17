import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Its own file, so its own app: sign-ups are limited to 3 per minute and per IP.
const tag = randomUUID().slice(0, 8);
const password = 'signup-password-1';
const admin = { email: `e2e-su-admin-${tag}@neoqlick.test`, password };
const fresh = `e2e-su-new-${tag}@neoqlick.test`;

const tokenIn = (message: MailMessage | undefined, path: string) =>
  new RegExp(`${path}\\?(?:token|invitation)=([\\w-]+)`).exec(message?.text ?? '')?.[1];

describe('People create their own account (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let auth: { Authorization: string };
  const sent: MailMessage[] = [];
  const to = (email: string) => sent.filter((message) => message.to === email);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    vi.spyOn(app.get(MailService), 'send').mockImplementation((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await prisma.user.create({
      data: { email: admin.email, name: 'Luis', role: Role.ADMIN, passwordHash },
    });
    const login = await request(app.getHttpServer()).post('/v1/auth/login').send(admin).expect(200);
    auth = { Authorization: `Bearer ${login.body.accessToken as string}` };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.signupToken.deleteMany({ where: { email: { contains: `-${tag}@` } } });
      await prisma.user.deleteMany({ where: { email: { contains: `-${tag}@` } } });
    }
    await app?.close();
  });

  it('refuses disposable email addresses', async () => {
    const response = await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.29')
      .send({
        name: 'Bot',
        email: `bot-${tag}@mailinator.com`,
        password,
        locale: 'es',
        acceptPrivacy: true,
        acceptTerms: true,
      })
      .expect(400);
    expect(response.body.errors).toEqual([{ path: 'email', message: 'disposable' }]);
    expect(sent.some((message) => message.to.endsWith('@mailinator.com'))).toBe(false);
  });

  it('signs up with a confirmed email, and never says whether an email has an account', async () => {
    const server = app.getHttpServer();
    const body = {
      name: 'Ada',
      email: fresh,
      password,
      locale: 'es',
      acceptPrivacy: true,
      acceptTerms: true,
    };
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.20')
      .send({ ...body, acceptTerms: false })
      .expect(400);
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.20')
      .send(body)
      .expect(202);
    // No account until the email is confirmed.
    expect(await prisma.user.count({ where: { email: fresh } })).toBe(0);
    const token = tokenIn(to(fresh).at(-1), '/es/register/confirm');
    expect(to(fresh).at(-1)?.subject).toBe('Confirma tu email — Neoqlick');

    const signedIn = await request(server)
      .post('/v1/auth/register/confirm')
      .send({ token })
      .expect(200);
    expect(signedIn.body.user).toMatchObject({ email: fresh, name: 'Ada', role: 'CLIENT' });
    await request(server).post('/v1/auth/register/confirm').send({ token }).expect(400);
    await request(server).post('/v1/auth/login').send({ email: fresh, password }).expect(200);

    // Again with the same email: 202 as well, and the owner is told they have an account.
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.21')
      .send({ ...body, password: 'someone-else-pass-1' })
      .expect(202);
    expect(to(fresh).at(-1)?.subject).toBe('Ya tienes una cuenta en Neoqlick');
    await request(server).post('/v1/auth/login').send({ email: fresh, password }).expect(200);

    // The honeypot sends nothing.
    const before = sent.length;
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.22')
      .send({ ...body, email: `e2e-su-bot-${tag}@neoqlick.test`, website: 'x' })
      .expect(202);
    expect(sent.length).toBe(before);
  });

  it('sends the confirmation link back to the app the person signed up from', async () => {
    const email = `e2e-su-app-${tag}@neoqlick.test`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.23')
      .send({
        name: 'Eva',
        email,
        password,
        locale: 'en',
        acceptPrivacy: true,
        acceptTerms: true,
        app: 'cruising',
      })
      .expect(202);
    const text = to(email).at(-1)?.text ?? '';
    expect(text).toMatch(
      /http:\/\/account\.localhost:3000\/en\/register\/confirm\?token=[\w-]+&app=cruising/,
    );
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.23')
      .send({
        name: 'Eva',
        email,
        password,
        locale: 'en',
        acceptPrivacy: true,
        acceptTerms: true,
        app: 'other',
      })
      .expect(400);

    // Confirmed, the account remembers the app and the terms version it accepted.
    const token = tokenIn(to(email).at(-1), '/en/register/confirm');
    await request(app.getHttpServer())
      .post('/v1/auth/register/confirm')
      .send({ token })
      .expect(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
    });
    expect(user.signupApp).toBe('cruising');
    expect(user.termsVersion).toBeTruthy();
    expect(user.termsAcceptedAt).not.toBeNull();
    const shown = await request(app.getHttpServer())
      .get(`/v1/admin/users/${user.id}`)
      .set(auth)
      .expect(200);
    expect(shown.body).toMatchObject({ apps: ['cruising'], signupApp: 'cruising' });
  });

  it('lists the people by the app they use or signed up from', async () => {
    const server = app.getHttpServer();
    const make = (key: string, data: { signupApp?: string } = {}) =>
      prisma.user.create({
        data: {
          email: `e2e-su-kind-${key}-${tag}@neoqlick.test`,
          name: `Kind ${key} ${tag}`,
          role: Role.CLIENT,
          passwordHash: 'x',
          ...data,
        },
      });
    const swiper = await make('swiper', { signupApp: 'swipe' });
    const plain = await make('plain');
    const chatter = await make('chatter', { signupApp: 'videochat' });
    await prisma.swipeProfile.create({
      data: {
        userId: chatter.id,
        nickname: `kind${tag}`,
        adultConfirmedAt: new Date(),
        termsVersion: 'test',
        termsAcceptedAt: new Date(),
      },
    });

    const list = async (query: Record<string, string>) => {
      const response = await request(server)
        .get('/v1/admin/users')
        .query({ q: `Kind`, pageSize: '50', ...query })
        .set(auth)
        .expect(200);
      const mine = (response.body.items as { id: string; apps: string[] }[]).filter((item) =>
        [swiper, plain, chatter].some((user) => user.id === item.id),
      );
      return Object.fromEntries(mine.map((item) => [item.id, item]));
    };
    const all = await list({});
    expect(all[swiper.id]).toMatchObject({ apps: ['swipe'], signupApp: 'swipe' });
    expect(all[plain.id]).toMatchObject({ apps: [] });
    expect(all[chatter.id]).toMatchObject({ apps: ['videochat', 'swipe'] });

    expect(Object.keys(await list({ app: 'swipe' })).toSorted()).toEqual(
      [swiper.id, chatter.id].toSorted(),
    );
    expect(Object.keys(await list({ app: 'videochat' }))).toEqual([chatter.id]);
    await request(server).get('/v1/admin/users').query({ app: 'other' }).set(auth).expect(400);
  });
});
