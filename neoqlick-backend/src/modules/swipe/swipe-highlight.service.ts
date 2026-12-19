import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ActivityService } from '../activity/activity.service.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { SwipeNoticesService } from './swipe-notices.service.js';
import { ARCHIVE_PAGE_SIZE } from './swipe-archive.rules.js';
import { SwipeArchiveRepository } from './swipe-archive.repository.js';
import { sharesContact } from './swipe-chat-guard.js';
import { SwipeFlashLifeRepository, type Settled } from './swipe-flash-life.repository.js';
import { isUuid } from './swipe-flash-view.rules.js';
import { circleViewerOf, type CircleViewer } from './swipe-flash.viewable.js';
import {
  SwipeHighlightRepository,
  type CoverChange,
  type HighlightProblem,
  type Mutated,
} from './swipe-highlight.repository.js';
import type {
  CreateHighlightInput,
  PatchHighlightInput,
  ReportItemInput,
} from './swipe-highlight.schemas.js';
import { makeCover } from './swipe-image.js';
import { SwipeRepository } from './swipe.repository.js';
import { SwipeService } from './swipe.service.js';
import { FlashStorage } from './swipe.storage.js';

/** The Flashes one transaction of the bulk deletion takes out. */
const ARCHIVE_DELETE_SLICE = 50;
/** The most one call of the whole-archive deletion takes out (four slices). */
export const ARCHIVE_DELETE_CALL_MAX = 200;

const PROBLEMS: Record<HighlightProblem, [HttpStatus, string, string]> = {
  NOT_FOUND: [HttpStatus.NOT_FOUND, 'Destacado not found', 'HIGHLIGHT_NOT_FOUND'],
  TERMS: [HttpStatus.CONFLICT, 'Accept the new rules first', 'ARCHIVE_TERMS'],
  LIMIT: [HttpStatus.CONFLICT, 'You have reached the limit of Destacados', 'HIGHLIGHT_LIMIT'],
  ONCE: [
    HttpStatus.CONFLICT,
    'A Flash that can be opened once cannot be in a Destacado',
    'HIGHLIGHT_ONCE',
  ],
  VIDEO: [HttpStatus.CONFLICT, 'A video Flash cannot be in a Destacado', 'HIGHLIGHT_VIDEO'],
  NOT_KEPT: [
    HttpStatus.CONFLICT,
    'Only a live Flash or one in your archive can be in a Destacado',
    'HIGHLIGHT_NOT_KEPT',
  ],
  NOT_OWN: [
    HttpStatus.CONFLICT,
    'Only your own Flashes can be in a Destacado',
    'HIGHLIGHT_NOT_OWN',
  ],
  COVER: [HttpStatus.CONFLICT, 'The cover must be one of its Flashes', 'HIGHLIGHT_COVER'],
  ORDER: [
    HttpStatus.BAD_REQUEST,
    'The order must name every Flash of the Destacado once',
    'HIGHLIGHT_ORDER',
  ],
  FULL: [HttpStatus.INSUFFICIENT_STORAGE, 'Saving is paused for now', 'ARCHIVE_FULL'],
};

function problemError(problem: HighlightProblem): HttpException {
  const [status, message, code] = PROBLEMS[problem];
  return new HttpException({ message, code }, status);
}

/** The author's archive and Destacados of Flashes, as its routes need them. */
@Injectable()
export class SwipeHighlightService {
  private readonly logger = new Logger(SwipeHighlightService.name);

  constructor(
    private readonly highlights: SwipeHighlightRepository,
    private readonly life: SwipeFlashLifeRepository,
    private readonly profiles: SwipeRepository,
    private readonly swipe: SwipeService,
    private readonly storage: FlashStorage,
    private readonly archive: SwipeArchiveRepository,
    private readonly activity: ActivityService,
    private readonly notices: SwipeNoticesService,
  ) {}

  // ---- The team ----------------------------------------------------------------------------------

