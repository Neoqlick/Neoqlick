import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AccountProfileService, type SharedProfile } from './account-profile.service.js';
import { AccountService, type AccountActivity, type AccountApp } from './account.service.js';
import {
  changeEmailSchema,
  completionSchema,
  confirmEmailChangeSchema,
  deleteAccountSchema,
  setUsernameSchema,
  updateProfileSchema,
  usernameQuerySchema,
  updateMeSchema,
  type ChangeEmailInput,
  type CompletionInput,
  type ConfirmEmailChangeInput,
  type DeleteAccountInput,
  type SetUsernameInput,
  type UsernameQuery,
  type UpdateMeInput,
  type UpdateProfileInput,
} from './auth.schemas.js';

const STRICT_LIMIT = { default: { limit: 5, ttl: 60_000 } };
const EXPORT_LIMIT = { default: { limit: 3, ttl: 3_600_000 } };

/** The caller's own account: name, email, a copy of their data, deleting it (architecture 5). */
@ApiTags('auth')
@Controller('auth')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly profile: AccountProfileService,
  ) {}

  /** The caller's recent account activity (the account site's security page, decision 108). */
  @ApiBearerAuth()
  @Get('activity')
  activity(@CurrentUser() user: AuthUser): Promise<{ items: AccountActivity[] }> {
    return this.account.ownActivity(user.id);
  }

  /** The parts of the platform the caller uses (the account site's "Your apps"). */
  @ApiBearerAuth()
  @Get('apps')
  apps(@CurrentUser() user: AuthUser): Promise<{ items: AccountApp[] }> {
    return this.account.apps(user);
  }

  @ApiBearerAuth()
  @Patch('me')
  updateMe(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateMeSchema }) body: UpdateMeInput,
  ): Promise<AuthUser> {
    return this.account.updateMe(user.id, body);
  }

  /** The shared profile: username, age (the year), gender, country and what is missing (5.5). */
  @ApiBearerAuth()
  @Get('me/profile')
  getProfile(@CurrentUser() user: AuthUser): Promise<SharedProfile> {
    return this.profile.profile(user.id);
  }

  /** Gender and country (null clears, omitted keeps) and a corrected date of birth. */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Patch('me/profile')
  updateProfile(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateProfileSchema }) body: UpdateProfileInput,
  ): Promise<SharedProfile> {
    return this.profile.update(user, body);
  }

  /** The completion page: only what the account is missing (409 on a value already set). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Put('me/completion')
  complete(
    @CurrentUser() user: AuthUser,
    @Body({ schema: completionSchema }) body: CompletionInput,
  ): Promise<SharedProfile> {
    return this.profile.complete(user, body);
  }

  /** Whether the caller could take a username (their own counts as available). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('username/available')
  usernameAvailable(
    @CurrentUser() user: AuthUser,
    @Query({ schema: usernameQuerySchema }) query: UsernameQuery,
  ) {
    return this.account.usernameAvailable(user.id, query.username);
  }

  /** The profile photo: PNG, JPEG or WebP, re-encoded to a 256×256 WebP square. */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/avatar')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
      required: ['file'],
    },
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  setAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ): Promise<AuthUser> {
    return this.account.setAvatar(user.id, file?.buffer);
  }

  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Delete('me/avatar')
  removeAvatar(@CurrentUser() user: AuthUser): Promise<AuthUser> {
    return this.account.removeAvatar(user.id);
  }

  /** Chooses or changes the caller's username (it can't be removed once set). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Put('me/username')
  setUsername(
    @CurrentUser() user: AuthUser,
    @Body({ schema: setUsernameSchema }) body: SetUsernameInput,
  ): Promise<AuthUser> {
    return this.account.setUsername(user.id, body.username);
  }

  @ApiBearerAuth()
  @Throttle(STRICT_LIMIT)
  @Post('email')
  @HttpCode(HttpStatus.ACCEPTED)
  async changeEmail(
    @CurrentUser() user: AuthUser,
    @Body({ schema: changeEmailSchema }) body: ChangeEmailInput,
  ): Promise<void> {
    await this.account.requestEmailChange(user.id, body);
  }

  /** Public: the emailed link may be opened on a device where nobody is signed in. */
  @Public()
  @Throttle(STRICT_LIMIT)
  @Post('email/confirm')
  @HttpCode(HttpStatus.OK)
  confirmEmail(
    @Body({ schema: confirmEmailChangeSchema }) body: ConfirmEmailChangeInput,
  ): Promise<{ email: string }> {
    return this.account.confirmEmailChange(body.token);
  }

  @ApiBearerAuth()
  @Throttle(EXPORT_LIMIT)
  @Get('me/export')
  async export(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) reply: Response,
  ): Promise<unknown> {
    const day = new Date().toISOString().slice(0, 10);
    reply.setHeader('Content-Disposition', `attachment; filename="neoqlick-${day}.json"`);
    reply.setHeader('Cache-Control', 'no-store');
    return this.account.export(user);
  }

  @ApiBearerAuth()
  @Throttle(STRICT_LIMIT)
  @Delete('me')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteMe(
    @CurrentUser() user: AuthUser,
    @Body({ schema: deleteAccountSchema }) body: DeleteAccountInput,
  ): Promise<void> {
    await this.account.deleteMe(user.id, body.password);
  }
}
