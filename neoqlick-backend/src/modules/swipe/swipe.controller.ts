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
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UploadedFiles,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags, type ApiBodyOptions } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  idParamSchema,
  paginationSchema,
  type IdParam,
  type PaginationQuery,
} from '../../common/schemas/common.schemas.js';
import type { Paginated } from '../../common/types/paginated.js';
import type { AuthUser } from '../../common/types/auth-user.js';
import {
  blockPersonSchema,
  MAX_UPLOAD_BYTES,
  messageSchema,
  messagesQuerySchema,
  onboardingSchema,
  PEOPLE_PER_DAY,
  PEOPLE_PER_MINUTE,
  photoUpdateSchema,
  profilePatchSchema,
  profileSchema,
  pushSubscriptionSchema,
  pushUnsubscribeSchema,
  reportSchema,
  takedownSchema,
  photoUploadFieldsSchema,
  uploadFieldsSchema,
  usernameParamSchema,
  voteSchema,
  type BlockPersonInput,
  type MessageInput,
  type MessagesQuery,
  type OnboardingInput,
  type PhotoUploadFields,
  type PhotoUpdateInput,
  type PushSubscriptionInput,
  type PushUnsubscribeInput,
  type ReportInput,
  type SwipeProfileInput,
  type SwipeProfilePatch,
  type TakedownInput,
  type UploadFields,
  type UsernameParam,
  type VoteInput,
} from './swipe.schemas.js';
import {
  SwipeFlashLifeService,
  type MineView,
  type TrayMine,
  type TrayPerson,
  type ViewerView,
} from './swipe-flash-life.service.js';
import { SwipeFlashViewService, type OpenView } from './swipe-flash-view.service.js';
import type { ClosedFlash } from './swipe-flash-view.repository.js';
import { SwipeFlashAnswerService } from './swipe-flash-answer.service.js';
import { FlashBusyFilter } from './swipe-flash-busy.filter.js';
import { FlashUploadInterceptor } from './swipe-flash-upload.interceptor.js';
import { SwipeFlashService, type MyFlashView } from './swipe-flash.service.js';
import {
  flashIdParamSchema,
  flashTokenParamSchema,
  openFlashBodySchema,
  publishFlashSchema,
  reactionBodySchema,
  flashStickerParamSchema,
  flashRefParamSchema,
  answersPageSchema,
  type FlashStickerParam,
  type FlashRefParam,
  type FlashIdParam,
  type FlashTokenParam,
  type PublishFlashInput,
} from './swipe-flash.schemas.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { SwipePushService } from './swipe-push.service.js';
import { createAppealSchema, type CreateAppealInput } from './swipe-social-ops.schemas.js';
import {
  SwipeService,
  type AlbumPhotoView,
  type CardView,
  type MatchView,
  type SwipeStats,
  type MessageView,
  type MyPhotoView,
  type PersonView,
  type PhotoFile,
  type SwipeStatus,
} from './swipe.service.js';

const DAY_MS = 24 * 60 * 60_000;
/** The page of a person and the block from it: 30 a minute and 300 a day per member. */
const personLimits = {
  default: { limit: PEOPLE_PER_MINUTE, ttl: 60_000 },
  day: { limit: PEOPLE_PER_DAY, ttl: DAY_MS },
} as const;

const flashBody: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['file', 'viewMode', 'audience'],
    properties: {
      file: { type: 'string', format: 'binary' },
      /** Optional and ignored: an old website still sends them. */
      consent: { type: 'string' },
      ackScreenshots: { type: 'string' },
      viewMode: { type: 'string', enum: ['WINDOW', 'ONCE'] },
      audience: { type: 'string', enum: ['DECK', 'MATCHES'] },
      /** JSON `{"x":0,"y":0,"w":1,"h":1}`: fractions of the rotated image, snapped to 9:16. */
      crop: { type: 'string' },
      /** A transparent 9:16 PNG of the text, drawing and emoji, at most 4 MiB. */
      overlay: { type: 'string', format: 'binary' },
      filter: {
        type: 'string',
        enum: ['NONE', 'WARM', 'COOL', 'MONO', 'FADE', 'VIVID', 'NOIR'],
      },
      /** JSON, at most 8 KB: the polls, questions, sliders and mentions. */
      stickers: { type: 'string' },
      /** JSON array of the text boxes' strings, only checked, never stored. */
      texts: { type: 'string' },
      altText: { type: 'string', maxLength: 200 },
      placeToken: { type: 'string' },
      placeText: { type: 'string' },
      placeX: { type: 'string' },
      placeY: { type: 'string' },
      placeW: { type: 'string' },
      placeH: { type: 'string' },
      placeRot: { type: 'string' },
    },
  },
};

