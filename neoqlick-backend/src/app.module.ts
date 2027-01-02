import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ActivityModule } from './modules/activity/activity.module.js';
import { AdultModule } from './modules/adult/adult.module.js';
import { ErrorsModule } from './modules/errors/errors.module.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { MemberThrottlerGuard } from './common/guards/member-throttler.guard.js';
import { THROTTLERS } from './common/throttlers.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { AppConfigService } from './config/app-config.service.js';
import { AppConfigModule } from './config/config.module.js';
import { buildLoggerParams } from './config/logger.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CallsModule } from './modules/calls/calls.module.js';
import { IndexNowModule } from './modules/indexnow/indexnow.module.js';
import { InboxModule } from './modules/inbox/inbox.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VideochatModule } from './modules/videochat/videochat.module.js';
import { SwipeModule } from './modules/swipe/swipe.module.js';
import { CruisingModule } from './modules/cruising/cruising.module.js';
import { MediaModule } from './common/media/media.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => buildLoggerParams(config),
    }),
    ThrottlerModule.forRoot(THROTTLERS),
    PrismaModule,
    MediaModule,
    MailModule,
    ActivityModule,
    ErrorsModule,
    HealthModule,
    AuthModule,
    UsersModule,
    VideochatModule,
    SwipeModule,
    CruisingModule,
    IndexNowModule,
    AdultModule,
    InboxModule,
    CallsModule,
    NotificationsModule,
  ],
  providers: [
    // Order matters: rate limit first, then authentication, then authorization.
    { provide: APP_GUARD, useClass: MemberThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
