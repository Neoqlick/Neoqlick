import { AdultModule } from '../adult/adult.module.js';
import { Module } from '@nestjs/common';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import { AppConfigService } from '../../config/app-config.service.js';
import { AccountController } from './account.controller.js';
import { AccountProfileRepository } from './account-profile.repository.js';
import { AccountProfileService } from './account-profile.service.js';
import { CallsDataModule } from '../calls/calls-data.module.js';
import { AccountRepository } from './account.repository.js';
import { AccountService } from './account.service.js';
import { AuthController } from './auth.controller.js';
import { AvatarCleanupService } from './avatar-cleanup.service.js';
import { AvatarStorage } from './avatar.storage.js';
import { AvatarsController } from './avatars.controller.js';
import { AuthRepository } from './auth.repository.js';
import { AuthService } from './auth.service.js';
import { CaptchaService } from './captcha.service.js';
import { PasswordBreachService } from './password-breach.service.js';
import { PasskeysController } from './passkeys.controller.js';
import { PasskeyRepository } from './passkeys.repository.js';
import { PasskeyService } from './passkeys.service.js';
import { PasswordService } from './password.service.js';
import { ProfileLocks } from './profile-lock.js';
import { TokenCleanupService } from './token-cleanup.service.js';
import { SsoController } from './sso.controller.js';
import { SsoRepository } from './sso.repository.js';
import { SsoService } from './sso.service.js';
import { UsernameService } from './username.service.js';

@Module({
  imports: [
    AdultModule,
    CallsDataModule,
    JwtModule.registerAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService): JwtModuleOptions => ({
        secret: config.jwtAccessSecret,
        signOptions: { algorithm: 'HS256', expiresIn: config.jwtAccessTtl },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [
    AuthController,
    PasskeysController,
    SsoController,
    AccountController,
    AvatarsController,
  ],
  providers: [
    AuthService,
    AuthRepository,
    PasskeyService,
    PasskeyRepository,
    SsoService,
    SsoRepository,
    CaptchaService,
    AccountService,
    AccountRepository,
    PasswordService,
    PasswordBreachService,
    TokenCleanupService,
    AvatarStorage,
    AvatarCleanupService,
    UsernameService,
    AccountProfileRepository,
    AccountProfileService,
    ProfileLocks,
  ],
  // JwtModule is re-exported for the global JwtAuthGuard registered in AppModule; AuthService
  // for the welcome emails sent from the users module.
  exports: [
    JwtModule,
    PasswordService,
    PasswordBreachService,
    AuthService,
    AvatarStorage,
    UsernameService,
    AccountProfileService,
    ProfileLocks,
  ],
})
export class AuthModule {}
