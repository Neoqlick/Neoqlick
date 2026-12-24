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
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { idParamSchema, type IdParam } from '../../common/schemas/common.schemas.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { privateImage } from './swipe.controller.js';
import {
  adminFlashesQuerySchema,
  hashParamSchema,
  preserveFlashSchema,
  removeFlashSchema,
  type AdminFlashesQuery,
  type HashParam,
  type PreserveFlashInput,
  type RemoveFlashInput,
} from './swipe-flash-mod.schemas.js';
import { SwipeFlashModService } from './swipe-flash-mod.service.js';
import { SwipeHeldCasesService } from './swipe-held-cases.service.js';
import { endLiveAdminSchema, type EndLiveAdminInput } from './swipe-live.schemas.js';
import { SwipeLiveService } from './swipe-live.service.js';
import { SwipeLiveScheduleService } from './swipe-live-schedule.service.js';
import { scheduleQuerySchema, type ScheduleQuery } from './swipe-live-schedule.schemas.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { endNowAdminSchema, type EndNowAdminInput } from './swipe-now.schemas.js';
import { SwipeNowService } from './swipe-now.service.js';
import {
  acceptAppealSchema,
  appealsQuerySchema,
  decideHeldCaseSchema,
  preserveHeldCaseSchema,
  rejectAppealSchema,
  type AcceptAppealInput,
  type AppealsQuery,
  type DecideHeldCaseInput,
  type PreserveHeldCaseInput,
  type RejectAppealInput,
} from './swipe-social-ops.schemas.js';
import {
  photosQuerySchema,
  rejectPhotoSchema,
  reportActionSchema,
  reportsQuerySchema,
  suspendUserSchema,
  takedownDecisionSchema,
  takedownsQuerySchema,
  userIdParamSchema,
  verificationDecisionSchema,
  type PhotosQuery,
  type RejectPhotoInput,
  type ReportActionInput,
  type ReportsQuery,
  type SuspendUserInput,
  type TakedownDecision,
  type TakedownsQuery,
  type UserIdParam,
  type VerificationDecision,
} from './swipe.schemas.js';
import { SwipeHighlightService } from './swipe-highlight.service.js';
import { SwipeService } from './swipe.service.js';

/** Swipe's moderation: verification photos, the photos (live, hidden, rejected), reports and removal requests. */
@ApiTags('admin: swipe')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller('admin/swipe')
export class SwipeAdminController {
  constructor(
    private readonly swipe: SwipeService,
    private readonly verification: AdultVerificationService,
    private readonly flashMod: SwipeFlashModService,
    private readonly notices: SwipeNoticesService,
    private readonly heldCases: SwipeHeldCasesService,
    private readonly now: SwipeNowService,
    private readonly live: SwipeLiveService,
    private readonly schedules: SwipeLiveScheduleService,
    private readonly highlights: SwipeHighlightService,
  ) {}

  @Get('overview')
  overview() {
    return this.swipe.overview();
  }

  /** The one queue of the 18+ apps: `/admin/adult/verifications`. */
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

  @Post('verifications/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  decideVerification(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: verificationDecisionSchema }) body: VerificationDecision,
  ): Promise<void> {
    return this.verification.decide(user, params.userId, body);
  }

  @Get('photos')
  async photos(@Query({ schema: photosQuerySchema }) query: PhotosQuery) {
    return { items: await this.swipe.photos(query.status) };
  }

  @Post('photos/:id/approve')
  @HttpCode(HttpStatus.NO_CONTENT)
  approve(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.approvePhoto(user, params.id);
  }

