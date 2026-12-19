import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { readDiskSpace } from '../../common/disk-space.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { SwipeFlashRepository, type AuthorState } from './swipe-flash.repository.js';
import {
  FLASH_LIMITS,
  newFlashRef,
  type FlashLimitReached,
  type FlashLimits,
} from './swipe-flash.rules.js';
import type { PublishFlashInput } from './swipe-flash.schemas.js';
import { composeFlash } from './swipe-flash-compose.js';
import { parseFilter } from './swipe-flash-filter.js';
import { overlayInvalid } from './swipe-flash-overlay.js';
import { WorkQueue } from './swipe-flash-queue.js';
import {
  mentionInvalid,
  parseAltText,
  parseStickers,
  parseTexts,
  stickersInvalid,
  toStored,
} from './swipe-flash-stickers.rules.js';
import { SwipePlacesService } from './swipe-places.service.js';
import { SwipeSocialMetricsService } from './swipe-social-metrics.service.js';
import { FlashStorage } from './swipe.storage.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The author's own Flash, as `POST /swipe/flashes` and `GET /swipe/flashes/mine` return it. */
export interface MyFlashView {
  id: string;
  ref: string;
  status: 'LIVE' | 'EXPIRED' | 'HIDDEN' | 'REMOVED' | 'HELD';
  viewMode: 'WINDOW' | 'ONCE';
  audience: 'DECK' | 'MATCHES';
  expiresAt: string;
}

const LIMIT_MESSAGES: Record<FlashLimitReached, [HttpStatus, string, string]> = {
  LIVE: [
    HttpStatus.CONFLICT,
    'You already have the most Flashes you can have live',
    'FLASH_LIVE_FULL',
  ],
  DAY: [
    HttpStatus.TOO_MANY_REQUESTS,
    'Too many Flashes today: try again tomorrow',
    'FLASH_DAY_FULL',
  ],
  SERVER: [
    HttpStatus.TOO_MANY_REQUESTS,
    'Flash is busy right now: try again later',
    'FLASH_SERVER_FULL',
  ],
};

/** What a publishing rule asks of the author beyond good standing and no open MINOR report. */
export interface PublishingRule {
  /** The sentence of the missing photo: "You need a live photo on your profile to ...". */
  what: string;
  /** A LIVE public photo (Now asks for it; Flash asks for nothing). */
  needsPhoto: boolean;
  /** What a profile with no nickname gets: the account's own 409 for Flash, the generic 403 for Now. */
  noNickname: 'ACCOUNT_INCOMPLETE' | 'GENERIC';
}

/** Flash is open to everybody who entered Swipe: no verification, no photo. */
export const FLASH_PUBLISHING: PublishingRule = {
  what: 'publish a Flash',
  needsPhoto: false,
  noNickname: 'ACCOUNT_INCOMPLETE',
};
export const NOW_PUBLISHING: PublishingRule = {
  what: 'use Now',
  needsPhoto: true,
  noNickname: 'GENERIC',
};

/**
 * Whether the person may publish, from what was read at one moment:
 * the same judgement before the image work and again inside the lock of the insert. A MINOR
 * report counts for 24 hours; once the team can confirm one, the confirmed ones must
 * keep blocking after that. The verification is a badge and no rule reads it.
 */
export function publishingProblem(
  state: AuthorState,
  now: Date,
  rule: PublishingRule = FLASH_PUBLISHING,
): HttpException | null {
  if (!state.exists) return new ForbiddenException('Publishing is not available');
  try {
    assertAllowedProfile(state.profile, now);
  } catch (error) {
    return error as HttpException;
  }
  if (state.sharedSuspension)
    return new ForbiddenException({
      message: 'Your account is suspended',
      code: 'ACCOUNT_SUSPENDED',
    });
  if (!state.active) return new ForbiddenException('Publishing is not available');
  if (!state.profile?.nickname) {
    return rule.noNickname === 'ACCOUNT_INCOMPLETE'
      ? new ConflictException({
          message: 'Complete your account first: your username',
          code: 'ACCOUNT_INCOMPLETE',
        })
      : new ForbiddenException('Publishing is not available');
  }
  if (rule.needsPhoto && !state.livePublicPhoto) {
    return new ForbiddenException(`You need a live photo on your profile to ${rule.what}`);
  }
  // Generic on purpose: it names no report.
  if (state.openMinorReport) return new ForbiddenException('Publishing is not available');
  return null;
}

