import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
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
import { privateImage } from '../swipe/swipe.controller.js';
import { MAX_UPLOAD_BYTES } from '../swipe/swipe.schemas.js';
import { AdultAdminService } from './adult-admin.service.js';
import { AdultLinkService, type AdultLinksView } from './adult-link.service.js';
import { AdultSafetyService, type AdultBlockView } from './adult-safety.service.js';
import { AdultQuarantineService } from './adult-quarantine.service.js';
import {
  AdultVerificationService,
  type AdultVerificationView,
} from './adult-verification.service.js';
import {
  appQuerySchema,
  bannedEmailSchema,
  grantCopySchema,
  quarantineHoldSchema,
  quarantineParamSchema,
  quarantineReportSchema,
  verificationUploadFieldsSchema,
  linkAppParamSchema,
  linkSettingSchema,
  blockRefParamSchema,
  liftSuspensionSchema,
  reviewParamSchema,
  sharedSuspensionSchema,
  pairParamSchema,
  userIdParamSchema,
  verificationDecisionSchema,
  withdrawVerificationSchema,
  type AdultVerificationDecision,
  type AppQuery,
  type BannedEmailInput,
  type BlockRefParam,
  type GrantCopyInput,
  type QuarantineHoldInput,
  type QuarantineParam,
  type QuarantineReportInput,
  type VerificationUploadFields,
  type LinkAppParam,
  type LinkSettingInput,
  type LiftSuspensionInput,
  type ReviewParam,
  type SharedSuspensionInput,
  type PairParam,
  type UserIdParam,
  type WithdrawVerificationInput,
} from './adult.schemas.js';

/** What a member of the 18+ apps shares across them: the verification and the blocks. */
@ApiTags('adult')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('adult')
export class AdultController {
  constructor(
    private readonly safety: AdultSafetyService,
    private readonly verification: AdultVerificationService,
    private readonly links: AdultLinkService,
  ) {}

  /** The account's verification (the badge is the account's, in the three apps). */
  @Get('verification')
  @Header('Cache-Control', 'private, no-store')
  verificationStatus(@CurrentUser() user: AuthUser): Promise<AdultVerificationView> {
    return this.verification.view(user.id);
  }

  /**
   * The photo: one full-body photo of the person without clothes, sent from `app`, with the
   * explicit consent (`consent=true`).
   */
  @Post('verification')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' }, consent: { type: 'string' } },
    },
  })
  // No storage option: the file stays in memory until it has been checked and re-encoded.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(
    @CurrentUser() user: AuthUser,
    @Query({ schema: appQuerySchema }) query: AppQuery,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body({ schema: verificationUploadFieldsSchema }) fields: VerificationUploadFields,
  ): Promise<AdultVerificationView> {
    return this.verification.upload(user.id, query.app, file?.buffer, fields.consent);
  }

  /** The member withdraws their verification (no email): idempotent. */
  @Delete('verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  withdrawVerification(@CurrentUser() user: AuthUser): Promise<void> {
    return this.verification.withdrawBySelf(user);
  }

  /** My photo while it waits for review, or while the team's 7-day view is open. */
  @Get('verification/file')
  @Header('Cache-Control', 'private, no-store')
  async verificationFile(@CurrentUser() user: AuthUser): Promise<StreamableFile> {
    return privateImage(await this.verification.myFile(user.id));
  }

  /** My blocks in the three apps, each person named in the asking app. */
  @Get('blocks')
  @Header('Cache-Control', 'private, no-store')
  blocks(
    @CurrentUser() user: AuthUser,
    @Query({ schema: appQuerySchema }) query: AppQuery,
  ): Promise<{ items: AdultBlockView[] }> {
    return this.safety.blocks(user.id, query.app);
  }

  /** Lifts one of my blocks in the three apps. */
  @Delete('blocks/:ref')
  @HttpCode(HttpStatus.NO_CONTENT)
  unblock(
    @CurrentUser() user: AuthUser,
    @Param({ schema: blockRefParamSchema }) params: BlockRefParam,
  ): Promise<void> {
    return this.safety.unblockRef(user.id, params.ref);
  }

  /** My "Also on" switches and whether the link shows now: nothing about anybody else. */
  @Get('links')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Header('Cache-Control', 'no-store, private')
  linkSettings(@CurrentUser() user: AuthUser): Promise<AdultLinksView> {
    return this.links.view(user.id);
  }

  /** Turns one switch on (with the version of the text) or off; no entry gate, no event. */
  @Put('links/:app')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  setLink(
    @CurrentUser() user: AuthUser,
    @Param({ schema: linkAppParamSchema }) params: LinkAppParam,
    @Body({ schema: linkSettingSchema }) body: LinkSettingInput,
  ): Promise<void> {
    return body.enabled
      ? this.links.enable(user.id, params.app, body.textVersion)
      : this.links.disable(user.id, params.app);
  }
}

/** The team's shared moderation of the 18+ apps. */
@ApiTags('admin: adult')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/adult')
export class AdultAdminController {
  constructor(
    private readonly safety: AdultSafetyService,
    private readonly verification: AdultVerificationService,
    private readonly quarantine: AdultQuarantineService,
    private readonly admin: AdultAdminService,
  ) {}