  /** `POST /admin/swipe/highlights/:id/unhide`: the team shows it again, with the same audit and a notice. */
  async unhide(actor: AuthUser, id: string, now = new Date()): Promise<void> {
    if (!isUuid(id)) throw new NotFoundException('Destacado not found');
    const shown = await this.highlights.hide(id, false);
    if (!shown) throw new NotFoundException('Destacado not found');
    await this.activity.record(actor, {
      action: 'swipe.highlight_unhidden',
      targetId: id,
      targetLabel: shown.title,
    });
    await this.notices.recordNotice(
      {
        userId: shown.ownerId,
        kind: 'FLASH_RESTORED',
        flashRef: null,
        highlightId: id,
        reason: null,
        ruleText: 'Swipe moderation review',
        automatic: false,
        facts: `Your Destacado "${shown.title}" was shown again after human review.`,
      },
      { now },
    );
  }

  /**
   * `POST /admin/swipe/highlights/:id/hide`: a problem with the name or the cover.
   * Nobody but the author reads the Destacado afterwards; the author gets a notice with the reason
   * (the same statement of reasons as a hidden Flash).
   */
  async hide(actor: AuthUser, id: string, now = new Date()): Promise<void> {
    if (!isUuid(id)) throw new NotFoundException('Destacado not found');
    const hidden = await this.highlights.hide(id);
    if (!hidden) throw new NotFoundException('Destacado not found');
    await this.activity.record(actor, {
      action: 'swipe.highlight_hidden',
      targetId: id,
      targetLabel: hidden.title,
    });
    await this.notices.recordNotice(
      {
        userId: hidden.ownerId,
        kind: 'FLASH_HIDDEN',
        flashRef: null,
        highlightId: id,
        reason: 'Hidden by the moderation team for review',
        ruleText: 'Swipe rules on Flash content',
        automatic: false,
        facts: `Your Destacado "${hidden.title}" was hidden by the moderation team: nobody but you can see it.`,
      },
      { now },
    );
  }

  // ---- Who is asking -----------------------------------------------------------------------------

  /** The entry gate (409 not entered or on old terms, 403 suspended or inactive) and the viewer. */
  private async gate(userId: string, now: Date) {
    const profile = assertAllowedProfile(await this.profiles.findProfile(userId), now);
    if (!(await this.life.viewerAllowed(userId, now))) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    return profile;
  }

  /**
   * The viewer of a Destacado: its author reads their own with no gate (it works while suspended and
   * on old terms, as My Flashes does); anybody else passes the entry gate first, and needs a username
   * (they would be unlisted otherwise). A garbage id is gated the same way and is a 404.
   */
  private async reader(userId: string, id: string, now: Date): Promise<CircleViewer> {
    if (isUuid(id) && (await this.highlights.ownerOf(id)) === userId) {
      return { id: userId, seeking: [] };
    }
    const profile = await this.gate(userId, now);
    if (!profile.nickname) {
      throw new ConflictException({
        message: 'Complete your account first: your username',
        code: 'ACCOUNT_INCOMPLETE',
      });
    }
    if (!isUuid(id)) throw new NotFoundException();
    return circleViewerOf(userId, profile, now);
  }

  // ---- Files -------------------------------------------------------------------------------------

  private async removeFiles(keys: (string | null)[]): Promise<void> {
    for (const key of keys) {
      if (!key) continue;
      await this.storage.remove(key).catch((error: unknown) => {
        this.logger.error(`Could not remove ${key}: ${String(error)}`);
      });
    }
  }

  /** Settles the files of Flashes that lost their last keeper: the usual rules decide what goes. */
  private async settleUnkept(flashIds: string[]): Promise<void> {
    for (const id of flashIds) {
      try {
        const settled: Settled = await this.life.settle(id, { kind: 'FILE' });
        await this.removeFiles([settled.removeKey, ...settled.coverKeys]);
      } catch (error) {
        this.logger.error(`Could not settle a Flash after a Destacado changed: ${String(error)}`);
      }
    }
    this.archive.forget();
  }

  /** The whole file, read now and read again as the same key, so an end in between sends nothing. */
  private async readChecked(key: string, again: () => Promise<string | null>): Promise<Buffer> {
    const bytes = await this.storage.readAll(key);
    if (!bytes) {
      this.logger.warn('A Flash file could not be read');
      throw new NotFoundException();
    }
    if ((await again()) !== key) throw new NotFoundException();
    return bytes;
  }

  // ---- The archive -------------------------------------------------------------------------------