const fileBody = {
  schema: {
    type: 'object',
    properties: { file: { type: 'string', format: 'binary' }, consent: { type: 'string' } },
  },
} as const;

/** The file comes back private: never cached by a shared cache, never sniffed as another type. */
export function privateImage(file: PhotoFile): StreamableFile {
  return new StreamableFile(file.stream, { type: 'image/webp', length: file.size });
}

/** Swipe for its members: any signed-in account. */
@ApiTags('swipe')
@ApiBearerAuth()
@Roles('CLIENT', 'ADMIN')
@Controller('swipe')
export class SwipeController {
  constructor(
    private readonly swipe: SwipeService,
    private readonly push: SwipePushService,
    private readonly flashes: SwipeFlashService,
    private readonly flashAnswers: SwipeFlashAnswerService,
    private readonly flashLife: SwipeFlashLifeService,
    private readonly flashViews: SwipeFlashViewService,
    private readonly notices: SwipeNoticesService,
  ) {}

  /** The VAPID key this browser subscribes with; null while notifications are off. */
  @Get('push')
  pushKey(): { publicKey: string | null } {
    return { publicKey: this.push.publicKey };
  }

  /** This browser wants notifications of matches, messages and "love" (Web Push). */
  @Put('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  subscribePush(
    @CurrentUser() user: AuthUser,
    @Body({ schema: pushSubscriptionSchema }) body: PushSubscriptionInput,
  ): Promise<void> {
    return this.push.subscribe(user.id, body);
  }

  @Delete('push')
  @HttpCode(HttpStatus.NO_CONTENT)
  unsubscribePush(
    @CurrentUser() user: AuthUser,
    @Body({ schema: pushUnsubscribeSchema }) body: PushUnsubscribeInput,
  ): Promise<void> {
    return this.push.unsubscribe(user.id, body.endpoint);
  }

  @Get('me')
  status(@CurrentUser() user: AuthUser): Promise<SwipeStatus> {
    return this.swipe.status(user.id);
  }

  /**
   * My own page as others see it: what the home draws its card from. It has no limits of
   * the people's route and never counts a miss; an error leaves the home without the card.
   */
  @Get('me/card')
  @Header('Cache-Control', 'no-store, private')
  myCard(@CurrentUser() user: AuthUser): Promise<PersonView> {
    return this.swipe.myCard(user.id);
  }

  /** Confirms 18+ (the date of birth is checked, not stored) and accepts the rules. */
  @Put('me')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  onboard(
    @CurrentUser() user: AuthUser,
    @Body({ schema: onboardingSchema }) body: OnboardingInput,
  ): Promise<SwipeStatus> {
    return this.swipe.onboard(user.id, body);
  }

  @Put('profile')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  saveProfile(
    @CurrentUser() user: AuthUser,
    @Body({ schema: profileSchema }) body: SwipeProfileInput,
  ): Promise<SwipeStatus> {
    return this.swipe.saveProfile(user.id, body);
  }

  /** One section of the profile, additive: absent is unchanged. */
  @Patch('profile')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  patchProfile(
    @CurrentUser() user: AuthUser,
    @Body({ schema: profilePatchSchema }) body: SwipeProfilePatch,
  ): Promise<SwipeStatus> {
    return this.swipe.patchProfile(user.id, body);
  }