/** The one answer of every refused image, whatever the cause (it names none). */
const refusedImageError = () =>
  new BadRequestException({
    message: 'This image was removed from Swipe and cannot be uploaded',
    code: 'IMAGE_REFUSED',
  });

/** Publishing a Flash. Everything else about Flash comes in later pull requests. */
@Injectable()
export class SwipeFlashService {
  private readonly logger = new Logger(SwipeFlashService.name);
  /** All the image work of a publish goes through this line: a few at a time, a short wait. */
  readonly work = new WorkQueue();

  constructor(
    private readonly repository: SwipeFlashRepository,
    private readonly storage: FlashStorage,
    private readonly config: AppConfigService,
    @Inject(FLASH_LIMITS) private readonly limits: FlashLimits,
    private readonly places: SwipePlacesService,
    @Optional() private readonly metrics?: SwipeSocialMetricsService,
  ) {}

  private async diskFull(): Promise<boolean> {
    try {
      return (await readDiskSpace(this.config.swipeUploadsDir, this.config.disk)).state === 'full';
    } catch {
      return false;
    }
  }

  private limitError(reached: FlashLimitReached): HttpException {
    const [status, message, code] = LIMIT_MESSAGES[reached];
    return new HttpException({ message, code }, status);
  }

  /**
   * Each mention to the person it names: a match, no block either way, in standing. Every failure is
   * the one `MENTION_INVALID`, so nothing says whether a username exists; two names of one person,
   * and a mention of the author, are refused too.
   */
  private async resolveMentions(
    userId: string,
    entries: NonNullable<ReturnType<typeof parseStickers>>,
    now: Date,
  ) {
    // The name as the person page reads it: no leading `@`, lower case. Before the lookup and the
    // duplicate check, so two spellings of one person are one person.
    const spelled = entries.map((entry) =>
      entry.type === 'MENTION'
        ? { ...entry, nickname: entry.nickname.replace(/^@/, '').toLowerCase() }
        : entry,
    );
    const names = [
      ...new Set(spelled.flatMap((entry) => (entry.type === 'MENTION' ? [entry.nickname] : []))),
    ];
    if (names.length === 0) return toStored(entries, new Map());
    const found = await this.repository.mentionable(userId, { usernames: names }, now);
    const byName = new Map<string, string>();
    for (const person of found) if (person.username) byName.set(person.username, person.id);
    if (names.some((name) => !byName.has(name))) throw mentionInvalid();
    if (new Set(byName.values()).size !== byName.size) throw stickersInvalid();
    const mentions = spelled.filter((entry) => entry.type === 'MENTION');
    if (new Set(mentions.map((entry) => byName.get(entry.nickname))).size !== mentions.length) {
      throw stickersInvalid();
    }
    return toStored(spelled, byName);
  }