  async archivePage(userId: string, page: number) {
    const { items, total } = await this.highlights.archivePage(userId, page);
    // Saving is paused when the capacity is spent: the screen says so.
    const pause = await this.archive.pause();
    return {
      paused: pause.paused,
      pausedReason: pause.reason,
      items: items.map((row) => ({
        id: row.id,
        ref: row.ref,
        endedAt: row.endedAt.toISOString(),
        viewMode: row.viewMode,
        audience: row.audience,
        highlighted: row.highlighted,
        place: row.place,
        altText: row.altText,
        stickers: [],
      })),
      page,
      totalPages: Math.max(1, Math.ceil(total / ARCHIVE_PAGE_SIZE)),
    };
  }

  async archiveFile(userId: string, id: string, method: string): Promise<Buffer> {
    if (method.toUpperCase() === 'HEAD' || !isUuid(id)) throw new NotFoundException();
    const key = await this.highlights.ownKeptKey(userId, id);
    if (!key) throw new NotFoundException();
    return this.readChecked(key, () => this.highlights.ownKeptKey(userId, id));
  }

  /**
   * `DELETE /swipe/archive/:id`: 204 for anything. The author's own Flash leaves the archive and
   * every Destacado through the same settle path as deleting a Flash (the locks, the row read again):
   * with an open case, a preservation or a request the file is kept `HELD`, otherwise it goes now.
   */
  async deleteFromArchive(userId: string, id: string, at?: Date): Promise<void> {
    if (!isUuid(id)) return;
    const settled = await this.life.settle(id, { kind: 'UNARCHIVE', authorId: userId }, { at });
    await this.removeFiles([settled.removeKey, ...settled.coverKeys]);
    this.archive.forget();
  }

  /**
   * `POST /swipe/archive/delete`: several at once, in one transaction, the author's own only (any other
   * id is skipped and tells nothing). Returns how many left the archive.
   */
  async deleteArchived(userId: string, ids: string[], at?: Date): Promise<{ deleted: number }> {
    const done = await this.life.unarchiveMany(userId, ids, at);
    await this.removeFiles(done.keys);
    this.archive.forget();
    return { deleted: done.count };
  }

  /**
   * `DELETE /swipe/archive`: the whole archive, 50 at a time (each slice is one transaction), at most
   * `ARCHIVE_DELETE_CALL_MAX` per call so one request never runs for long: `more` says to call again.
   */
  async deleteWholeArchive(userId: string, at?: Date): Promise<{ deleted: number; more: boolean }> {
    let deleted = 0;
    while (deleted < ARCHIVE_DELETE_CALL_MAX) {
      const ids = await this.life.archivedIds(userId, ARCHIVE_DELETE_SLICE);
      if (ids.length === 0) break;
      const done = await this.life.unarchiveMany(userId, ids, at);
      await this.removeFiles(done.keys);
      deleted += done.count;
      if (done.count === 0) break;
    }
    this.archive.forget();
    return { deleted, more: (await this.life.archivedIds(userId, 1)).length > 0 };
  }

  // ---- The author's Destacados -------------------------------------------------------------------

  async mine(userId: string) {
    return { items: await this.highlights.mine(userId) };
  }

  /** A cover cut from one of the author's Flashes: its own file in `flash/`, 400x400, no mark. */
  private async coverFrom(
    userId: string,
    cover: NonNullable<CreateHighlightInput['cover']>,
  ): Promise<CoverChange> {
    if (!cover.crop) return { flashId: cover.flashId, key: null, bytes: null };
    const source = isUuid(cover.flashId)
      ? await this.highlights.ownFlashForCover(userId, cover.flashId)
      : null;
    if (!source) throw problemError('NOT_OWN');
    const stored = await this.storage.readAll(source.storageKey);
    if (!stored) throw problemError('NOT_KEPT');
    const made = await makeCover(stored, cover.crop);
    if (made === 'too-small') {
      throw new BadRequestException({
        message: 'The chosen area is too small for a cover',
        code: 'CROP_TOO_SMALL',
      });
    }
    if (!made) throw new BadRequestException('The cover could not be made');
    const key = await this.storage.write(made);
    return { flashId: cover.flashId, key, bytes: made.length };
  }

  private checkTitle(title: string): void {
    if (sharesContact(title)) {
      throw new BadRequestException({
        errors: [{ path: 'title', message: 'Do not include contact details or links in the name' }],
      });
    }
  }

