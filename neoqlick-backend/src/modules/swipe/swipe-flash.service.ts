import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { readDiskSpace } from '../../common/disk-space.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { SwipeFlashRepository, type AuthorState } from './swipe-flash.repository.js';
import {
  FLASH_LIMITS,
  FLASH_QUEUE_PAUSE_MS,
  newFlashRef,
  queuePauses,
  type FlashLimitReached,
  type FlashLimits,
} from './swipe-flash.rules.js';
import type { PublishFlashInput } from './swipe-flash.schemas.js';
import { isBlockedImage, processImage, watermark, watermarkText } from './swipe-image.js';
import { SwipeSocialService } from './swipe-social.service.js';
import { SwipeRepository } from './swipe.repository.js';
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

const LIMIT_MESSAGES: Record<FlashLimitReached, [HttpStatus, string]> = {
  LIVE: [HttpStatus.CONFLICT, 'You already have the most Flashes you can have live'],
  DAY: [HttpStatus.TOO_MANY_REQUESTS, 'Too many Flashes today: try again tomorrow'],
  SERVER: [HttpStatus.TOO_MANY_REQUESTS, 'Flash is busy right now: try again later'],
};

/** What a publishing rule asks of the author beyond good standing and a LIVE public photo. */
export interface PublishingRule {
  /** The sentence of the missing photo: "You need a live photo on your profile to ...". */
  what: string;
  /** The approved verification (Flash keeps asking for it until N11; Now never does, 6.2.1.1). */
  needsVerification: boolean;
}

export const FLASH_PUBLISHING: PublishingRule = {
  what: 'publish a Flash',
  needsVerification: true,
};
export const NOW_PUBLISHING: PublishingRule = { what: 'use Now', needsVerification: false };

/**
 * Whether the person may publish, from what was read at one moment (6.2.1.1 rule 3 and 6.2.1.4):
 * the same judgement before the image work and again inside the lock of the insert. A MINOR
 * report counts for 24 hours (O7); once the team can confirm one (B4), the confirmed ones must
 * keep blocking after that.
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
  if (state.sharedSuspension) return new ForbiddenException('Your account is suspended');
  if (!state.active) return new ForbiddenException('Publishing is not available');
  if (rule.needsVerification) {
    if (!state.verified || !state.profile?.nickname) {
      return new ForbiddenException('Your verification photo must be approved first');
    }
  } else if (!state.profile?.nickname) {
    return new ForbiddenException('Publishing is not available');
  }
  if (!state.livePublicPhoto) {
    return new ForbiddenException(`You need a live photo on your profile to ${rule.what}`);
  }
  // Generic on purpose: it names no report.
  if (state.openMinorReport) return new ForbiddenException('Publishing is not available');
  return null;
}

/** Publishing a Flash (architecture 6.2.1). Everything else about Flash comes in later pull requests. */
@Injectable()
export class SwipeFlashService {
  private readonly logger = new Logger(SwipeFlashService.name);

  constructor(
    private readonly repository: SwipeFlashRepository,
    private readonly swipe: SwipeRepository,
    private readonly storage: FlashStorage,
    private readonly config: AppConfigService,
    private readonly social: SwipeSocialService,
    @Inject(FLASH_LIMITS) private readonly limits: FlashLimits,
  ) {}

  private async diskFull(): Promise<boolean> {
    try {
      return (await readDiskSpace(this.config.swipeUploadsDir, this.config.disk)).state === 'full';
    } catch {
      return false;
    }
  }

  private limitError(reached: FlashLimitReached): HttpException {
    const [status, message] = LIMIT_MESSAGES[reached];
    return new HttpException(message, status);
  }

  /** The image is refused for any of the causes of rule 9, and the answer does not say which. */
  private async refusedImage(ownerId: string, hash: string): Promise<boolean> {
    const [blocked, flashes, own] = await Promise.all([
      this.swipe.blockedHashes(),
      this.repository.unavailableFlashHashes(),
      this.repository.ownPhotoHashes(ownerId),
    ]);
    return isBlockedImage(hash, [...blocked, ...flashes, ...own]);
  }

  async publish(
    userId: string,
    data: Buffer | undefined,
    fields: PublishFlashInput,
    now = new Date(),
  ): Promise<MyFlashView> {
    const state = await this.repository.authorState(userId, now);
    const problem = publishingProblem(state, now);
    if (problem) throw problem;
    // The nickname is the one just read: the judgement above was made on this very profile.
    const nickname = state.profile?.nickname;
    if (!data || data.length === 0) {
      throw new BadRequestException('Send the image in a multipart field called "file"');
    }
    if (await this.diskFull()) {
      throw new HttpException(
        'Uploads are paused for a while: try again later',
        HttpStatus.INSUFFICIENT_STORAGE,
      );
    }
    if (queuePauses(await this.social.stageOf('FLASH'))) {
      const oldest = await this.repository.oldestUnreviewedLive(now);
      if (oldest && now.getTime() - oldest.getTime() > FLASH_QUEUE_PAUSE_MS) {
        throw new ServiceUnavailableException({
          detail: 'Publishing is paused for a while: try again later',
          code: 'FLASH_PAUSED',
        });
      }
    }
    // An early refusal, before any image work; the insert counts again under the lock.
    const counts = await this.repository.counts(userId, now, new Date(now.getTime() - DAY_MS));
    if (counts.live >= this.limits.live) throw this.limitError('LIVE');
    if (counts.day >= this.limits.perDay) throw this.limitError('DAY');
    if (counts.server >= this.limits.serverCap) throw this.limitError('SERVER');

    const image = await processImage(data);
    if (!image) throw new BadRequestException('Only PNG, JPEG and WebP photos are accepted');
    if (await this.refusedImage(userId, image.hash)) {
      throw new BadRequestException('This image was removed from Swipe and cannot be uploaded');
    }

    const ref = newFlashRef();
    // The hash is the clean image's; the stored file carries the watermark.
    const storageKey = await this.storage.write(
      await watermark(image.data, watermarkText(nickname, ref)),
    );
    try {
      const result = await this.repository.createWithinLimits(
        {
          ref,
          ownerId: userId,
          storageKey,
          width: image.width,
          height: image.height,
          hash: image.hash,
          viewMode: fields.viewMode,
          audience: fields.audience,
        },
        this.limits,
        publishingProblem,
      );
      if ('gone' in result) throw new ForbiddenException('Publishing is not available');
      if ('refusal' in result) throw result.refusal;
      if ('reached' in result) throw this.limitError(result.reached);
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