  @Post('photos/:id/reject')
  @HttpCode(HttpStatus.NO_CONTENT)
  reject(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: rejectPhotoSchema }) body: RejectPhotoInput,
  ): Promise<void> {
    return this.swipe.rejectPhoto(user, params.id, body.reason, body.block);
  }

  @Post('photos/:id/hide')
  @HttpCode(HttpStatus.NO_CONTENT)
  hide(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.hidePhoto(user, params.id);
  }

  @Get('reports')
  async reports(@Query({ schema: reportsQuerySchema }) query: ReportsQuery) {
    return { items: await this.swipe.reports(query.status) };
  }

  @Post('reports/:id/dismiss')
  @HttpCode(HttpStatus.NO_CONTENT)
  dismiss(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.dismissReport(user, params.id);
  }

  @Post('reports/:id/action')
  @HttpCode(HttpStatus.NO_CONTENT)
  act(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: reportActionSchema }) body: ReportActionInput,
  ): Promise<void> {
    return this.swipe.actOnReport(user, params.id, body);
  }

  @Get('takedowns')
  async takedowns(@Query({ schema: takedownsQuerySchema }) query: TakedownsQuery) {
    return { items: await this.swipe.takedowns(query.status) };
  }

  @Post('takedowns/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  decideTakedown(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: takedownDecisionSchema }) body: TakedownDecision,
  ): Promise<void> {
    return this.swipe.decideTakedown(user, params.id, body);
  }

  @Get('suspensions')
  async suspensions() {
    return { items: await this.swipe.suspensions() };
  }

  @Post('users/:userId/suspend')
  @HttpCode(HttpStatus.NO_CONTENT)
  suspend(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
    @Body({ schema: suspendUserSchema }) body: SuspendUserInput,
  ): Promise<void> {
    return this.swipe.suspend(user, params.userId, body);
  }

  @Delete('users/:userId/suspension')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsuspend(
    @CurrentUser() user: AuthUser,
    @Param({ schema: userIdParamSchema }) params: UserIdParam,
  ): Promise<void> {
    return this.swipe.unsuspend(user, params.userId);
  }

  // ---- Flash moderation ----------------------------------------

  @Get('flashes')
  async flashes(@Query({ schema: adminFlashesQuerySchema }) query: AdminFlashesQuery) {
    return { items: await this.flashMod.list(query.status) };
  }

  @Get('flashes/:id/file')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Robots-Tag', 'noindex')
  async flashFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<StreamableFile> {
    const bytes = await this.flashMod.openAdminFile(user, params.id);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }

  @Post('flashes/:id/reviewed')
  @HttpCode(HttpStatus.NO_CONTENT)
  reviewFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.markReviewed(user, params.id);
  }

  @Post('flashes/:id/hide')
  @HttpCode(HttpStatus.NO_CONTENT)
  hideFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.hide(user, params.id);
  }

  /** Hides a Destacado for a problem with its name or cover; its author is told. */
  @Post('highlights/:id/hide')
  @HttpCode(HttpStatus.NO_CONTENT)
  hideHighlight(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.highlights.hide(user, params.id);
  }

  /** Shows a hidden Destacado again; its author is told. */
  @Post('highlights/:id/unhide')
  @HttpCode(HttpStatus.NO_CONTENT)
  unhideHighlight(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.highlights.unhide(user, params.id);
  }

  @Post('flashes/:id/restore')
  @HttpCode(HttpStatus.NO_CONTENT)
  restoreFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.restore(user, params.id);
  }

  @Post('flashes/:id/remove')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: removeFlashSchema }) body: RemoveFlashInput,
  ): Promise<void> {
    return this.flashMod.remove(user, params.id, body);
  }

  @Post('flashes/:id/release')
  @HttpCode(HttpStatus.NO_CONTENT)
  releaseFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.release(user, params.id);
  }

  @Post('flashes/:id/preserve')
  @HttpCode(HttpStatus.NO_CONTENT)
  preserveFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: preserveFlashSchema }) body: PreserveFlashInput,
  ): Promise<void> {
    return this.flashMod.preserve(user, params.id, body);
  }

  @Delete('blocked-hashes/:hash')
  @HttpCode(HttpStatus.NO_CONTENT)
  unblockHash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: hashParamSchema }) params: HashParam,
  ): Promise<void> {
    return this.flashMod.unblockHash(user, params.hash);
  }

  @Post('reports/:id/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmReport(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.confirmMinorReport(user, params.id);
  }

  @Post('reports/:id/authorities')
  @HttpCode(HttpStatus.NO_CONTENT)
  reportAuthorities(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashMod.markAuthoritiesNotified(user, params.id);
  }

  @Post('takedowns/:id/open-case')
  openTakedownCase(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<{ reportId: string }> {
    return this.flashMod.openCaseFromTakedown(user, params.id);
  }

  // ---- Appeals ------------------------------------------------------------

  @Get('appeals')
  appeals(@Query({ schema: appealsQuerySchema }) query: AppealsQuery) {
    return this.notices.adminAppeals(query.status);
  }

  @Post('appeals/:id/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  acceptAppeal(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: acceptAppealSchema }) body: AcceptAppealInput,
  ): Promise<void> {
    return this.notices.acceptAppeal(
      user,
      params.id,
      body.answer,
      (actor, userId, now, reason) => this.swipe.unsuspend(actor, userId, now, reason),
      new Date(),
      (userId, now) => this.swipe.assertUnsuspendAllowed(userId, now),
    );
  }

  @Post('appeals/:id/reject')
  @HttpCode(HttpStatus.NO_CONTENT)
  rejectAppeal(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: rejectAppealSchema }) body: RejectAppealInput,
  ): Promise<void> {
    return this.notices.rejectAppeal(user, params.id, body.answer);
  }

  // ---- Detached held cases --------------------------------------------

  @Get('held-cases')
  heldCasesList() {
    return this.heldCases.list();
  }

  @Get('held-cases/:id/file')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Robots-Tag', 'noindex')
  async heldCaseFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<StreamableFile> {
    const bytes = await this.heldCases.openFile(user, params.id);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }

  @Post('held-cases/:id/decide')
  @HttpCode(HttpStatus.NO_CONTENT)
  decideHeldCase(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: decideHeldCaseSchema }) body: DecideHeldCaseInput,
  ): Promise<void> {
    return this.heldCases.decide(user, params.id, body);
  }

  @Post('held-cases/:id/preserve')
  @HttpCode(HttpStatus.NO_CONTENT)
  preserveHeldCase(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: preserveHeldCaseSchema }) body: PreserveHeldCaseInput,
  ): Promise<void> {
    return this.heldCases.preserve(user, params.id, body);
  }

  // ---- Now live moderation --------------------------------------------

  @Get('now')
  liveNow() {
    return this.now.adminListLive();
  }

  @Post('now/:id/reviewed')
  @HttpCode(HttpStatus.NO_CONTENT)
  markNowReviewed(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.now.adminMarkReviewed(user, params.id);
  }

  @Post('now/:id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  endNow(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: endNowAdminSchema }) body: EndNowAdminInput,
  ): Promise<void> {
    return this.now.adminEnd(user, params.id, body.reason);
  }

  // ---- Live broadcasts moderation -------------------------------------

  @Get('live')
  liveStreams() {
    return this.live.adminListLive();
  }

  @Post('live/:id/reviewed')
  @HttpCode(HttpStatus.NO_CONTENT)
  markLiveReviewed(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.live.adminMarkReviewed(user, params.id);
  }

  @Post('live/:id/end')
  @HttpCode(HttpStatus.NO_CONTENT)
  endLive(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: endLiveAdminSchema }) body: EndLiveAdminInput,
  ): Promise<void> {
    return this.live.adminEnd(user, params.id, body.reason);
  }

  // ---- Scheduled Lives ------------------------------------------------

  @Get('live-schedules')
  liveSchedules(@Query({ schema: scheduleQuerySchema }) query: ScheduleQuery) {
    return this.schedules.adminList(query.after);
  }

  @Delete('live-schedules/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeLiveSchedule(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.schedules.adminRemove(user, params.id);
  }
}
