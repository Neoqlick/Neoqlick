import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import { privateImage } from '../swipe/swipe.controller.js';
import { MAX_UPLOAD_BYTES } from '../swipe/swipe.schemas.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { VideochatGateway } from './videochat.gateway.js';
import { VideochatPushService } from './videochat-push.service.js';
import {
  appealSchema,
  onboardingSchema,
  peakAlertsSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  settingsPatchSchema,
  settingsSchema,
  type AppealInput,
  type OnboardingInput,
  type PeakAlertsInput,
  type PushSubscriptionInput,
  type PushUnsubscribeInput,
  type VideochatSettings,
  type VideochatSettingsPatch,
  type VideochatSettingsView,
} from './videochat.schemas.js';
import {
  VideochatService,
  type VideochatContact,
  type VideochatStats,
  type VideochatStatus,
  type VideochatTicket,
} from './videochat.service.js';

/** The video chat for its users: any signed-in account (verified by registration). */
@ApiTags('videochat')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('videochat')
export class VideochatController {
  constructor(
    private readonly videochat: VideochatService,
    private readonly push: VideochatPushService,
    private readonly gateway: VideochatGateway,
    private readonly verification: AdultVerificationService,
  ) {}

  /** My figures: calls, likes received and new contacts this week and the week before. */
  @Get('stats')
  stats(@CurrentUser() user: AuthUser): Promise<VideochatStats> {
    return this.videochat.stats(user.id);
  }

  /** The verification photo (holding a paper with the nickname and the date), for review. */
  @Post('verification')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
  })
  // No storage option: the file stays in memory until it has been checked and re-encoded.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  async uploadVerification(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ): Promise<VideochatStatus> {
    // The account's one verification (architecture 4.16): answers like `POST /adult/verification`.
    await this.verification.upload(user.id, 'VIDEOCHAT', file?.buffer);
    return this.videochat.status(user.id);
  }

  /** My photo while it waits for review. */
  @Get('verification/file')
  @Header('Cache-Control', 'private, no-store')
  async verificationFile(@CurrentUser() user: AuthUser): Promise<StreamableFile> {
    return privateImage(await this.verification.myFile(user.id));
  }

  /** Mutual contacts and whether each is in the video chat now. */
  @Get('contacts')
  contacts(@CurrentUser() user: AuthUser): Promise<{ items: VideochatContact[] }> {
    return this.videochat.contacts(user.id, (contactId) => this.gateway.presence(contactId));
  }

  @Delete('contacts/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeContact(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    await this.videochat.removeContact(user.id, params.id);
  }

  @Get('me')
  status(@CurrentUser() user: AuthUser): Promise<VideochatStatus> {
    return this.videochat.status(user.id);
  }

  /** Confirms 18+ (the date of birth is checked, not stored) and accepts the rules. */
  @Put('me')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  onboard(
    @CurrentUser() user: AuthUser,
    @Body({ schema: onboardingSchema }) body: OnboardingInput,
  ): Promise<VideochatStatus> {
    return this.videochat.onboard(user.id, body);
  }

  /** Public profile and matching filters (applied from the next connection). */
  @Put('profile')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  saveSettings(
    @CurrentUser() user: AuthUser,
    @Body({ schema: settingsSchema }) body: VideochatSettings,
  ): Promise<VideochatSettingsView> {
    return this.videochat.saveSettings(user.id, body);
  }

  /** One section of the settings, additive: absent is unchanged (6.1). */
  @Patch('profile')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  patchSettings(
    @CurrentUser() user: AuthUser,
    @Body({ schema: settingsPatchSchema }) body: VideochatSettingsPatch,
  ): Promise<VideochatSettingsView> {
    return this.videochat.patchSettings(user.id, body);
  }

  /** A suspended person asks the team to lift the suspension (once per suspension). */
  @Post('appeal')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  appeal(
    @CurrentUser() user: AuthUser,
    @Body({ schema: appealSchema }) body: AppealInput,
  ): Promise<void> {
    return this.videochat.appeal(user.id, body.message);
  }

  /** This browser wants "someone is waiting" notifications (Web Push). */
  @Put('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribePush(
    @CurrentUser() user: AuthUser,
    @Body({ schema: pushSubscriptionSchema }) body: PushSubscriptionInput,
  ): Promise<void> {
    return this.push.subscribe(user.id, body);
  }

  /** "Also tell me at peak time" for the account (on its subscribed browsers). */
  @Put('push/peak')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  peakAlerts(
    @CurrentUser() user: AuthUser,
    @Body({ schema: peakAlertsSchema }) body: PeakAlertsInput,
  ): Promise<{ on: boolean }> {
    return this.push.setPeakAlerts(user.id, body.on);
  }

  /** This browser no longer wants them. */
  @Delete('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribePush(
    @CurrentUser() user: AuthUser,
    @Body({ schema: pushUnsubscribeSchema }) body: PushUnsubscribeInput,
  ): Promise<void> {
    return this.push.unsubscribe(user.id, body.endpoint);
  }

  /** A single-use ticket (30 s) to open the WebSocket, and the ICE servers for the call. Also
   * limited per account (10 a minute) in the service. */
  @Post('ticket')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  ticket(@CurrentUser() user: AuthUser): Promise<VideochatTicket> {
    return this.videochat.issueTicket(user.id);
  }
}

/** What anyone may see: how many people are in the video chat now (shown on its landing). */
@ApiTags('videochat')
@Public()
@Controller('videochat')
export class VideochatPublicController {
  private cached = { online: 0, at: 0 };

  constructor(private readonly gateway: VideochatGateway) {}

  @Get('online')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  online(): { online: number } {
    const now = Date.now();
    if (now - this.cached.at >= 10_000)
      this.cached = { online: this.gateway.stats.online, at: now };
    return { online: this.cached.online };
  }
}
