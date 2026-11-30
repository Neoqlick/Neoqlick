import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { createHash, randomUUID } from 'node:crypto';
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
/** What every sign-up sends since decision 33: a username and a date of birth, no name. */
const identity = (username: string) => ({ username, birthDate: '1990-06-15' });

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
        ...identity(`bot_${tag}`),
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
      ...identity(`ada_${tag}`),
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
    // The name starts as the username (nobody gives a real name at sign-up).
    expect(signedIn.body.user).toMatchObject({
      email: fresh,
      name: `ada_${tag}`,
      username: `ada_${tag}`,
      role: 'CLIENT',
    });
    // Only the year is kept, with when the age was confirmed.
    const created = await prisma.user.findUniqueOrThrow({ where: { email: fresh } });
    expect(created).toMatchObject({ birthYear: 1990, username: `ada_${tag}` });
    expect(created.adultConfirmedAt).not.toBeNull();
    await request(server).post('/v1/auth/register/confirm').send({ token }).expect(400);
    await request(server).post('/v1/auth/login').send({ email: fresh, password }).expect(200);

    // Again with the same email: 202 as well, and the owner is told they have an account.
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.21')
      .send({ ...body, username: `ada2_${tag}`, password: 'someone-else-pass-1' })
      .expect(202);
    expect(to(fresh).at(-1)?.subject).toBe('Ya tienes una cuenta en Neoqlick');
    await request(server).post('/v1/auth/login').send({ email: fresh, password }).expect(200);

    // The honeypot sends nothing.
    const before = sent.length;
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.22')
      .send({
        ...body,
        username: `bot2_${tag}`,
        email: `e2e-su-bot-${tag}@neoqlick.test`,
        website: 'x',
      })
      .expect(202);
    expect(sent.length).toBe(before);
  });

  it('sends the confirmation link back to the app the person signed up from', async () => {
    const email = `e2e-su-app-${tag}@neoqlick.test`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.23')
      .send({
        ...identity(`eva_${tag}`),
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
        ...identity(`eva_${tag}`),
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

  it('refuses under 18 with 403 and keeps nothing, and refuses an impossible age', async () => {
    const server = app.getHttpServer();
    const email = `e2e-su-minor-${tag}@neoqlick.test`;
    const year = new Date().getUTCFullYear();
    const before = sent.length;
    const base = { ...identity(`minor_${tag}`), email, password, locale: 'en', acceptTerms: true };
    const minor = await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.30')
      .send({ ...base, birthDate: `${year - 17}-01-01` })
      .expect(403);
    expect(minor.body.status).toBe(403);
    expect(await prisma.signupToken.count({ where: { email } })).toBe(0);
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    expect(sent.length).toBe(before);
    const old = await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.30')
      .send({ ...base, birthDate: '1800-01-01' })
      .expect(400);
    expect(old.body.errors).toEqual([{ path: 'birthDate', message: 'Check the date of birth' }]);
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.30')
      .send({ ...base, birthDate: '15/06/1990' })
      .expect(400);
    // The real name isn't asked any more.
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.31')
      .send({ ...base, name: 'Ada' })
      .expect(400);
  });

  it('keeps only the year in the pending sign-up, never the date', async () => {
    const email = `e2e-su-year-${tag}@neoqlick.test`;
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.32')
      .send({ ...identity(`year_${tag}`), email, password, locale: 'en', acceptTerms: true })
      .expect(202);
    const pending = await prisma.signupToken.findFirstOrThrow({ where: { email } });
    expect(pending).toMatchObject({
      username: `year_${tag}`,
      birthYear: 1990,
      name: `year_${tag}`,
    });
    expect(JSON.stringify(pending)).not.toContain('06-15');
    expect(JSON.stringify(to(email))).not.toContain('06-15');
  });

  it('answers a taken or reserved username the same whoever owns the email', async () => {
    const server = app.getHttpServer();
    const owner = await prisma.user.create({
      data: {
        email: `e2e-su-owner-${tag}@neoqlick.test`,
        name: 'Owner',
        passwordHash: 'x',
        username: `owner_${tag}`,
      },
    });
    const nobody = `e2e-su-nobody-${tag}@neoqlick.test`;
    const attempt = (username: string, email: string, ip: string) =>
      request(server)
        .post('/v1/auth/register')
        .set('X-Forwarded-For', ip)
        .send({ ...identity(username), email, password, locale: 'en', acceptTerms: true });
    // With an email that has an account, and with one that has none: the same 409.
    const known = await attempt(`owner_${tag}`, owner.email, '203.0.113.33').expect(409);
    const unknown = await attempt(`owner_${tag}`, nobody, '203.0.113.33').expect(409);
    expect(known.body).toMatchObject({ errors: [{ path: 'username' }] });
    expect({ ...unknown.body, requestId: '' }).toEqual({ ...known.body, requestId: '' });
    const reserved = await attempt('admin', owner.email, '203.0.113.34').expect(400);
    expect(reserved.body).toMatchObject({ errors: [{ path: 'username' }] });
    await attempt('no.dots', owner.email, '203.0.113.34').expect(400);
    // A Cruising nickname counts too, and so does one left less than 14 days ago.
    await prisma.cruisingProfile.create({
      data: {
        userId: owner.id,
        birthYear: 1990,
        termsVersion: 'v',
        acceptedAt: new Date(),
        nickname: `nick_${tag}`,
      },
    });
    await attempt(`nick_${tag}`, nobody, '203.0.113.35').expect(409);
    await prisma.cruisingNicknameChange.create({
      data: { userId: owner.id, oldNickname: `left_${tag}`, changedAt: new Date() },
    });
    await attempt(`left_${tag}`, nobody, '203.0.113.35').expect(409);
  });

  it('creates the account without the username when someone took it before the link was used', async () => {
    const server = app.getHttpServer();
    const email = `e2e-su-race-${tag}@neoqlick.test`;
    await request(server)
      .post('/v1/auth/register')
      .set('X-Forwarded-For', '203.0.113.36')
      .send({ ...identity(`race_${tag}`), email, password, locale: 'en', acceptTerms: true })
      .expect(202);
    const token = tokenIn(to(email).at(-1), '/en/register/confirm');
    await prisma.user.create({
      data: {
        email: `e2e-su-taker-${tag}@neoqlick.test`,
        name: 'Taker',
        passwordHash: 'x',
        username: `race_${tag}`,
      },
    });
    const signedIn = await request(server)
      .post('/v1/auth/register/confirm')
      .send({ token })
      .expect(200);
    const mine = { Authorization: `Bearer ${signedIn.body.accessToken as string}` };
    const profile = await request(server).get('/v1/auth/me/profile').set(mine).expect(200);
    expect(profile.body).toMatchObject({
      username: null,
      birthYear: 1990,
      gender: null,
      country: null,
      missing: ['username'],
    });
    // The username is the one thing missing: a taken one is refused, a free one set, once.
    await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ username: `race_${tag}` })
      .expect(409);
    await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ birthDate: '1990-06-15' })
      .expect(409);
    const done = await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ username: `race2_${tag}` })
      .expect(200);
    expect(done.body).toMatchObject({ username: `race2_${tag}`, missing: [] });
    await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ username: `race3_${tag}` })
      .expect(409);
  });

  it('confirms a sign-up made before the username and the year were asked, and completes the account', async () => {
    const server = app.getHttpServer();
    const email = `e2e-su-legacy-${tag}@neoqlick.test`;
    const token = `legacy-token-${tag}`;
    await prisma.signupToken.create({
      data: {
        email,
        name: 'Legacy Person',
        passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
        locale: 'EN',
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const signedIn = await request(server)
      .post('/v1/auth/register/confirm')
      .send({ token })
      .expect(200);
    const mine = { Authorization: `Bearer ${signedIn.body.accessToken as string}` };
    const profile = await request(server).get('/v1/auth/me/profile').set(mine).expect(200);
    expect(profile.body).toMatchObject({
      username: null,
      birthYear: null,
      adultConfirmedAt: null,
      missing: ['birthDate', 'username'],
    });
    // Under 18: 403 and nothing is stored, the username included.
    const year = new Date().getUTCFullYear();
    await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ birthDate: `${year - 17}-01-01`, username: `legacy_${tag}` })
      .expect(403);
    const untouched = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(untouched).toMatchObject({ birthYear: null, username: null });
    const done = await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ birthDate: '1990-06-15', username: `legacy_${tag}` })
      .expect(200);
    expect(done.body).toMatchObject({ username: `legacy_${tag}`, birthYear: 1990, missing: [] });
    expect(JSON.stringify(done.body)).not.toContain('06-15');
    await request(server)
      .put('/v1/auth/me/completion')
      .set(mine)
      .send({ birthDate: '1985-01-01' })
      .expect(409);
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