  async publish(
    userId: string,
    data: Buffer | undefined,
    fields: PublishFlashInput,
    now = new Date(),
    overlayBytes?: Buffer,
  ): Promise<MyFlashView> {
    const state = await this.repository.authorState(userId, now);
    const problem = publishingProblem(state, now);
    if (problem) throw problem;
    // The sticker is read first, before any image work or file: a bad one costs nothing.
    const place = this.places.forPublish(fields, state.profile ?? { termsVersion: '' });
    // The composer's fields, read after the gate and the place and before the image: a bad one
    // costs nothing. Each has its own code; a repeated part (an array) is refused like any bad one.
    const filter = parseFilter(fields.filter);
    const entries = parseStickers(fields.stickers);
    parseTexts(fields.texts);
    const altText = parseAltText(fields.altText);
    if (fields.overlay !== undefined && fields.overlay !== '') throw overlayInvalid();
    const stickers = entries ? await this.resolveMentions(userId, entries, now) : null;
    if (!data || data.length === 0) {
      throw new BadRequestException({
        message: 'Send the image in a multipart field called "file"',
        code: 'FILE_REQUIRED',
      });
    }
    if (await this.diskFull()) {
      throw new HttpException(
        'Uploads are paused for a while: try again later',
        HttpStatus.INSUFFICIENT_STORAGE,
      );
    }
    // An early refusal, before any image work; the insert counts again under the lock.
    const counts = await this.repository.counts(userId, now, new Date(now.getTime() - DAY_MS));
    if (counts.live >= this.limits.live) throw this.limitError('LIVE');
    if (counts.day >= this.limits.perDay) throw this.limitError('DAY');
    if (counts.server >= this.limits.serverCap) throw this.limitError('SERVER');

    // One fingerprint: the whole uploaded image's, taken before the crop and any edit. The file is
    // 9:16. All of it, the original's decode included, waits its turn in the queue.
    const image = await this.work.run(() =>
      composeFlash(data, fields.crop, filter, overlayBytes ?? null),
    );
    if (image === 'too-small') {
      throw new BadRequestException({
        message: 'The chosen area is too small: at least 306 by 544 pixels',
        code: 'CROP_TOO_SMALL',
      });
    }
    if (!image) {
      throw new BadRequestException({
        message: 'Only PNG, JPEG and WebP photos are accepted',
        code: 'IMAGE_INVALID',
      });
    }
    // The early read; the insert reads the same rule again under the author's locks.
    if (await this.repository.refusedImage(userId, [image.hash, ...image.checkHashes])) {
      throw refusedImageError();
    }

    const ref = newFlashRef();
    // No mark is burned in; the hash is of the whole upload.
    const stored = image.data;
    const storageKey = await this.storage.write(stored);
    try {
      const result = await this.repository.createWithinLimits(
        {
          ref,
          ownerId: userId,
          storageKey,
          width: image.width,
          height: image.height,
          hash: image.hash,
          fileBytes: stored.length,
          viewMode: fields.viewMode,
          audience: fields.audience,
          ...(place ? { place } : {}),
          ...(stickers ? { stickers } : {}),
          ...(altText ? { altText } : {}),
          checkHashes: image.checkHashes,
        },
        this.limits,
        publishingProblem,
      );
      if ('gone' in result) throw new ForbiddenException('Publishing is not available');
      if ('refusal' in result) throw result.refusal;
      if ('image' in result) throw refusedImageError();
      if ('mention' in result) throw mentionInvalid();
      if ('reached' in result) throw this.limitError(result.reached);
      if (this.metrics) {
        void this.metrics.record('flash.published', now);
        void this.metrics.record(
          result.flash.viewMode === 'ONCE' ? 'flash.once' : 'flash.window',
          now,
        );
        if (result.flash.audience === 'MATCHES') {
          void this.metrics.record('flash.audience.matches', now);
        }
      }
      return {
        id: result.flash.id,
        ref: result.flash.ref,
        status: result.flash.status,
        viewMode: result.flash.viewMode,
        audience: result.flash.audience,
        expiresAt: result.flash.expiresAt.toISOString(),
      };
    } catch (error) {
      // Whatever went wrong after the file was written, nothing may stay on disk. A failure to
      // remove it is logged and does not hide the first error.
      await this.storage.remove(storageKey).catch((removeError: unknown) => {
        this.logger.error(`Could not remove ${storageKey}: ${String(removeError)}`);
      });
      throw error;
    }
  }
}
