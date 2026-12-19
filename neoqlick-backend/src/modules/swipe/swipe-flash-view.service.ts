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
import type { SwipeProfile } from '../../generated/prisma/client.js';
import { assertAllowedProfile } from './swipe-allowed.js';
import { SwipeFlashLifeRepository } from './swipe-flash-life.repository.js';
import { SwipeFlashViewRepository, type ClosedFlash } from './swipe-flash-view.repository.js';
import {
  hashToken,
  isTokenShaped,
  isUuid,
  OpenCounter,
  REACTION_KINDS,
  TOKEN_EXPIRES_IN,
  type ReactionKind,
} from './swipe-flash-view.rules.js';
import type { StickerView } from './swipe-flash-stickers.view.js';
import type { PlaceView } from './swipe-places.view.js';
import { SwipeRepository } from './swipe.repository.js';
import { FlashStorage } from './swipe.storage.js';

/** What `POST /swipe/flashes/:id/view` answers. */
export interface OpenView {
  token: string;
  ref: string;
  expiresIn: number;
  width: number;
  height: number;
  once: boolean;
  myReaction: ReactionKind | null;
  place: PlaceView | null;
  stickers: StickerView[];
  altText: string | null;
}

/**
 * Opening a Flash and getting its file. Every refusal about the
 * Flash, its author, the pair or the person's own view is the one empty 404, so nothing tells a
 * hidden Flash from an ended one, a blocked pair or one that never existed.
 */
@Injectable()
export class SwipeFlashViewService {
  private readonly opens = new OpenCounter();
  private readonly logger = new Logger(SwipeFlashViewService.name);

  constructor(
    private readonly views: SwipeFlashViewRepository,
    private readonly life: SwipeFlashLifeRepository,
    private readonly swipe: SwipeRepository,
    private readonly storage: FlashStorage,
  ) {}

