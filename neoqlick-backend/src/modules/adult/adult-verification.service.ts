import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ReadStream } from 'node:fs';
import { toAccountLocale } from '../../common/schemas/common.schemas.js';
import { VERIFICATION_CONSENT_VERSION } from '../../common/terms-versions.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { AdultApp, AdultVerification } from '../../generated/prisma/client.js';
import { ActivityService, type ActivityActor } from '../activity/activity.service.js';
import { CruisingRepository } from '../cruising/cruising.repository.js';
import { MailService, type MailMessage } from '../mail/mail.service.js';
import { processImage } from '../swipe/swipe-image.js';
import { SwipeRepository } from '../swipe/swipe.repository.js';
import { SWIPE_TERMS_VERSION } from '../swipe/swipe.schemas.js';
import { VideochatRepository } from '../videochat/videochat.repository.js';
import { VIDEOCHAT_TERMS_VERSION } from '../videochat/videochat.schemas.js';
import type { AdultAppStore, AppEntry } from './adult-app-store.js';
import { adultNoticeEmail, type AdultNotice } from './adult-emails.js';
import { AdultEvents } from './adult-events.js';
import { COPY_GRANT_MS, refusalOf, verificationFingerprints } from './adult-photo.rules.js';
import { AdultQuarantineFiles, type DoomedPhoto } from './adult-quarantine.files.js';
import { AdultQuarantineRepository } from './adult-quarantine.repository.js';
import { AdultRepository } from './adult.repository.js';
import { emailHash } from './adult.rules.js';
import { AdultVerificationStorage } from './adult.storage.js';

/** Photo files nothing points to go after an hour, checked every hour. */
const ORPHAN_AGE_MS = 60 * 60 * 1000;
const CLEANUP_FIRST_MS = 3 * 60_000;
const CLEANUP_EVERY_MS = 60 * 60 * 1000;

export interface AdultVerificationView {
  status: AdultVerification['status'];
  method: AdultVerification['method'];
  sourceApp: AdultApp | null;
  verifiedAt: string | null;
  sentAt: string | null;
  note: string | null;
  /** The member can look at their photo: it waits for review, or the team granted a view. */
  hasPhoto: boolean;
}

export interface PhotoFile {
  stream: ReadStream;
  size: number;
}

/** The decision of a photo that waits, taken by the team in the one queue. */
export interface VerificationDecision {
  outcome: 'APPROVE' | 'REJECT';
  note?: string;
}

/**
 * One verification per account for the three 18+ apps: one full-body photo of the person without
 * clothes, reviewed once by the team in one queue. APPROVED gives the "Verified" badge in the
 * three apps; the approved photo is kept privately while the account lives and the verification
 * stands. Opening a photo is logged first and fails closed. A possible minor is the quarantine
 * service's.
 */