  /** "Across the 18+ apps": the person's history in the three. */
  @Get('users/:userId')
  person(@CurrentUser() user: AuthUser, @Param({ schema: userIdParamSchema }) params: UserIdParam) {
    return this.admin.person(params.userId, user);
  }

  /** The video calls between two people in the last 30 days (a report's page; logged). */
  @Get('users/:userId/calls/:otherId')
  callsBetween(
    @CurrentUser() user: AuthUser,
    @Param({ schema: pairParamSchema }) params: PairParam,
  ) {
    return this.admin.callsBetween(user, params.userId, params.otherId);
  }

  /** The one verification queue of the three apps. */
  @Get('verifications')
  verifications() {
    return this.verification.pending();
  }

  @Get('verifications/:userId/file')
  @Header('Cache-Control', 'private, no-store')
  async verificationFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
  ): Promise<StreamableFile> {
    return privateImage(await this.verification.adminFile(user, params.userId));
  }

  /** Approve, reject (the photo is deleted) or "possible minor" (set apart, never deleted at once). */
  @Post('verifications/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  decide(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: verificationDecisionSchema }) body: AdultVerificationDecision,
  ): Promise<void> {
    if (body.outcome === 'MINOR') return this.quarantine.possibleMinor(user, params.userId);
    return this.verification.decide(user, params.userId, {
      outcome: body.outcome,
      note: body.note,
    });
  }

  /** The member wrote from their own email to see their photo again: a 7-day view, logged. */
  @Put('verifications/:userId/copy')
  @HttpCode(HttpStatus.NO_CONTENT)
  grantCopy(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: grantCopySchema }) _body: GrantCopyInput,
  ): Promise<void> {
    return this.verification.grantCopy(user, params.userId);
  }

  /** The held and quarantined files: metadata only. There is no route that serves them. */
  @Get('quarantine')
  @Header('Cache-Control', 'private, no-store')
  quarantineList() {
    return this.quarantine.list();
  }

  @Put('quarantine/:id/report')
  @HttpCode(HttpStatus.NO_CONTENT)
  quarantineReport(
    @CurrentUser() user: AuthUser,
    @Param({ schema: quarantineParamSchema }) params: QuarantineParam,
    @Body({ schema: quarantineReportSchema }) body: QuarantineReportInput,
  ): Promise<void> {
    return this.quarantine.report(user, params.id, body.authorityRef);
  }

  @Put('quarantine/:id/hold')
  @HttpCode(HttpStatus.NO_CONTENT)
  quarantineHold(
    @CurrentUser() user: AuthUser,
    @Param({ schema: quarantineParamSchema }) params: QuarantineParam,
    @Body({ schema: quarantineHoldSchema }) body: QuarantineHoldInput,
  ): Promise<void> {
    return this.quarantine.hold(user, params.id, body.holdUntil, body.note);
  }

  /** Withdraws the badge in the three apps (the person is emailed). */
  @Delete('users/:userId/verification')
  @HttpCode(HttpStatus.NO_CONTENT)
  withdraw(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: withdrawVerificationSchema }) body: WithdrawVerificationInput,
  ): Promise<void> {
    return this.verification.withdraw(user, params.userId, body.reason || null);
  }

  /** A MINOR, NON_CONSENSUAL or ILLEGAL suspension in the three apps. */
  @Post('users/:userId/suspension')
  @HttpCode(HttpStatus.NO_CONTENT)
  suspend(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: sharedSuspensionSchema }) body: SharedSuspensionInput,
  ): Promise<void> {
    return this.safety.suspend(user, params.userId, body);
  }

  /** Lifts the shared suspension in the three apps. */
  @Delete('users/:userId/suspension')
  @HttpCode(HttpStatus.NO_CONTENT)
  lift(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: liftSuspensionSchema }) body: LiftSuspensionInput,
  ): Promise<void> {
    return this.safety.lift(user, params.userId, body.reason, new Date(), {
      noAuthorityHold: body.noAuthorityHold,
    });
  }

  /** Per-app suspensions from serious reports made earlier, to share or leave once. */
  @Get('review-suspensions')
  reviews() {
    return this.safety.reviews();
  }

  @Post('review-suspensions/:app/:userId/share')
  @HttpCode(HttpStatus.NO_CONTENT)
  share(
    @CurrentUser() user: AuthUser,
    @Param({ schema: reviewParamSchema }) params: ReviewParam,
  ): Promise<void> {
    return this.safety.shareReviewed(user, params.app, params.userId);
  }

  @Post('review-suspensions/:app/:userId/keep')
  @HttpCode(HttpStatus.NO_CONTENT)
  keep(
    @CurrentUser() user: AuthUser,
    @Param({ schema: reviewParamSchema }) params: ReviewParam,
  ): Promise<void> {
    return this.safety.keepReviewed(user, params.app, params.userId);
  }

  /** Deletes a kept email hash on an accepted appeal. */
  @Delete('banned-emails')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteBannedEmail(
    @CurrentUser() user: AuthUser,
    @Body({ schema: bannedEmailSchema }) body: BannedEmailInput,
  ): Promise<void> {
    return this.safety.deleteBannedEmail(user, body.email);
  }
}