  /** The verification photo (holding a paper with the nickname and the date). */
  @Post('verification')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody(fileBody)
  // No storage option: the file stays in memory until it has been checked and re-encoded.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  uploadVerification(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body({ schema: uploadFieldsSchema }) _fields: UploadFields,
  ): Promise<SwipeStatus> {
    return this.swipe.uploadVerification(user.id, file?.buffer);
  }

  @Get('verification/file')
  @Header('Cache-Control', 'private, no-store')
  async verificationFile(@CurrentUser() user: AuthUser): Promise<StreamableFile> {
    return privateImage(await this.swipe.verificationFile(user.id));
  }

  @Get('photos')
  async myPhotos(@CurrentUser() user: AuthUser): Promise<{ items: MyPhotoView[] }> {
    return { items: await this.swipe.myPhotos(user.id) };
  }

  /** A photo, live at once. `consent` is optional and ignored. */
  @Post('photos')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        ...fileBody.schema.properties,
        album: { type: 'string' },
        /** JSON `{"x":0,"y":0,"w":1,"h":1}`: fractions of the rotated image, snapped to 3:4. */
        crop: { type: 'string' },
        /** The id of one's own photo that carries the old mark: this upload replaces it. */
        replaces: { type: 'string', format: 'uuid' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  uploadPhoto(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body({ schema: photoUploadFieldsSchema }) fields: PhotoUploadFields,
  ): Promise<MyPhotoView> {
    return this.swipe.uploadPhoto(
      user.id,
      file?.buffer,
      new Date(),
      fields.album === 'true',
      fields.crop,
      fields.replaces,
    );
  }

  /**
   * Publishes a Flash. `consent` and `ackScreenshots` are optional and ignored.
   */
  @Post('flashes')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @ApiBody(flashBody)
  @UseInterceptors(FlashUploadInterceptor)
  @UseFilters(FlashBusyFilter)
  publishFlash(
    @CurrentUser() user: AuthUser,
    @UploadedFiles()
    files: { file?: { buffer: Buffer }[]; overlay?: { buffer: Buffer }[] } | undefined,
    @Body({ schema: publishFlashSchema }) fields: PublishFlashInput,
  ): Promise<MyFlashView> {
    return this.flashes.publish(
      user.id,
      files?.file?.[0]?.buffer,
      fields,
      new Date(),
      files?.overlay?.[0]?.buffer,
    );
  }

  /**
   * The tray: the Flashes the caller may open, never the file, grouped per person (`people`, at most
   * 30 people of 3 Flashes) with the caller's own circle (`mine`). 409 or 403 without the entry
   * (the same as the deck).
   */
  @Get('flashes')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  flashCircles(@CurrentUser() user: AuthUser): Promise<{ people: TrayPerson[]; mine: TrayMine }> {
    return this.flashLife.circles(user.id);
  }

  /**
   * My Flashes and their results. No entry gate: withdrawal and results
   * work while suspended and on old terms. Declared before the routes with an id.
   */
  @Get('flashes/mine')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  myFlashes(@CurrentUser() user: AuthUser): Promise<{ items: MineView[] }> {
    return this.flashLife.mine(user.id);
  }

  /**
   * What the closed viewer shows about a Flash the caller may open: the
   * nickname, the badge, whether it is `ONCE`, whether the file was served to the caller and
   * whether it is theirs. Writes nothing and makes no entry in anybody's list. 404 for everything
   * else, whatever the cause; 409 or 403 without the entry (as the circles).
   */
  @Get('flashes/:id')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  flashClosed(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
  ): Promise<ClosedFlash> {
    return this.flashViews.closed(user.id, params.id);
  }

  /**
   * Opens a Flash: the one place a view starts. `{ ackListed: true }` says the person was told that
   * the author will see their name. Answers a token that serves the file once within 60 seconds.
   */
  @Post('flashes/:id/view')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  openFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
    @Body({ schema: openFlashBodySchema }) body: unknown,
  ): Promise<OpenView> {
    const ack = typeof body === 'object' && body !== null ? (body as { ackListed?: unknown }) : {};
    return this.flashViews.open(user.id, params.id, ack.ackListed);
  }

  /**
   * The author looks at their own `LIVE` Flash: the WebP, whole, every time. Not a view (no token, no
   * row, no list entry, nothing spent). 404 for everything else; entry gate as the other Flash routes.
   */
  @Get('flashes/:id/file')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async ownFlashFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
    @Req() req: { method: string },
  ): Promise<StreamableFile> {
    const bytes = await this.flashViews.ownFile(user.id, params.id, req.method);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }

  /**
   * The author's own list for one Flash, live and by name: who it was served to, with their
   * reaction, a page of 20 (at most 100). 404 for everything that is not their own `LIVE` Flash in
   * time. No entry gate (it works on old terms too).
   */
  @Get('flashes/:id/viewers')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  flashViewers(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
    @Query({ schema: paginationSchema }) query: PaginationQuery,
  ): Promise<Paginated<ViewerView>> {
    return this.flashLife.viewers(user.id, params.id, query.page, query.pageSize);
  }

  /**
   * My answer to a poll, question or slider of a Flash I opened: once, never changed. 200 with my
   * answer and, once I answered and enough people did, the results; 409 `ANSWERED` the second time.
   */
  @Put('flashes/:id/answers/:stickerId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  answerFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashStickerParamSchema }) params: FlashStickerParam,
    @Body({ schema: reactionBodySchema }) body: unknown,
  ) {
    return this.flashAnswers.put(user.id, params.id, params.stickerId, body);
  }

  /** Withdraws my answer to a question (it can never be given again): 204 always, no entry gate. */
  @Delete('flashes/:id/answers/:stickerId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  withdrawAnswer(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashStickerParamSchema }) params: FlashStickerParam,
  ): Promise<void> {
    return this.flashAnswers.withdraw(user.id, params.id, params.stickerId);
  }

  /** The author's own look at the answers to their live Flash: a tally and a page of people per sticker. */
  @Get('flashes/:id/answers')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  flashAnswerList(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
    @Query({ schema: answersPageSchema }) query: { page: number },
  ) {
    return this.flashAnswers.sheet(user.id, params.id, query.page);
  }

  /** The author reports one answer to a question (`ref` from the list above), optionally blocking. */
  @Post('flashes/:id/answers/:ref/report')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reportAnswer(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashRefParamSchema }) params: FlashRefParam,
    @Body({ schema: reactionBodySchema }) body: unknown,
  ): Promise<void> {
    return this.flashAnswers.report(user.id, params.id, params.ref, body);
  }

  /** My one reaction to a Flash I opened: set or changed (`{ kind }`, one of six). 204. */
  @Put('flashes/:id/reaction')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  reactToFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
    @Body({ schema: reactionBodySchema }) body: unknown,
  ): Promise<void> {
    return this.flashViews.react(user.id, params.id, body);
  }

  /**
   * Takes my reaction away: 204 always, with no entry gate, so a person is
   * never stuck with one.
   */
  @Delete('flashes/:id/reaction')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  unreactToFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashIdParamSchema }) params: FlashIdParam,
  ): Promise<void> {
    return this.flashViews.unreact(user.id, params.id);
  }

  /**
   * The file of an opening, whole and once: the URL has only the token, and the route needs the
   * caller's own session. 404 for everything that is not a success (a `HEAD` included).
   */
  @Get('flash-files/:token')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async flashFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: flashTokenParamSchema }) params: FlashTokenParam,
    @Req() req: { method: string },
  ): Promise<StreamableFile> {
    const bytes = await this.flashViews.file(user.id, params.token, req.method);
    return new StreamableFile(bytes, { type: 'image/webp', length: bytes.length });
  }

  /**
   * The author ends a Flash in any state: 204, or 404 for one that is not theirs. No
   * entry gate: it works while suspended or on old terms.
   */
  @Delete('flashes/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  deleteFlash(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.flashLife.delete(user.id, params.id);
  }

  /** Moves a photo into/out of the private album and/or toggles its highlight flag. */
  @Patch('photos/:id')
  movePhoto(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: photoUpdateSchema }) body: PhotoUpdateInput,
  ): Promise<MyPhotoView> {
    return this.swipe.movePhoto(user.id, params.id, body);
  }

  @Delete('photos/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deletePhoto(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.deletePhoto(user.id, params.id);
  }

  /** The image of a photo: its owner, the team, or a member it is shown to as a card. */
  // The admin panel shows moderators the same images through this route.
  @Get('photos/:id/file')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Header('Cache-Control', 'private, max-age=300')
  async photoFile(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<StreamableFile> {
    return privateImage(await this.swipe.photoFile(user, params.id));
  }

  @Get('deck')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async deck(@CurrentUser() user: AuthUser): Promise<{ items: CardView[] }> {
    return { items: await this.swipe.deck(user.id) };
  }

  /**
   * A person's page by their username. One 404 for every no, 429 for any name once the
   * day's misses are spent; never cached; nothing is recorded about who opened whose page.
   */
  @Get('people/:username')
  @Header('Cache-Control', 'no-store, private')
  @Throttle(personLimits)
  person(
    @CurrentUser() user: AuthUser,
    @Param({ schema: usernameParamSchema }) params: UsernameParam,
  ): Promise<PersonView> {
    return this.swipe.person(user.id, params.username);
  }

  /**
   * Blocks the person of a photo, a match or a Flash, in the three apps; again: 204. From a Flash
   * `{ flashId }` blocks its author when
   * the file was served to me, and `{ flashId, viewerRef }` a person of my own Flash's list.
   */
  @Post('people/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle(personLimits)
  blockPerson(
    @CurrentUser() user: AuthUser,
    @Body({ schema: blockPersonSchema }) body: BlockPersonInput,
  ): Promise<void> {
    return this.swipe.blockPerson(user.id, body);
  }

  @Post('votes')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 300, ttl: 60 * 60_000 } })
  vote(
    @CurrentUser() user: AuthUser,
    @Body({ schema: voteSchema }) body: VoteInput,
  ): Promise<{ match: { id: string; nickname: string } | null }> {
    return this.swipe.vote(user.id, body.photoId, body.like, body.superLike);
  }

  /** Undoes my last vote, when it is recent and made no match; returns its card again. */
  @Post('votes/undo')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  undo(@CurrentUser() user: AuthUser): Promise<{ card: CardView }> {
    return this.swipe.undoVote(user.id);
  }

  /** My figures: views, likes, loves and matches this week and the week before. */
  @Get('stats')
  stats(@CurrentUser() user: AuthUser): Promise<SwipeStats> {
    return this.swipe.stats(user.id);
  }

  @Get('matches')
  async matches(@CurrentUser() user: AuthUser): Promise<{ items: MatchView[] }> {
    return { items: await this.swipe.matches(user.id) };
  }

  /** The private album of the person I matched with. */
  @Get('matches/:id/album')
  async album(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<{ items: AlbumPhotoView[] }> {
    return { items: await this.swipe.album(user.id, params.id) };
  }

  @Get('matches/:id/messages')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async messages(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Query({ schema: messagesQuerySchema }) query: MessagesQuery,
  ): Promise<{ items: MessageView[] }> {
    return { items: await this.swipe.messages(user.id, params.id, query.after) };
  }

  @Post('matches/:id/messages')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async sendMessage(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
    @Body({ schema: messageSchema }) body: MessageInput,
  ): Promise<MessageView> {
    const reply = body.flashId ? { flashId: body.flashId } : undefined;
    return this.swipe.sendMessage(user.id, params.id, body.text, new Date(), reply);
  }

  @Delete('matches/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  unmatch(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.unmatch(user.id, params.id);
  }

  @Post('matches/:id/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  block(
    @CurrentUser() user: AuthUser,
    @Param({ schema: idParamSchema }) params: IdParam,
  ): Promise<void> {
    return this.swipe.blockMatch(user.id, params.id);
  }

  @Post('reports')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async report(
    @CurrentUser() user: AuthUser,
    @Body({ schema: reportSchema }) body: ReportInput,
  ): Promise<void> {
    return this.swipe.report(user.id, body);
  }

  /**
   * My moderation notices (DSA statement of reasons). Skips the entry gate
   * so suspended members and people on old terms can always read and appeal decisions.
   */
  @Get('notices')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  myNotices(@CurrentUser() user: AuthUser) {
    return this.notices.myNotices(user.id);
  }

  /** One appeal per moderation notice within 6 months (works while suspended). */
  @Post('appeals')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createAppeal(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createAppealSchema }) body: CreateAppealInput,
  ) {
    return this.notices.createAppeal(user.id, body);
  }
}

/** What anyone can do: ask for a photo to be removed (EU Digital Services Act). */
@ApiTags('swipe')
@Public()
@Controller('swipe')
export class SwipePublicController {
  constructor(private readonly swipe: SwipeService) {}

  @Post('takedown')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  takedown(@Body({ schema: takedownSchema }) body: TakedownInput): Promise<{ id: string }> {
    return this.swipe.takedown(body);
  }
}