@Injectable()
export class AdultVerificationService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdultVerificationService.name);
  private timers: NodeJS.Timeout[] = [];
  private sweeping = false;
  private readonly stores: Record<AdultApp, AdultAppStore>;

  constructor(
    private readonly repository: AdultRepository,
    private readonly quarantine: AdultQuarantineRepository,
    private readonly files: AdultQuarantineFiles,
    private readonly storage: AdultVerificationStorage,
    private readonly events: AdultEvents,
    private readonly activity: ActivityService,
    private readonly mail: MailService,
    private readonly config: AppConfigService,
    cruising: CruisingRepository,
    swipe: SwipeRepository,
    videochat: VideochatRepository,
  ) {
    this.stores = { CRUISING: cruising, SWIPE: swipe, VIDEOCHAT: videochat };
  }

  onApplicationBootstrap(): void {
    if (this.config.isTest) return;
    const first = setTimeout(() => {
      void this.cleanOrphans();
      this.timers.push(setInterval(() => void this.cleanOrphans(), CLEANUP_EVERY_MS).unref());
    }, CLEANUP_FIRST_MS).unref();
    this.timers.push(first);
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  /**
   * Deletes photo files in `verification/` no verification points to and no possible minor in
   * progress holds. Lists only that folder: `hold/` and `quarantine/` are never read. Never throws.
   */
  async cleanOrphans(now = new Date()): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const used = await this.repository.photoKeys();
      for (const key of await this.quarantine.keptKeys()) used.add(key);
      const orphans = (await this.storage.list()).filter(
        (file) => !used.has(file.key) && now.getTime() - file.modifiedAt.getTime() > ORPHAN_AGE_MS,
      );
      for (const file of orphans) await this.storage.remove(file.key);
      return orphans.length;
    } catch (error) {
      this.logger.error(`18+ apps verification cleanup failed: ${String(error)}`);
      return 0;
    } finally {
      this.sweeping = false;
    }
  }

  /** The current terms version of each app. */
  private termsOf(app: AdultApp): string {
    if (app === 'CRUISING') return this.config.cruisingTermsVersion;
    return app === 'SWIPE' ? SWIPE_TERMS_VERSION : VIDEOCHAT_TERMS_VERSION;
  }

  private viewOf(row: AdultVerification | null, now = new Date()): AdultVerificationView {
    return {
      status: row?.status ?? 'NONE',
      method: row?.method ?? null,
      sourceApp: row?.sourceApp ?? null,
      verifiedAt: row?.status === 'APPROVED' ? (row.decidedAt?.toISOString() ?? null) : null,
      sentAt: row?.sentAt?.toISOString() ?? null,
      note: row?.note ?? null,
      hasPhoto: this.memberMaySee(row, now),
    };
  }

  /** A photo waiting for review, or an approved one the team lets the member see for 7 days. */
  private memberMaySee(row: AdultVerification | null, now: Date): boolean {
    if (!row?.photoKey) return false;
    if (row.status === 'PENDING') return true;
    return row.status === 'APPROVED' && !!row.accessUntil && row.accessUntil > now;
  }

  /** The account's verification, as each app's status shows it. */
  async view(userId: string, now = new Date()): Promise<AdultVerificationView> {
    return this.viewOf(await this.repository.findVerification(userId), now);
  }

  /** Whether the account carries the "Verified" badge (in the three apps). */
  async isVerified(userId: string): Promise<boolean> {
    return (await this.repository.findVerification(userId))?.status === 'APPROVED';
  }

  /** The badge of several accounts at once. */
  verifiedAmong(userIds: string[]): Promise<Set<string>> {
    return this.repository.verifiedAmong([...new Set(userIds)]);
  }

  /** The member's entry in `app`, entered with the current terms and not suspended. */
  private async enteredIn(app: AdultApp, userId: string, now: Date): Promise<AppEntry> {
    const entry = await this.stores[app].entryOf(userId);
    if (!entry || entry.termsVersion !== this.termsOf(app)) {
      throw new ConflictException('Confirm your age and accept the rules first');
    }
    if (entry.suspendedAt && (!entry.suspendedUntil || entry.suspendedUntil > now)) {
      throw new ForbiddenException('Your account is suspended');
    }
    return entry;
  }

  /**
   * The photo, sent from `app`: one full-body photo without clothes that the person has not
   * published. Needs the explicit consent (`consent` is the literal `true`). Re-encoded to WebP
   * without metadata and fingerprinted (the image and its mirror). Refused, without leaving a file,
   * when it matches a blocked image, a copy of the person's own images or another account's
   * verification photo. Every request that carries a file and the consent uses one of 5 attempts a
   * day, atomically, refusals included.
   */
  async upload(
    userId: string,
    app: AdultApp,
    data: Buffer | undefined,
    consent: string | undefined,
    now = new Date(),
  ): Promise<AdultVerificationView> {
    await this.enteredIn(app, userId, now);
    const current = await this.repository.findVerification(userId);
    if (current?.status === 'APPROVED') throw new ConflictException('You are verified already');
    if (current?.status === 'PENDING') {
      throw new ConflictException('Your verification photo is waiting for the team');
    }
    if (!data || data.length === 0) {
      throw new BadRequestException('Send the photo in a multipart field called "file"');
    }
    if (consent !== 'true') {
      throw new BadRequestException({
        detail: 'Tick the box to send the photo',
        code: 'CONSENT_REQUIRED',
      });
    }
    await this.useAttempt(userId, now);
    const image = await processImage(data);
    if (!image) throw new BadRequestException('Only PNG, JPEG and WebP photos are accepted');
    const fingerprints = await verificationFingerprints(image.data);
    const [blocked, own, others] = await Promise.all([
      Promise.all(Object.values(this.stores).map((store) => store.blockedImageHashes())),
      Promise.all(Object.values(this.stores).map((store) => store.ownImageHashes(userId))),
      this.repository.otherVerificationHashes(userId),
    ]);
    const refusal = refusalOf(fingerprints, {
      blocked: blocked.flat(),
      own: own.flat(),
      others,
    });
    if (refusal === 'ALREADY_USED') {
      throw new BadRequestException({
        detail: 'This photo is an exact or near copy of one you have already published',
        code: 'PHOTO_ALREADY_USED',
      });
    }
    if (refusal) {
      throw new BadRequestException({ detail: 'This photo cannot be used', code: 'PHOTO_REFUSED' });
    }
    const photoKey = await this.storage.write(image.data);
    try {
      const saved = await this.repository.savePending(userId, {
        status: 'PENDING',
        method: 'BODY',
        sourceApp: app,
        verifiedName: null,
        photoKey,
        photoHash: fingerprints[0],
        consentVersion: VERIFICATION_CONSENT_VERSION,
        openedAt: null,
        accessUntil: null,
        note: null,
        sentAt: now,
        decidedAt: null,
        decidedById: null,
        withdrawnAt: null,
        withdrawnReason: null,
      });
      if ('conflict' in saved) {
        await this.storage.remove(photoKey);
        throw new ConflictException(
          saved.conflict === 'APPROVED'
            ? 'You are verified already'
            : 'Your verification photo is waiting for the team',
        );
      }
      if (saved.previousKey && saved.previousKey !== photoKey) {
        await this.files.discard(saved.previousKey);
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      // The save failed (the account went meanwhile, the database): no file stays without a row.
      await this.storage.remove(photoKey);
      if (isForeignKeyViolation(error)) throw new NotFoundException('Account not found');
      throw error;
    }
    return this.view(userId, now);
  }

  /** One of the day's attempts, atomically; the account gone meanwhile is a 404. */
  private async useAttempt(userId: string, now: Date): Promise<void> {
    let allowed: boolean;
    try {
      allowed = await this.repository.useAttempt(userId, now);
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new NotFoundException('Account not found');
      throw error;
    }
    if (!allowed) {
      throw new HttpException(
        'Too many verification photos today: try again tomorrow',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * A file that has a quarantine row, in any state, is set apart: nobody opens it, even while it is
   * still in `verification/` (a possible minor that is moving, or one that stopped half way).
   */
  private async isSetApart(key: string): Promise<boolean> {
    return (await this.quarantine.findByKey(key)) !== null;
  }

  private async open(key: string | null | undefined): Promise<PhotoFile> {
    if (!key || (await this.isSetApart(key))) throw new NotFoundException('No verification photo');
    const size = await this.storage.size(key);
    // An empty file is as good as a missing one.
    if (!size) throw new NotFoundException('No verification photo');
    return { stream: this.storage.read(key), size };
  }

  /**
   * My own photo: while it waits for review, or while the team's 7-day view is open. Never a held
   * or quarantined file (their row has no key any more).
   */
  async myFile(userId: string, now = new Date()): Promise<PhotoFile> {
    const row = await this.repository.findVerification(userId);
    return this.open(this.memberMaySee(row, now) ? row?.photoKey : null);
  }

  /**
   * For the team: the photo waiting, or the approved one kept while it stands. The opening is
   * logged FIRST (`recordRequired`: if the entry cannot be written nothing is opened, 503); the first
   * one sets `openedAt`. A photo that does not exist answers 404 and writes nothing.
   */
  async adminFile(actor: ActivityActor, userId: string, now = new Date()): Promise<PhotoFile> {
    const row = await this.repository.findVerification(userId);
    // Before the log entry: a set-apart or missing file is a 404 that writes nothing.
    if (
      !row?.photoKey ||
      (await this.isSetApart(row.photoKey)) ||
      !(await this.storage.size(row.photoKey))
    ) {
      throw new NotFoundException('No verification photo');
    }
    await this.activity.recordRequired(actor, {
      action: 'adult.verification_opened',
      targetId: userId,
      targetLabel: row.sourceApp ?? undefined,
      details: { status: row.status, method: row.method },
    });
    await this.repository.markOpened(userId, row.photoKey, now);
    return this.open(row.photoKey);
  }

  /** The team lets the member see their own approved photo again for 7 days (logged first). */
  async grantCopy(actor: ActivityActor, userId: string, now = new Date()): Promise<void> {
    const row = await this.repository.findVerification(userId);
    if (row?.status !== 'APPROVED' || !row.photoKey) {
      throw new NotFoundException('No approved verification photo');
    }
    await this.activity.recordRequired(actor, {
      action: 'adult.verification_copy_granted',
      targetId: userId,
      details: { days: 7, requestFromAccountEmail: true },
    });
    const until = new Date(now.getTime() + COPY_GRANT_MS);
    if (!(await this.repository.grantAccess(userId, until))) {
      throw new NotFoundException('No approved verification photo');
    }
  }

  /** The one queue, oldest first, with the person's public photos to compare with. */
  async pending() {
    const rows = await this.repository.pendingVerifications();
    const refs = await Promise.all(
      rows.map(async (row) =>
        (
          await Promise.all(Object.values(this.stores).map((s) => s.publicPhotoRefs(row.userId)))
        ).flat(),
      ),
    );
    return {
      items: rows.map((row, index) => ({
        userId: row.userId,
        name: row.user.name,
        email: row.user.email,
        memberSince: row.user.createdAt.toISOString(),
        names: {
          cruising: row.user.cruisingProfile?.nickname ?? null,
          username: row.user.username,
        },
        method: row.method,
        verifiedName: row.verifiedName,
        sourceApp: row.sourceApp,
        sentAt: row.sentAt?.toISOString() ?? null,
        publicPhotos: (refs[index] ?? []).slice(0, 6),
      })),
    };
  }

  /**
   * Approves (the badge in the three apps; the photo is kept) or rejects (the photo is deleted at
   * once, the note goes to the person). Deciding in one admin decides for all. A decision on a
   * row that is not waiting any more (withdrawn, account deleted) is a 404 and sends no email.
   */
  async decide(
    actor: ActivityActor,
    userId: string,
    input: VerificationDecision,
    now = new Date(),
  ): Promise<void> {
    const row = await this.repository.findVerification(userId);
    if (!row || row.status !== 'PENDING') {
      throw new NotFoundException('No verification waiting for review');
    }
    const approve = input.outcome === 'APPROVE';
    const decided = await this.repository.updateVerificationIf(userId, 'PENDING', {
      status: approve ? 'APPROVED' : 'REJECTED',
      note: input.note || null,
      decidedAt: now,
      decidedById: actor.id,
      withdrawnAt: null,
      withdrawnReason: null,
      ...(approve ? {} : { photoKey: null, photoHash: null }),
    });
    if (!decided) throw new NotFoundException('No verification waiting for review');
    if (!approve) await this.files.discard(row.photoKey);
    await this.activity.record(actor, {
      action: 'adult.verification_decided',
      targetId: userId,
      targetLabel: row.verifiedName ?? row.sourceApp ?? undefined,
      details: { approve, sourceApp: row.sourceApp, method: row.method, note: input.note || null },
    });
    this.events.verification.next({ userId, status: approve ? 'APPROVED' : 'REJECTED' });
    await this.notify(
      userId,
      approve ? 'verification-approved' : 'verification-rejected',
      input.note || null,
    );
  }

  /** The team takes the badge away in the three apps (on a report); the person is emailed. */
  async withdraw(actor: ActivityActor, userId: string, reason: string | null, now = new Date()) {
    if (!(await this.withdrawRow(actor, userId, reason, now, 'team'))) {
      throw new NotFoundException('That account is not verified');
    }
    await this.notify(userId, 'verification-withdrawn', reason);
  }

  /** Withdraws without its own email (a shared suspension's email says enough). */
  async withdrawSilently(actor: ActivityActor, userId: string, reason: string, now = new Date()) {
    await this.withdrawRow(actor, userId, reason, now, 'system');
  }

  /**
   * The member withdraws their verification, pending or approved. Idempotent: with nothing to
   * withdraw it changes nothing. A photo a team member had opened is held 24 hours (never served)
   * so a possible minor can still be decided; one nobody opened is deleted at once. No email.
   */
  async withdrawBySelf(actor: ActivityActor, now = new Date()): Promise<void> {
    if (!actor.id) return;
    await this.withdrawRow(actor, actor.id, 'Withdrawn by the member', now, 'self');
  }

  /** Back to NONE, photo deleted or held; false when there was nothing approved or pending. */
  private async withdrawRow(
    actor: ActivityActor,
    userId: string,
    reason: string | null,
    now: Date,
    by: 'team' | 'self' | 'system',
  ): Promise<boolean> {
    const row = await this.repository.findVerification(userId);
    if (!row || (row.status !== 'APPROVED' && row.status !== 'PENDING')) return false;
    if (
      !(await this.repository.updateVerificationIf(userId, row.status, {
        status: 'NONE',
        photoKey: null,
        photoHash: null,
        consentVersion: null,
        accessUntil: null,
        note: null,
        withdrawnAt: now,
        withdrawnReason: reason,
      }))
    ) {
      return false;
    }
    // `openedAt` as it is after the update: an opening that happened since the read counts.
    if (by === 'self') {
      const fresh = await this.repository.findVerification(userId);
      await this.files.release({ ...row, openedAt: fresh?.openedAt ?? row.openedAt }, now);
    } else await this.files.discard(row.photoKey);
    await this.activity.record(actor, {
      action: 'adult.verification_withdrawn',
      targetId: userId,
      targetLabel: row.verifiedName ?? row.sourceApp ?? undefined,
      details: { reason, was: row.status, by },
    });
    this.events.verification.next({ userId, status: 'WITHDRAWN' });
    return true;
  }

  /**
   * The account is being deleted: a photo nobody opened goes with it at once; one a team member
   * opened is held 24 hours with the keyed hash of the email (the row cascades), so a possible
   * minor can still be decided and the email refused. Never throws.
   */
  async forgetPhoto(photo: DoomedPhoto | null, email: string, now = new Date()): Promise<void> {
    if (!photo?.photoKey) return;
    await this.files.release(photo, now, emailHash(this.config.adultBanHashKey, email));
  }

  /** The photo of an account about to be deleted, read before the deletion removes its row. */
  async photoToForget(userId: string): Promise<DoomedPhoto | null> {
    const row = await this.repository.findVerification(userId);
    return row?.photoKey ? row : null;
  }

  private async notify(userId: string, notice: AdultNotice, note: string | null): Promise<void> {
    const user = await this.repository.findUser(userId);
    if (!user) return;
    this.send(
      adultNoticeEmail(user.email, toAccountLocale(user.locale), notice, note, this.config.siteUrl),
    );
  }

  private send(message: MailMessage): void {
    this.mail
      .send(message)
      .catch((error: unknown) => this.logger.error(`18+ apps email not sent: ${String(error)}`));
  }
}

/** Prisma's P2003: the row the write points to is gone (the account was deleted meanwhile). */
function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2003'
  );
}