  /** Runs a change that may have written a cover file: the file is removed when the change fails. */
  private async withCover(
    cover: CoverChange | null,
    change: () => Promise<Mutated | null>,
  ): Promise<Mutated | null> {
    try {
      const result = await change();
      if (!result || !result.ok) await this.removeFiles([cover?.key ?? null]);
      return result;
    } catch (error) {
      await this.removeFiles([cover?.key ?? null]);
      throw error;
    }
  }

  async create(
    userId: string,
    input: CreateHighlightInput,
    now = new Date(),
  ): Promise<{ id: string }> {
    await this.gate(userId, now);
    this.checkTitle(input.title);
    const cover = input.cover ? await this.coverFrom(userId, input.cover) : null;
    const result = await this.withCover(cover, () =>
      this.highlights.create(userId, { title: input.title, flashIds: input.flashIds, cover }, now),
    );
    if (!result || !result.ok) throw problemError(result ? result.problem : 'NOT_FOUND');
    this.archive.forget();
    return { id: result.id };
  }

  async update(
    userId: string,
    id: string,
    input: PatchHighlightInput,
    now = new Date(),
  ): Promise<{ id: string; deleted: boolean }> {
    await this.gate(userId, now);
    if (!isUuid(id)) throw problemError('NOT_FOUND');
    if (input.title !== undefined) this.checkTitle(input.title);
    const cover = input.cover ? await this.coverFrom(userId, input.cover) : null;
    const result = await this.withCover(cover, () =>
      this.highlights.update(
        userId,
        id,
        {
          title: input.title,
          cover: cover ?? undefined,
          add: input.add,
          remove: input.remove,
          order: input.order,
        },
        now,
      ),
    );
    if (!result || !result.ok) throw problemError(result ? result.problem : 'NOT_FOUND');
    await this.removeFiles(result.staleKeys);
    await this.settleUnkept(result.unkept);
    return { id: result.id, deleted: result.deleted === true };
  }

  /** `DELETE /swipe/highlights/:id`: 204 for anything; no gate (a person may always delete). */
  async remove(userId: string, id: string): Promise<void> {
    if (!isUuid(id)) return;
    const result = await this.highlights.remove(userId, id);
    if (!result || !result.ok) return;
    await this.removeFiles(result.staleKeys);
    await this.settleUnkept(result.unkept);
  }

  // ---- A viewer ----------------------------------------------------------------------------------

  async view(userId: string, id: string, now = new Date()) {
    const viewer = await this.reader(userId, id, now);
    const found = await this.highlights.view(viewer, id, now);
    if (!found) throw new NotFoundException();
    return found;
  }

  async cover(userId: string, id: string, method: string, now = new Date()): Promise<Buffer> {
    const viewer = await this.reader(userId, id, now);
    if (method.toUpperCase() === 'HEAD') throw new NotFoundException();
    const key = await this.highlights.coverKey(viewer, id, now);
    if (!key) throw new NotFoundException();
    return this.readChecked(key, () => this.highlights.coverKey(viewer, id, new Date()));
  }

  /**
   * The file of one Flash of a Destacado: no token and nothing spent (nothing is listed), and every
   * call checks the audience, the blocks, the standing and the Flash's status again.
   */
  async itemFile(
    userId: string,
    id: string,
    flashId: string,
    method: string,
    now = new Date(),
  ): Promise<Buffer> {
    const viewer = await this.reader(userId, id, now);
    if (method.toUpperCase() === 'HEAD' || !isUuid(flashId)) throw new NotFoundException();
    const item = await this.highlights.viewableItem(viewer, id, flashId, now);
    if (!item) throw new NotFoundException();
    return this.readChecked(
      item.storageKey,
      async () =>
        (await this.highlights.viewableItem(viewer, id, flashId, new Date()))?.storageKey ?? null,
    );
  }

  /** `POST /swipe/highlights/:id/items/:flashId/report`: allowed when the viewer may see the item now. */
  async report(
    userId: string,
    id: string,
    flashId: string,
    input: ReportItemInput,
    now = new Date(),
  ): Promise<void> {
    const viewer = await this.reader(userId, id, now);
    if (!isUuid(flashId)) throw new NotFoundException();
    const item = await this.highlights.viewableItem(viewer, id, flashId, now);
    // The author reports nothing of their own.
    if (!item || item.own) throw new NotFoundException('Flash not found');
    await this.swipe.reportEndedFlash(userId, { flashId, ...input }, now);
  }
}
