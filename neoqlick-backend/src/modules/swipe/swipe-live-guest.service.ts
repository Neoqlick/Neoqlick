import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { sfuPermissions } from '../../common/sfu/sfu-grants.js';
import { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuTokenService } from '../../common/sfu/sfu-token.service.js';
import { publishingProblem } from './swipe-flash.service.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { LIVE_PUBLISHING } from './swipe-live.rules.js';
import {
  blockVictim,
  LIVE_GUEST_GONE_MS,
  LIVE_GUEST_REVOKE_CHECK_MS,
  permissionRepair,
  turnEnd,
  type GoFacts,
  type GuestCause,
  type GuestWhy,
} from './swipe-live-guest.rules.js';
import { SwipeLiveGuestRepository, type OpenGuest } from './swipe-live-guest.repository.js';
import { SwipeLiveSfuService, type SfuGuestHooks } from './swipe-live-sfu.service.js';

/** What the room hears from the stage; the stage service of the gateway turns it into messages. */
export type GuestEvent =
  /** The people on camera changed (or the stage opened or closed). */
  | { kind: 'changed'; streamId: string }
  | { kind: 'went-on'; streamId: string; userId: string; nickname: string }
  | {
      kind: 'turn-ended';
      streamId: string;
      userId: string;
      nickname: string;
      why: GuestWhy | null;
      line: boolean;
    }
  /** The person leaves the room (a block, a lost standing): their sockets close. */
  | { kind: 'remove'; streamId: string; userId: string; reason: 'blocked' | 'standing' };

export type GoResult =
  { ok: true; slot: number } | { refused: 'expired' | 'refused' } | { full: true };

const keyOf = (streamId: string, userId: string): string => `${streamId}:${userId}`;

/**
 * The stage of a Live on the SFU: viewers who go on camera next to the host (the case tables are in
 * `swipe-live-guest.rules.ts`). The database row is the truth: the SFU's permission follows it, and
 * the minute reconcile repairs whichever is wrong. Everything that takes a person off camera is the
 * one function `endTurn`.
 *
 * Nothing here limits how many people may be a guest or how often: the 3 places and the waits are
 * technical sizes (a phone's pictures, the host's screen, the machine).
 */
@Injectable()
export class SwipeLiveGuestService implements SfuGuestHooks, OnModuleDestroy {
  private readonly logger = new Logger(SwipeLiveGuestService.name);
  private listener: ((event: GuestEvent) => void) | null = null;
  /** The people on camera, by Live: dropped at every change (one process writes them all). */
  private readonly cache = new Map<string, OpenGuest[]>();
  /** The 30 seconds a guest whose media is gone keeps the place, by Live and person. */
  private readonly absent = new Map<string, NodeJS.Timeout>();
  private readonly checks = new Set<NodeJS.Timeout>();

  constructor(
    private readonly repository: SwipeLiveGuestRepository,
    private readonly live: SwipeLiveRepository,
    private readonly rooms: SfuRoomsService,
    private readonly tokens: SfuTokenService,
    private readonly capacity: SfuCapacityService,
    private readonly sfu: SwipeLiveSfuService,
  ) {
    sfu.registerGuests(this);
  }

  onModuleDestroy(): void {
    for (const timer of [...this.absent.values(), ...this.checks]) clearTimeout(timer);
    this.absent.clear();
    this.checks.clear();
  }

  /** The stage service of the gateway listens (one listener). */
  onEvent(listener: (event: GuestEvent) => void): void {
    this.listener = listener;
  }

  private emit(event: GuestEvent): void {
    try {
      this.listener?.(event);
    } catch (error) {
      this.logger.error(`A stage event was not delivered: ${String(error)}`);
    }
  }

  private identityOf(streamId: string, userId: string): string {
    return this.tokens.identity('v', streamId, userId);
  }

  // ---- Reading -------------------------------------------------------------------------------------

  /** The people on camera now, read from the database (the reconcile and the host's token). */
  open(streamId: string): Promise<OpenGuest[]> {
    return this.repository.open(streamId);
  }

  /** The same for the room: kept until the next change. */
  async current(streamId: string): Promise<OpenGuest[]> {
    const cached = this.cache.get(streamId);
    if (cached) return cached;
    const fresh = await this.repository.open(streamId);
    this.cache.set(streamId, fresh);
    return fresh;
  }