  /** The entry gate of a viewer: 409 not entered or on old terms, 403 suspended or inactive. */
  async gate(userId: string, now: Date): Promise<SwipeProfile> {
    const profile = assertAllowedProfile(await this.swipe.findProfile(userId), now);
    if (!(await this.life.viewerAllowed(userId, now))) {
      throw new ForbiddenException({
        message: 'Your account is suspended',
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    return profile;
  }

  /**
   * A person with no username cannot open somebody else's Flash (they would look unlisted); their
   * own, they can. The 409 comes before anything that tells whether the Flash exists.
   */
  async needsName(profile: SwipeProfile, userId: string, id: string, now: Date): Promise<void> {
    if (profile.nickname) return;
    if (isUuid(id) && (await this.views.isOwnLive(userId, id, now))) return;
    throw new ConflictException({
      message: 'Complete your account first: your username',
      code: 'ACCOUNT_INCOMPLETE',
    });
  }

  /** `GET /swipe/flashes/:id`: what the closed viewer shows. Writes nothing. */
  async closed(userId: string, id: string, now = new Date()): Promise<ClosedFlash> {
    const profile = await this.gate(userId, now);
    await this.needsName(profile, userId, id, now);
    if (!isUuid(id)) throw new NotFoundException();
    const flash = await this.views.closed(userId, profile, id, now);
    if (!flash) throw new NotFoundException();
    return flash;
  }

  /**
   * `POST /swipe/flashes/:id/view`: the order of the answers is: the gate (409,
   * 403), the body (400: the person must have said they know they will be listed), the 60 opens an
   * hour (429, counted for any open that gets this far, so a "no" costs what a "yes" does), then
   * the one 404.
   */
  async open(userId: string, id: string, ackListed: unknown, now = new Date()): Promise<OpenView> {
    const profile = await this.gate(userId, now);
    await this.needsName(profile, userId, id, now);
    if (ackListed !== true) {
      throw new BadRequestException('Confirm that the author will see that you opened it');
    }
    if (!this.opens.take(userId, now)) {
      throw new HttpException(
        'Too many Flashes opened: try again later',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!isUuid(id)) throw new NotFoundException();
    const opened = await this.views.open(userId, id);
    if (!opened) throw new NotFoundException();
    return {
      token: opened.token,
      ref: opened.ref,
      expiresIn: TOKEN_EXPIRES_IN,
      width: opened.width,
      height: opened.height,
      once: opened.once,
      myReaction: opened.myReaction,
      place: opened.place,
      stickers: opened.stickers,
      altText: opened.altText,
    };
  }

  /**
   * `PUT /swipe/flashes/:id/reaction`: 409 and 403 of the entry first, then 400 for a kind that is
   * not one of the six, then the one 404 for everything else (not served or not in the list, a
   * block, a hide, an end, a report of theirs, the author's own Flash, an id that is not one).
   */
  async react(userId: string, id: string, body: unknown, now = new Date()): Promise<void> {
    const profile = await this.gate(userId, now);
    await this.needsName(profile, userId, id, now);
    const kind = (body as { kind?: unknown } | null | undefined)?.kind;
    if (typeof kind !== 'string' || !(REACTION_KINDS as readonly string[]).includes(kind)) {
      throw new BadRequestException('Unknown reaction');
    }
    if (!isUuid(id)) throw new NotFoundException();
    if (!(await this.views.react(userId, id, kind as ReactionKind))) throw new NotFoundException();
  }

  /** `DELETE /swipe/flashes/:id/reaction`: 204 always, no gate; a stranger's id deletes nothing. */
  async unreact(userId: string, id: string): Promise<void> {
    if (isUuid(id)) await this.views.unreact(userId, id);
  }

  /**
   * `GET /swipe/flashes/:id/file`: the author looks at their own Flash. Not a view: no token, no
   * `SwipeFlashView` row, no list entry, no `ackListed`, no count of the 60 opens an hour, nothing
   * spent (an `ONCE` Flash stays unspent for others), and it works every time while the Flash is
   * `LIVE` and in time. The entry gate applies (409, 403) as for every use of Flash; a username is
   * not needed. Everything else (not theirs, ended, hidden, held, removed, no file, a garbage id, a
   * `HEAD`) is the one empty 404. The file is read whole, and the Flash is checked again after the
   * bytes were read, so an end in between sends nothing.
   */
  async ownFile(userId: string, id: string, method: string, now = new Date()): Promise<Buffer> {
    await this.gate(userId, now);
    if (method.toUpperCase() === 'HEAD' || !isUuid(id)) throw new NotFoundException();
    const key = await this.views.ownLiveKey(userId, id, now);
    if (!key) throw new NotFoundException();
    const bytes = await this.storage.readAll(key);
    if (!bytes) {
      this.logger.warn('A Flash file could not be read');
      throw new NotFoundException();
    }
    if ((await this.views.ownLiveKey(userId, id, new Date())) !== key)
      throw new NotFoundException();
    return bytes;
  }

  /**
   * `GET /swipe/flash-files/:token`: the bytes of the file, once. Everything that can be checked
   * cheaply is checked first and nothing is spent by a refusal; the bytes are read before the
   * transaction (it holds a connection for as long as it lasts, never for a disk) and returned
   * after it has committed. A `HEAD` is a 404 that spends nothing.
   */
  async file(userId: string, token: string, method: string, at?: Date): Promise<Buffer> {
    if (method.toUpperCase() === 'HEAD' || !isTokenShaped(token)) throw new NotFoundException();
    const hash = hashToken(token);
    const head = await this.views.tokenHead(hash);
    if (!head || head.viewerId !== userId || !head.storageKey) throw new NotFoundException();
    const bytes = await this.storage.readAll(head.storageKey);
    if (!bytes) {
      // Missing or unreadable (EIO, EACCES): the one 404, and a line that names nothing.
      this.logger.warn('A Flash file could not be read');
      throw new NotFoundException();
    }
    if (!(await this.views.serve(userId, hash, head.storageKey, at))) throw new NotFoundException();
    return bytes;
  }
}
