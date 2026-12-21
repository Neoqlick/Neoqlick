import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as argon2 from 'argon2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { Role } from '../src/generated/prisma/client.js';
import { hashRefreshToken } from '../src/modules/auth/auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Own file so it gets its own app instance and login throttle window (5/min per IP).
const tag = randomUUID().slice(0, 8);
const email = `e2e-sso-logout-${tag}@neoqlick.test`;
const password = 'sso-logout-password-123';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

const bearer = (tokens: { accessToken: string }) => ({
  Authorization: `Bearer ${tokens.accessToken}`,
});

describe('SSO sign-out across browser hosts (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const server = () => app.getHttpServer();
  const signedOut = async (tokens: Tokens) =>
    (
      await prisma.session.findUniqueOrThrow({
        where: { tokenHash: hashRefreshToken(tokens.refreshToken) },
      })
    ).revokedAt !== null;

  const ssoSession = async (account: Tokens, client: string): Promise<Tokens> => {
    const { verifier, challenge } = pkce();
    const { code } = (
      await request(server())
        .post('/v1/auth/sso/codes')
        .set(bearer(account))
        .send({ client, codeChallenge: challenge })
        .expect(201)
    ).body as { code: string };
    return (
      await request(server())
        .post('/v1/auth/sso/exchange')
        .send({ client, code, codeVerifier: verifier })
        .expect(200)
    ).body as Tokens;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await prisma.user.create({
      data: { email, name: 'E2E SSO Logout', role: Role.CLIENT, passwordHash },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany({ where: { email } });
    await app?.close();
  });

  it('signing out on an app ends this browser’s account and app sessions at once, even without a bearer token, while keeping other devices signed in', async () => {
    const browserAccount = (
      await request(server()).post('/v1/auth/login').send({ email, password }).expect(200)
    ).body as Tokens;
    const swipe = await ssoSession(browserAccount, 'swipe');
    const cruising = await ssoSession(browserAccount, 'cruising');
    const appHost = await ssoSession(browserAccount, 'app');
    const otherDevice = (
      await request(server()).post('/v1/auth/login').send({ email, password }).expect(200)
    ).body as Tokens;

    // Logout works with the refresh token alone (no Authorization header, as when cq_at expired).
    await request(server())
      .post('/v1/auth/logout')
      .send({ refreshToken: swipe.refreshToken })
      .expect(204);

    for (const tokens of [browserAccount, swipe, cruising, appHost]) {
      expect(await signedOut(tokens)).toBe(true);
      // GET /auth/me immediately rejects the revoked session's still-unexpired access token, so
      // neither /authorize nor /login treats the browser as still signed in.
      await request(server()).get('/v1/auth/me').set(bearer(tokens)).expect(401);
    }

    // Re-entering SSO on the account host cannot silently issue a code for the ended session.
    const { challenge } = pkce();
    await request(server())
      .post('/v1/auth/sso/codes')
      .set(bearer(browserAccount))
      .send({ client: 'swipe', codeChallenge: challenge })
      .expect(401);

    // Another device of the same account stays signed in.
    expect(await signedOut(otherDevice)).toBe(false);
    await request(server()).get('/v1/auth/me').set(bearer(otherDevice)).expect(200);
  });

  it('signing out on the app host ends the sessions of the apps’ hosts and the account too', async () => {
    const browserAccount = (
      await request(server()).post('/v1/auth/login').send({ email, password }).expect(200)
    ).body as Tokens;
    const swipe = await ssoSession(browserAccount, 'swipe');
    const appHost = await ssoSession(browserAccount, 'app');
    await request(server())
      .post('/v1/auth/logout')
      .send({ refreshToken: appHost.refreshToken })
      .expect(204);
    for (const tokens of [browserAccount, swipe, appHost]) {
      expect(await signedOut(tokens)).toBe(true);
    }
  });

  it('signing out on the account host also ends all SSO app sessions of this browser', async () => {
    const browserAccount = (
      await request(server()).post('/v1/auth/login').send({ email, password }).expect(200)
    ).body as Tokens;
    const videochat = await ssoSession(browserAccount, 'videochat');

    await request(server())
      .post('/v1/auth/logout')
      .set(bearer(browserAccount))
      .send({ refreshToken: browserAccount.refreshToken })
      .expect(204);

    for (const tokens of [browserAccount, videochat]) {
      expect(await signedOut(tokens)).toBe(true);
      await request(server()).get('/v1/auth/me').set(bearer(tokens)).expect(401);
    }
  });
});