  /** Whether somebody has a block with a person on camera (a ticket, or a token made before the block). */
  async blockedWithGuest(streamId: string, userId: string): Promise<boolean> {
    const guests = (await this.repository.open(streamId)).filter(
      (guest) => guest.userId !== userId,
    );
    if (guests.length === 0) return false;
    const blocked = await this.live.blockedAmong(
      userId,
      guests.map((guest) => guest.userId),
    );
    return blocked.size > 0;
  }

  /** The person's own turns, for the export. */
  turnsOf(userId: string) {
    return this.repository.turnsOf(userId);
  }

  // ---- Going on ------------------------------------------------------------------------------------

  /**
   * "Go live". The checks and the promotion are one transaction (`SwipeLiveGuestRepository.promote`);
   * after its commit the SFU is told (the guest's permission, the host's `canSubscribe`), and when it
   * refuses the turn is closed with cause `refused` and the seat is given back (G10).
   */
  async go(
    input: {
      streamId: string;
      userId: string;
      offer: GoFacts['offer'];
      roomUserIds: readonly string[];
    },
    now = new Date(),
  ): Promise<GoResult> {
    const { streamId, userId } = input;
    let identity: string;
    try {
      this.sfu.assertAvailable();
      identity = this.identityOf(streamId, userId);
    } catch {
      return { refused: 'refused' };
    }
    const promoted = await this.repository.promote(
      { ...input, now },
      (state, at) => publishingProblem(state, at, LIVE_PUBLISHING) === null,
      async (db) =>
        (await this.capacity.changeKind(streamId, identity, 'LIVE_PUBLISHER', {
          createIfMissing: true,
          db,
          now,
        })) !== 'full',
    );
    if (!('ok' in promoted)) return promoted;
    this.cache.delete(streamId);

    // A block made while the transaction ran is not in what it read, and its event may have found no
    // row yet: read the blocks once more now that the row is there.
    const others = new Set<string>([
      ...input.roomUserIds,
      ...(await this.repository.connectedUserIds(streamId)),
      ...(await this.repository.open(streamId)).map((guest) => guest.userId),
      promoted.hostId,
    ]);
    others.delete(userId);
    const blocked = await this.live.blockedAmong(userId, [...others]);
    if (blocked.size > 0) {
      await this.endTurn(streamId, userId, 'refused', now);
      return { refused: 'refused' };
    }

    const gave = await this.rooms.updateParticipant(streamId, identity, {
      permission: sfuPermissions.liveGuest(),
      name: promoted.nickname,
      metadata: String(promoted.slot),
    });
    if (!gave) {
      await this.endTurn(streamId, userId, 'refused', now);
      return { refused: 'refused' };
    }
    // The host hears the guests from the first one on, and keeps doing so. A host who is away is not
    // in the room to update: their next token has the permission (`hostAccess`), and the reconcile
    // sets it for one who is there without it.
    const hostIdentity =
      promoted.hostIdentity ?? this.sfu.hostIdentityOf(streamId, promoted.hostId);
    await this.rooms.updateParticipant(streamId, hostIdentity, {
      permission: sfuPermissions.liveHostWithGuests(),
      name: promoted.hostNickname,
      metadata: '',
    });
    this.emit({ kind: 'went-on', streamId, userId, nickname: promoted.nickname });
    this.emit({ kind: 'changed', streamId });
    return { ok: true, slot: promoted.slot };
  }

  // ---- Ending a turn -------------------------------------------------------------------------------

  /**
   * The one function that takes a person off camera (back to watching, off camera, a block, a lost
   * standing, a kick, the wait of 30 seconds, a failed permission): the row is closed with its cause
   * and the seat and the role change in the same transaction, and only the caller that closed the row
   * goes on to the SFU and the room. False when there was no open turn (somebody did it first).
   * (The Live's own end closes the rows in its transaction instead: `closeGuestsForEnd`.)
   */
  endTurn(streamId: string, userId: string, cause: GuestCause, now = new Date()): Promise<boolean> {
    return this.close(streamId, userId, cause, now, false);
  }

  /**
   * The host's "Off camera": the turn is named by its row, so it is that turn that ends and nobody
   * else's, also when the guest has no chat socket and when the place was taken by somebody else.
   */
  async endTurnById(
    streamId: string,
    turnId: string,
    cause: GuestCause,
    now = new Date(),
  ): Promise<boolean> {
    const guest = (await this.current(streamId)).find((open) => open.id === turnId);
    if (!guest) return false;
    return this.close(streamId, guest.userId, cause, now, false, turnId);
  }

