import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { NotificationDevicesRepository } from '../src/modules/notifications/notification-devices.repository.js';
import { NotificationPreferencesRepository } from '../src/modules/notifications/notification-preferences.repository.js';
import { NotificationsRepository } from '../src/modules/notifications/notifications.repository.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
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

  return {
    app,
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
