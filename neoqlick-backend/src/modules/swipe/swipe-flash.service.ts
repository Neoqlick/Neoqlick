import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { readDiskSpace } from '../../common/disk-space.js';
import { AdultSafetyService } from '../adult/adult-safety.service.js';
import { AdultVerificationService } from '../adult/adult-verification.service.js';
import { SwipeFlashRepository } from './swipe-flash.repository.js';
import {
  FLASH_LIFETIME_MS,
  FLASH_LIMITS,
  FLASH_QUEUE_PAUSE_MS,
  MINOR_BLOCK_MS,
  newFlashRef,
  queuePauses,
  type FlashLimitReached,
  type FlashLimits,
} from './swipe-flash.rules.js';
import type { PublishFlashInput } from './swipe-flash.schemas.js';
import { isBlockedImage, processImage, watermark, watermarkText } from './swipe-image.js';
import { SwipeSocialService } from './swipe-social.service.js';
import { SWIPE_TERMS_VERSION } from './swipe.schemas.js';
import { SwipeRepository } from './swipe.repository.js';
import { isSuspended } from './swipe.service.js';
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
  /** Null while the Flash lives and under 3 opens (6.2.1.1 rule 8). */
  views: number | null;
  reactions: { kind: string; nickname: string }[] | null;
}

const LIMIT_MESSAGES: Record<FlashLimitReached, [HttpStatus, string]> = {
  LIVE: [HttpStatus.CONFLICT, 'You already have the most Flashes you can have live'],
  DAY: [HttpStatus.TOO_MANY_REQUESTS, 'Too many Flashes today: try again tomorrow'],
  SERVER: [HttpStatus.TOO_MANY_REQUESTS, 'Flash is busy right now: try again later'],
};

/** Publishing a Flash (architecture 6.2.1). Everything else about Flash comes in later pull requests. */
@Injectable()
export class SwipeFlashService {
  constructor(
    private readonly repository: SwipeFlashRepository,
    private readonly swipe: SwipeRepository,
    private readonly storage: FlashStorage,
    private readonly config: AppConfigService,
    private readonly safety: AdultSafetyService,
    private readonly verification: AdultVerificationService,
    private readonly social: SwipeSocialService,
    @Inject(FLASH_LIMITS) private readonly limits: FlashLimits,
  ) {}

  /** Entered with the current terms, not suspended; then the standing of 6.2.1.1 rule 3. */
  private async assertMayPublish(userId: string, now: Date) {
    const profile = await this.swipe.findProfile(userId);
    if (!profile || profile.termsVersion !== SWIPE_TERMS_VERSION) {
      throw new ConflictException('Confirm your age and accept the rules first');
    }
    if (isSuspended(profile, now) || (await this.safety.sharedState(userId, now))) {
      throw new ForbiddenException('Your account is suspended');
    }
    if (!(await this.repository.isActive(userId))) {
      throw new ForbiddenException('Publishing is not available');
    }
    if (!(await this.verification.isVerified(userId)) || !profile.nickname) {
      throw new ForbiddenException('Your verification photo must be approved first');
    }
    if (!(await this.repository.hasLivePublicPhoto(userId))) {
      throw new ForbiddenException('You need a live photo on your profile to publish a Flash');
    }
    // Generic on purpose: it names no report.
    if (
      await this.repository.hasOpenMinorReportSince(
        userId,
        new Date(now.getTime() - MINOR_BLOCK_MS),
      )
    ) {
      throw new ForbiddenException('Publishing is not available');
    }
    return profile;
  }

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
    const profile = await this.assertMayPublish(userId, now);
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
    const dayStart = new Date(now.getTime() - DAY_MS);
    // An early refusal, before any image work; the insert counts again under the lock.
    const counts = await this.repository.counts(userId, now, dayStart);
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
      await watermark(image.data, watermarkText(profile.nickname, ref)),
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
          createdAt: now,
          expiresAt: new Date(now.getTime() + FLASH_LIFETIME_MS),
        },
        this.limits,
        now,
        dayStart,
      );
      if ('reached' in result) {
        await this.storage.remove(storageKey);
        throw this.limitError(result.reached);
      }
      return {
        id: result.flash.id,
        ref: result.flash.ref,
        status: result.flash.status,
        viewMode: result.flash.viewMode,
        audience: result.flash.audience,
        expiresAt: result.flash.expiresAt.toISOString(),
        views: null,
        reactions: null,
      };
    } catch (error) {
      // A failure after the file was written must leave nothing on disk (removing twice is safe).
      await this.storage.remove(storageKey);
      throw error;
    }
  }
}