  private async close(
    streamId: string,
    userId: string,
    cause: GuestCause,
    now: Date,
    onlyIfAbsent: boolean,
    turnId?: string,
  ): Promise<boolean> {
    const plan = turnEnd(cause);
    const identity = this.identityOf(streamId, userId);
    const closed = await this.repository.closeTurn(
      { streamId, userId, cause, now, onlyIfAbsent, turnId },
      async (db) => {
        if (plan.seat === 'viewer') {
          await this.capacity.changeKind(streamId, identity, 'LIVE_VIEWER', {
            createIfMissing: false,
            db,
            now,
          });
        } else {
          await this.capacity.release(streamId, identity, now, db);
        }
      },
    );
    if (!closed.closed) return false;
    this.clearAbsent(streamId, userId);
    this.cache.delete(streamId);

    if (plan.sfu === 'demote') {
      await this.rooms.updateParticipant(streamId, identity, {
        permission: sfuPermissions.liveViewer(),
        name: '',
        metadata: '',
      });
      this.checkUnpublished(streamId, userId, identity);
    } else if (plan.sfu === 'remove') {
      await this.rooms.removeParticipant(streamId, identity, now);
    }
    this.emit({
      kind: 'turn-ended',
      streamId,
      userId,
      nickname: closed.nickname,
      why: plan.why,
      line: plan.line,
    });
    if (cause === 'blocked' || cause === 'standing') {
      this.emit({ kind: 'remove', streamId, userId, reason: cause });
    }
    this.emit({ kind: 'changed', streamId });
    return true;
  }

  /**
   * What revoking `canPublish` does to tracks already published is not known (an open verification):
   * a few seconds later, a person who is not a guest again and still publishes is removed, and their
   * page rejoins as a viewer with a new ticket.
   */
  private checkUnpublished(streamId: string, userId: string, identity: string): void {
    const timer = setTimeout(() => {
      this.checks.delete(timer);
      void this.removeIfStillPublishing(streamId, userId, identity).catch((error: unknown) => {
        this.logger.warn(`Check after a demotion failed: ${String(error)}`);
      });
    }, LIVE_GUEST_REVOKE_CHECK_MS);
    timer.unref();
    this.checks.add(timer);
  }

  private async removeIfStillPublishing(
    streamId: string,
    userId: string,
    identity: string,
  ): Promise<void> {
    // On camera again meanwhile: the tracks are theirs to keep.
    if (await this.repository.openOf(streamId, userId)) return;
    const participants = await this.rooms.listParticipants(streamId);
    const mine = participants.find((participant) => participant.identity === identity);
    if (mine && mine.tracks.length > 0) await this.rooms.removeParticipant(streamId, identity);
  }

  // ---- The reasons a turn ends --------------------------------------------------------------------

  /** A block was made: who leaves the Live (table B1 to B4). */
  async onBlock(blockerId: string, blockedId: string): Promise<void> {
    for (const stream of await this.repository.streamsWhereOnCamera([blockerId, blockedId])) {
      const victim = blockVictim({
        hostId: stream.hostId,
        blockerId,
        blockedId,
        guestIds: new Set(stream.guestIds),
      });
      if (!victim) continue;
      if (victim.wasGuest) {
        await this.endTurn(stream.streamId, victim.userId, 'blocked');
      } else {
        await this.sfu.expelFromStream(stream.streamId, victim.userId);
        this.emit({
          kind: 'remove',
          streamId: stream.streamId,
          userId: victim.userId,
          reason: 'blocked',
        });
      }
    }
  }

  /** A person out of standing: their turns end, and they leave every room. */
  async onStanding(userId: string): Promise<void> {
    for (const stream of await this.repository.streamsWhereOnCamera([userId])) {
      await this.endTurn(stream.streamId, userId, 'standing');
    }
  }

  /** The host removed a person from the Live. */
  async onKick(streamId: string, userId: string): Promise<void> {
    await this.endTurn(streamId, userId, 'removed');
  }

