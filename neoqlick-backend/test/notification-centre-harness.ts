import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppConfigService } from '../src/config/app-config.service.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { NotificationDevicesRepository } from '../src/modules/notifications/notification-devices.repository.js';
import { NotificationPreferencesRepository } from '../src/modules/notifications/notification-preferences.repository.js';
import { NotificationsRepository } from '../src/modules/notifications/notifications.repository.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { SWIPE_TERMS_VERSION } from '../src/modules/swipe/swipe.schemas.js';
import { VIDEOCHAT_TERMS_VERSION } from '../src/modules/videochat/videochat.schemas.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const tag = randomUUID().slice(0, 6);
let made = 0;

/** The app of the notification centre specs and the people they make. */
export async function boot() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true });
  configureApp(app);
  await app.init();
  const prisma = app.get(PrismaService);

  /** A bare account: no app entered yet. */
  async function person(label: string, locale: 'EN' | 'ES' | 'FR' = 'EN'): Promise<string> {
    made += 1;
    const name = `${label}_${tag}_${made}`.toLowerCase();
    const user = await prisma.user.create({
      data: {
        email: `e2e-notif-${name}@neoqlick.test`,
        name: label,
        passwordHash: 'x',
        username: name,
        birthYear: 1990,
        adultConfirmedAt: new Date(),
        locale,
      },
    });
    return user.id;
  }

  /** A person who entered the three apps with their current rules, and a token to call as them. */
  async function member(label: string, locale: 'EN' | 'ES' | 'FR' = 'EN') {
    const id = await person(label, locale);
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    const now = new Date();
    const nickname = `n${id.slice(0, 8)}${id.slice(-6)}`;
    await prisma.cruisingProfile.create({
      data: {
        userId: id,
        birthYear: 1990,
        termsVersion: app.get(AppConfigService).cruisingTermsVersion,
        acceptedAt: now,
        nickname,
      },
    });
    await prisma.swipeProfile.create({
      data: {
        userId: id,
        adultConfirmedAt: now,
        termsVersion: SWIPE_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname,
      },
    });
    await prisma.videochatProfile.create({
      data: {
        userId: id,
        adultConfirmedAt: now,
        termsVersion: VIDEOCHAT_TERMS_VERSION,
        termsAcceptedAt: now,
        nickname,
      },
    });
    const token = await app
      .get(JwtService)
      .signAsync({ sub: id, email: user.email, name: label, role: 'CLIENT' });
    return { id, nickname, email: user.email, auth: { Authorization: `Bearer ${token}` } };
  }

  return {
    app,
    member,
    prisma,
    person,
    nick: (id: string) => `n${id.slice(0, 8)}${id.slice(-6)}`,
    service: app.get(NotificationsService),
    repository: app.get(NotificationsRepository),
    devices: app.get(NotificationDevicesRepository),
    preferences: app.get(NotificationPreferencesRepository),
    /** Removes the people of these specs (everything of theirs goes with them). */
    async forget() {
      await prisma.user.deleteMany({ where: { email: { startsWith: 'e2e-notif-' } } });
    },
    async close() {
      await this.forget();
      await app.close();
    },
  };
}

export type Harness = Awaited<ReturnType<typeof boot>>;