  /** The Live ended: the rows were closed with it; the clocks and the memory go. */
  forget(streamId: string): void {
    for (const [key, timer] of this.absent) {
      if (key.startsWith(`${streamId}:`)) {
        clearTimeout(timer);
        this.absent.delete(key);
      }
    }
    this.cache.delete(streamId);
  }

  // ---- Tickets -------------------------------------------------------------------------------------

  /**
   * Before a viewer's ticket for the SFU: a person on camera who asks with `stage` is recovering their
   * media, so the token is the guest's and the turn goes on; any other ticket of theirs (a page closed
   * and loaded again, another tab) ends the turn first, cause `gone`, and the token is the viewer's.
   */
  async beforeTicket(
    streamId: string,
    userId: string,
    stage: boolean,
  ): Promise<{ name: string; slot: number } | null> {
    const mine = await this.repository.openOf(streamId, userId);
    if (!mine) return null;
    if (stage) return { name: mine.nickname, slot: mine.slot };
    await this.endTurn(streamId, userId, 'gone');
    return null;
  }

  // ---- What the SFU tells (the hooks of `SwipeLiveSfuService`) ----------------------------------------

  mediaJoined(streamId: string, userId: string): void {
    this.clearAbsent(streamId, userId);
  }

  mediaLeft(streamId: string, userId: string, _now: Date): void {
    this.startAbsent(streamId, userId);
  }

  async roomLost(streamId: string, _now: Date): Promise<void> {
    for (const guest of await this.repository.open(streamId))
      this.startAbsent(streamId, guest.userId);
  }

  private startAbsent(streamId: string, userId: string): void {
    const key = keyOf(streamId, userId);
    if (this.absent.has(key)) return;
    const timer = setTimeout(() => {
      this.absent.delete(key);
      this.close(streamId, userId, 'gone', new Date(), true).catch((error: unknown) => {
        this.logger.error(`A guest's turn did not end after 30 seconds: ${String(error)}`);
      });
    }, LIVE_GUEST_GONE_MS);
    timer.unref();
    this.absent.set(key, timer);
  }

  private clearAbsent(streamId: string, userId: string): void {
    const key = keyOf(streamId, userId);
    const timer = this.absent.get(key);
    if (!timer) return;
    clearTimeout(timer);
    this.absent.delete(key);
  }

  /**
   * The minute reconcile, from what the SFU lists for the Live: a participant who can publish and has
   * no open guest row is demoted (and removed if it still publishes); an open row whose participant
   * cannot publish is repaired; a guest's seat takes the guest's kind; and a guest who is not in the
   * room starts the wait of 30 seconds (an API restart lost its timer), which ends the turn `gone`.
   * The database is the truth in both directions.
   */
  async reconcile(input: Parameters<SfuGuestHooks['reconcile']>[0]): Promise<void> {
    const { streamId, now } = input;
    const open = await this.repository.open(streamId);
    const byIdentity = new Map<string, OpenGuest>();
    for (const guest of open) {
      const identity = input.identityOf(guest.userId);
      if (identity) byIdentity.set(identity, guest);
    }
    const present = new Set(input.participants.map((participant) => participant.identity));

    for (const participant of input.participants) {
      const guest = byIdentity.get(participant.identity);
      const repair = permissionRepair({
        canPublish: participant.canPublish,
        guest: guest !== undefined,
      });
      if (repair === 'demote') {
        await this.rooms.updateParticipant(streamId, participant.identity, {
          permission: sfuPermissions.liveViewer(),
          name: '',
          metadata: '',
        });
        if (participant.tracks > 0) {
          await this.rooms.removeParticipant(streamId, participant.identity, now);
        }
      } else if (repair === 'repair' && guest) {
        await this.rooms.updateParticipant(streamId, participant.identity, {
          permission: sfuPermissions.liveGuest(),
          name: guest.nickname,
          metadata: String(guest.slot),
        });
      }
      if (guest) {
        const seat = await this.capacity.changeKind(
          streamId,
          participant.identity,
          'LIVE_PUBLISHER',
          {
            createIfMissing: false,
            now,
          },
        );
        // The seat cannot be the guest's: the person goes back to watching.
        if (seat === 'full') await this.endTurn(streamId, guest.userId, 'refused', now);
      }
    }

    for (const guest of open) {
      const identity = input.identityOf(guest.userId);
      if (identity && present.has(identity)) this.clearAbsent(streamId, guest.userId);
      else this.startAbsent(streamId, guest.userId);
    }
  }
}
