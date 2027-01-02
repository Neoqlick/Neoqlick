import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  PARTICIPANT_KIND_EGRESS,
  roomCreatedAt,
  type SfuEvent,
} from '../../common/sfu/sfu-event.js';
import { sfuPermissions } from '../../common/sfu/sfu-grants.js';
import { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuTokenService, type SfuAccess } from '../../common/sfu/sfu-token.service.js';
import { SfuWebhookService } from '../../common/sfu/sfu-webhook.service.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SfuSeatKind, SwipeLiveSfuPhase } from '../../generated/prisma/client.js';
import { seatKindOf, type GuestCause } from './swipe-live-guest.rules.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import { SwipeLiveSfuRepository, type ActiveSfuStream } from './swipe-live-sfu.repository.js';
import {
  decideSfuEvent,
  type SfuDecision,
  isSfuRoomName,
  SFU_ATTENDANCE_KEEP_MS,
  SFU_EVENT_KEEP_MS,
  SFU_SEAT_HOLD_MS,
  SFU_PHASE_GRACE_MS,
  SFU_SILENCE_MS,
  sfuTimeout,
} from './swipe-live-sfu.rules.js';

/** Ends the Live only if it is still in `guard.phase` since before `guard.before` (one conditional write). */
type Ender = (
  streamId: string,
  reason: 'host-never-connected' | 'host-left',
  guard: { phase: SwipeLiveSfuPhase; before: Date },
) => Promise<unknown>;

/**
 * What the stage of a Live (`SwipeLiveGuestService`) lends to the SFU's own work: the webhook and the
 * minute reconcile ask it, so the guests are never taken for viewers there. Registered once at boot,
 * as the ender is; without it every person who is not the host is a viewer.
 */
export interface SfuGuestHooks {
  /** The people on camera now: the database's truth. */
  open(streamId: string): Promise<{ userId: string }[]>;
  /** A guest's media session joined: the turn's wait of 30 seconds stops. */
  mediaJoined(streamId: string, userId: string): void;
  /** A guest's media session left, and no newer one replaced it: the wait of 30 seconds starts. */
  mediaLeft(streamId: string, userId: string, now: Date): void;
  /** The room finished or was lost: no guest's media is there; the wait starts for each. */
  roomLost(streamId: string, now: Date): Promise<void>;
  /** A person with a block with a guest on camera does not stay in the room. */
  blockedWithGuest(streamId: string, userId: string): Promise<boolean>;
  /** Ends a turn (see the one function in the stage); false when there was none. */
  endTurn(streamId: string, userId: string, cause: GuestCause, now?: Date): Promise<boolean>;
  /** Whether the person has an open turn now (read from the database). */
  hasOpenTurn(streamId: string, userId: string): Promise<boolean>;
  /** The host's session joined: with guests on camera it must be able to subscribe (a token from before). */
  hostJoined(streamId: string): Promise<void>;
  /** The minute reconcile: permissions, seats and the wait of 30 seconds, from what the SFU lists. */
  reconcile(input: {
    streamId: string;
    hostIdentity: string | null;
    /** The host in the room, and whether it can subscribe. */
    host: { identity: string; canSubscribe: boolean } | null;
    participants: { identity: string; canPublish: boolean; tracks: number }[];
    identityOf: (userId: string) => string | undefined;
    now: Date;
  }): Promise<void>;
}

const unavailable = () =>
  new ServiceUnavailableException({
    detail: 'Live is not available right now',
    code: 'LIVE_UNAVAILABLE',
  });

/** Live's share of the SFU's budget is taken: the server's size, not a limit of the Live. */
const busy = () =>
  new ServiceUnavailableException({
    detail: 'Live is busy, try again in a moment',
    code: 'LIVE_CAPACITY',
  });

/** Until when a seat of someone who is in the room now counts, unless it is renewed or released. */
const seatHeldUntil = (now: Date) => new Date(now.getTime() + SFU_SEAT_HOLD_MS);

/**
 * Swipe Live on the SFU: rooms, tokens, the webhook, kicks and the reconcile (the case
 * table is in `swipe-live-sfu.rules.ts`). It never ends a Live itself: it asks
 * the owner of the Live's lifecycle (`SwipeLiveService`) through the registered `ender`.
 */
@Injectable()
export class SwipeLiveSfuService {
  private readonly logger = new Logger(SwipeLiveSfuService.name);
  private ender: Ender | null = null;
  private onAir: ((streamId: string, now: Date) => Promise<void>) | null = null;
  private guests: SfuGuestHooks | null = null;
  private syncRecording: ((streamId: string) => Promise<void>) | null = null;
  /** The first reconcile, of those in a row until now, that the SFU did not answer. */
  private silentSince: Date | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly repository: SwipeLiveSfuRepository,
    private readonly live: SwipeLiveRepository,
    private readonly rooms: SfuRoomsService,
    private readonly tokens: SfuTokenService,
    private readonly capacity: SfuCapacityService,
    webhook: SfuWebhookService,
  ) {
    // Bare Live ids are this feature's rooms; the shared webhook verifies and dispatches.
    webhook.register('LIVE', (event, now) => this.handleEvent(event, now));
  }

  registerEnder(ender: Ender): void {
    this.ender = ender;
  }

  /** The recordings' one function, called after every event that can change what is recorded. */
  registerRecordingSync(sync: (streamId: string) => Promise<void>): void {
    this.syncRecording = sync;
  }

  registerGuests(guests: SfuGuestHooks): void {
    this.guests = guests;
  }

  /** Who is told that a Live's host is on air (the start notification); it never rejects. */
  registerOnAir(onAir: (streamId: string, now: Date) => Promise<void>): void {
    this.onAir = onAir;
  }

  /** The host's track is on air and the Live just became real (`go`): the announcement is claimed now. */
  announceOnAir(streamId: string, now: Date): void {
    this.announce(streamId, now);
  }

  /** In the background, after the write that put the host on air has committed. */
  private announce(streamId: string, now: Date): void {
    void this.onAir?.(streamId, now).catch((error) => {
      this.logger.error(`The start of Live ${streamId} was not announced: ${String(error)}`);
    });
  }

  /** The SFU's address and keys, or the 503 of a Live that cannot be on it (K1). */
  private requireSfu() {
    const cfg = this.config.livekit;
    if (!cfg || !this.rooms.available || !this.config.sfuIdentityKey) throw unavailable();
    return { cfg, rooms: this.rooms };
  }

  /** Whether the Live is a row on the SFU (has `sfuRoom`). */
  isSfu(streamId: string): Promise<boolean> {
    return this.repository.isSfu(streamId);
  }

  assertAvailable(): void {
    this.requireSfu();
  }

  // ---- Rooms -------------------------------------------------------------------------------------

  /** Makes the room (idempotent) and stores its `sid`. Any SFU failure is a 503 (K2). */
  async ensureRoom(streamId: string): Promise<void> {
    const { rooms } = this.requireSfu();
    try {
      const room = await rooms.createRoom({
        name: streamId,
        emptyTimeout: 60,
        departureTimeout: 30,
        // Never reached by a Live alone (it has 60% of the budget): the budget is the ceiling.
        maxParticipants: this.config.sfuBudgetUnits,
      });
      await this.repository.syncRoom(
        streamId,
        { sid: room.sid, createdAt: roomCreatedAt(room) },
        null,
        null,
      );
    } catch (error) {
      this.logger.error(`SFU could not create room ${streamId}: ${String(error)}`);
      throw unavailable();
    }
  }

  /** K14: the host's seat, before they go on air. A refusal is a 503 `LIVE_CAPACITY`. */
  async reserveHost(streamId: string, hostId: string, now = new Date()): Promise<void> {
    this.requireSfu();
    const identity = this.tokens.identity('h', streamId, hostId);
    if (!(await this.capacity.reserve(streamId, identity, 'LIVE_PUBLISHER', now))) throw busy();
  }

  /**
   * K11: a Live ended, whatever the cause: its seats are free and its room goes (a no-op for a mesh
   * Live or no room). A deleted practice has no row left to ask, so whoever deleted it says so
   * (`known.sfu`): the room is closed without looking the row up.
   */
  async closeRoom(streamId: string, known?: { sfu: true }): Promise<void> {
    try {
      await this.capacity.releaseRoom(streamId);
    } catch (error) {
      this.logger.warn(`Seats of Live ${streamId} not released: ${String(error)}`);
    }
    if (!this.rooms.available) return;
    try {
      if (!known && !(await this.repository.isSfu(streamId))) return;
    } catch (error) {
      this.logger.warn(`Could not look up Live ${streamId} to close its room: ${String(error)}`);
      return;
    }
    await this.rooms.deleteRoom(streamId);
  }

  // ---- Tokens ------------------------------------------------------------------------------------

  private token(
    identity: string,
    room: string,
    grant: 'liveHost' | 'liveHostWithGuests' | 'liveViewer' | 'liveGuest',
    name?: string,
    metadata?: string,
  ): Promise<SfuAccess> {
    this.requireSfu();
    return this.tokens.mint({
      identity,
      room,
      grant,
      ...(name ? { name } : {}),
      ...(metadata ? { metadata } : {}),
    });
  }

  /**
   * K4: the host's token. The room is ensured (it is recreated after a finish: the host has the
   * grace to be back) and the seat is the host's own. The identity is the same every time: a second
   * tab, or a reconnect before the old session timed out, replaces the first session in the room.
   */
  async hostAccess(
    streamId: string,
    hostId: string,
    nickname: string,
    now = new Date(),
  ): Promise<SfuAccess> {
    this.requireSfu();
    // A Live that ended (or was never ours) gets no room made for it.
    if (!(await this.repository.activeSfuStream(streamId))) {
      throw new NotFoundException('Live stream not found');
    }
    await this.ensureRoom(streamId);
    await this.reserveHost(streamId, hostId, now);
    const identity = this.tokens.identity('h', streamId, hostId);
    const previous = await this.repository.claimHostIdentity(streamId, identity);
    if (previous === false) {
      await this.capacity.release(streamId, identity, now);
      throw new NotFoundException('Live stream not found');
    }
    if (previous) await this.rooms.removeParticipant(streamId, previous, now);
    // The host hears the guests, and a host who comes back to a Live with guests still does.
    const withGuests = ((await this.guests?.open(streamId)) ?? []).length > 0;
    return this.token(identity, streamId, withGuests ? 'liveHostWithGuests' : 'liveHost', nickname);
  }

  /** K5 to K8: a viewer's token. Visibility is the caller's; kicks and capacity are decided here. */
  async viewerAccess(streamId: string, userId: string, now = new Date()): Promise<SfuAccess> {
    return (await this.viewerAdmission(streamId, userId, now)).access;
  }

  /** Whether the person's identity is the Live's host's own (the stage never takes the host's seat). */
  hostIdentityOf(streamId: string, hostId: string): string {
    return this.tokens.identity('h', streamId, hostId);
  }

  /**
   * The viewer's token and whether this is the person's first admission to the Live (the attendance
   * row is created now): the room announces a join only then, never for a reconnection or a return.
   */
  async viewerAdmission(
    streamId: string,
    userId: string,
    now = new Date(),
    /** A guest recovering its place on camera: the guest's grant and seat, with its tile's name and slot. */
    stage?: { name: string; slot: number },
  ): Promise<{ access: SfuAccess; firstJoin: boolean }> {
    this.requireSfu();
    const identity = this.tokens.identity('v', streamId, userId);
    const kind: SfuSeatKind = seatKindOf(stage !== undefined);
    const admitted = await this.repository.admitViewer(
      { streamId, userId, identity, now },
      {
        release: (room, old, db) => this.capacity.release(room, old, now, db),
        reserve: (db) => this.capacity.reserveAll(streamId, [identity], kind, now, { db }),
      },
    );
    if ('gone' in admitted) throw new NotFoundException('Live stream not found');
    if ('kicked' in admitted)
      throw new ForbiddenException('You were removed from this Live stream');
    if ('full' in admitted) throw busy();
    for (const old of admitted.previous)
      await this.rooms.removeParticipant(old.streamId, old.identity, now);
    return {
      access: stage
        ? await this.token(identity, streamId, 'liveGuest', stage.name, String(stage.slot))
        : await this.token(identity, streamId, 'liveViewer'),
      firstJoin: admitted.firstJoin === true,
    };
  }

  /** Whether the person was removed from this Live (a durable kick; K5). */
  wasKicked(streamId: string, userId: string): Promise<boolean> {
    return this.repository.wasKicked(streamId, userId);
  }

  /** Which of these Lives removed the person (durable kicks), in one read. */
  kickedAmong(userId: string, streamIds: string[]): Promise<Set<string>> {
    return this.repository.kickedAmong(userId, streamIds);
  }

  /** Whether the person is known to have been in this Live (for the reports). */
  attended(streamId: string, userId: string): Promise<boolean> {
    return this.repository.attended(streamId, userId);
  }

  // ---- Moderation --------------------------------------------------------------------------------

  /**
   * K9: the host removes a viewer: no new token, the seat is free and the participant is removed.
   * LiveKit 1.13.11 ignores `revokeTokenTs`: a token issued before is stopped when it joins again by
   * the attendance row's `kickedAt` (W12), which lasts as long as the Live and so stands for the
   * revocation row the calls need.
   */
  async kick(streamId: string, userId: string, now = new Date()): Promise<void> {
    const identity = await this.repository.kick(streamId, userId, now);
    if (!identity) return;
    await this.rooms.removeParticipant(streamId, identity, now);
    await this.capacity.release(streamId, identity, now);
  }

  // ---- Moderators ----------------------------------------------------------------------------------

  moderatorsOf(streamId: string): Promise<string[]> {
    return this.repository.moderatorsOf(streamId);
  }

  nameModerator(streamId: string, userId: string, now = new Date()): Promise<boolean> {
    return this.repository.nameModerator(streamId, userId, now);
  }

  unnameModerator(streamId: string, userId: string): Promise<void> {
    return this.repository.unnameModerator(streamId, userId);
  }

  /** K10: a block between the host and a person takes the person out of the host's rooms. */
  async onBlock(a: string, b: string): Promise<void> {
    for (const [hostId, userId] of [
      [a, b],
      [b, a],
    ] as const) {
      await bothOf(this.repository.clearModeratorsWithHost(hostId, userId), async () => {
        for (const row of await this.repository.attendanceWithHost(hostId, userId)) {
          await this.expel(row);
        }
      });
    }
  }

  /** K10: a person out of standing leaves every room they are in. */
  async removeUser(userId: string): Promise<void> {
    await bothOf(this.repository.clearModeratorsOfUser(userId), async () => {
      for (const row of await this.repository.attendanceOfUser(userId)) {
        await this.expel(row);
      }
    });
  }

  /** A person leaves one Live's room (a block with someone on camera): participant removed, seat free. */
  async expelFromStream(streamId: string, userId: string): Promise<void> {
    for (const row of await this.repository.attendanceOfUser(userId)) {
      if (row.streamId === streamId) await this.expel(row);
    }
  }

  private async expel(row: { streamId: string; identity: string }): Promise<void> {
    await this.rooms.removeParticipant(row.streamId, row.identity);
    await this.capacity.release(row.streamId, row.identity);
  }

  // ---- Webhook -----------------------------------------------------------------------------------

  /**
   * An event of a Live's room, already verified by the shared webhook (`POST
   * /v1/internal/livekit/webhook`), applied once (table W1 to W24).
   */
  async handleEvent(event: SfuEvent, now = new Date()): Promise<void> {
    const owner =
      event.identity && (event.kind === 'participant_joined' || event.kind === 'participant_left')
        ? await this.repository.identityOwner(event.room, event.identity)
        : null;
    // Only a join is judged; a leave needs the owner for a guest's wait (the stage is told).
    const allowed =
      owner && event.kind === 'participant_joined'
        ? await this.mayStay(owner.userId, owner.hostId, event.room, now)
        : false;

    const result = await this.repository.applyEvent(event, now, (stream, attendance) =>
      decideSfuEvent(stream, attendance, allowed, event),
    );
    if (result.duplicate) return;
    const { decision } = result;
    if (!decision.ignored) await this.syncSeat(event, decision, owner, now);
    if (!decision.ignored) await this.tellGuests(event, decision, owner?.userId ?? null, now);
    if (!decision.ignored && decision.stray) await this.removeStray(event, owner, now);
    // Only a published track of the host is on air; a repeat of the event is a duplicate above, and
    // a return from `HOST_AWAY` finds the claim taken.
    if (!decision.ignored && decision.hostTrack) this.announce(event.room, now);
    // The recording follows the host's session and the recorder (W31 to W33); it never throws.
    if (decision.syncRecording && !decision.removeIdentity) void this.syncRecording?.(event.room);
    if (decision.removeIdentity && event.identity) {
      await this.rooms.removeParticipant(event.room, event.identity, now);
    }
    if (decision.deleteRoom) await this.rooms.deleteRoom(event.room);
  }

  /**
   * The seat follows the person: confirmed when they join (W8, W9, W14), free when a viewer leaves
   * (W17) or the room finishes (W22). A host who leaves keeps theirs for the grace: it goes with
   * the Live. A viewer who joins with a token whose seat was given back takes one again, or is
   * removed when there is none.
   */
  private async syncSeat(
    event: SfuEvent,
    decision: SfuDecision,
    owner: { userId: string; role: string } | null,
    now: Date,
  ): Promise<void> {
    if (decision.disconnectAll) {
      // A guest's turn goes on for its wait of 30 seconds, but nobody is in a finished room: the
      // seats are free, and a guest who comes back asks for one again (the ticket's `stage`).
      await this.capacity.releaseRoom(event.room, now);
      return;
    }
    const { identity } = event;
    // The recorder holds no seat: it is not a viewer, a guest or a stranger (W31).
    if (!identity || decision.removeIdentity || decision.recorder) return;
    if (event.kind === 'participant_joined') {
      const guest = owner?.role === 'GUEST';
      const kind = owner ? seatKindOf(guest) : 'LIVE_PUBLISHER';
      if (await this.capacity.reserve(event.room, identity, kind, now)) {
        await this.capacity.confirmJoined(event.room, identity, seatHeldUntil(now), now);
      } else if (guest) {
        // The turn cannot be kept: the person goes back to watching, in the room they are in.
        await this.guests?.endTurn(event.room, owner!.userId, 'refused', now);
      } else if (owner) {
        await this.rooms.removeParticipant(event.room, identity, now);
      }
    } else if (decision.attendance?.connected === false && decision.guestMedia !== 'left') {
      // A guest's place is held for the wait of 30 seconds; whoever else leaves frees theirs.
      await this.capacity.release(event.room, identity, now);
    }
  }

  /**
   * Nobody publishes without an open turn: whoever publishes, or joins able to, and is no guest has
   * their turn read again (the row, not the event's view), and with none they are demoted and taken
   * out. This covers a guest token used after "Off camera", also one that LiveKit renews for the
   * client, and a turn that closed between the ticket's check and its token.
   */
  private async removeStray(
    event: SfuEvent,
    owner: { userId: string } | null,
    now: Date,
  ): Promise<void> {
    const identity = event.identity;
    if (!identity) return;
    try {
      const person = owner ?? (await this.repository.identityOwner(event.room, identity));
      if (person && (await this.guests?.hasOpenTurn(event.room, person.userId))) return;
      await this.rooms.updateParticipant(event.room, identity, {
        permission: sfuPermissions.liveViewer(),
        name: '',
        metadata: '',
      });
      await this.rooms.removeParticipant(event.room, identity, now);
    } catch (error) {
      this.logger.warn(`A stray publisher in Live ${event.room} was not removed: ${String(error)}`);
    }
  }

  /** A guest's media joined or left, or the room finished: the stage's clock of 30 seconds. */
  private async tellGuests(
    event: SfuEvent,
    decision: SfuDecision,
    userId: string | null,
    now: Date,
  ): Promise<void> {
    if (!this.guests) return;
    try {
      if (decision.hostJoined) await this.guests.hostJoined(event.room);
      else if (decision.disconnectAll) await this.guests.roomLost(event.room, now);
      else if (userId && decision.guestMedia === 'joined')
        this.guests.mediaJoined(event.room, userId);
      else if (userId && decision.guestMedia === 'left')
        this.guests.mediaLeft(event.room, userId, now);
    } catch (error) {
      this.logger.warn(`Guests of Live ${event.room} not told of an event: ${String(error)}`);
    }
  }

  /** Standing and blocks: whether this person may be in this host's Live now. */
  private async mayStay(
    userId: string,
    hostId: string,
    streamId: string,
    now: Date,
  ): Promise<boolean> {
    const people = await this.live.allowedViewers([userId], now);
    if (!people.has(userId)) return false;
    if (await this.live.isBlockedBetween(userId, hostId)) return false;
    // A block with somebody on camera: the viewer does not come in (a token made before it).
    return !(await this.guests?.blockedWithGuest(streamId, userId));
  }

  // ---- Sweep and reconcile -----------------------------------------------------------------------

  /** For how long (ms) the SFU has not answered; 0 when it does. */
  silentFor(now: Date): number {
    return this.silentSince ? now.getTime() - this.silentSince.getTime() : 0;
  }

  /**
   * The minute job and the boot: makes the database agree with the SFU (K12, K13), removes what must
   * not be there (kicked, unknown, no longer allowed), applies the host's grace (T1, T2) and prunes.
   * It repeats whatever a lost webhook or a failed removal left undone.
   */
  async reconcile(now = new Date()): Promise<void> {
    // The database's own housekeeping does not depend on the SFU being up.
    try {
      await this.repository.cleanup(
        new Date(now.getTime() - SFU_ATTENDANCE_KEEP_MS),
        new Date(now.getTime() - SFU_EVENT_KEEP_MS),
      );
      await this.capacity.prune(now);
    } catch (error) {
      this.logger.warn(`SFU housekeeping failed: ${String(error)}`);
    }
    try {
      await this.releaseEnded(now);
    } catch (error) {
      this.logger.warn(`Seats of ended Lives not released: ${String(error)}`);
    }
    const rooms = this.rooms;
    if (!rooms.available) return;
    let listed;
    try {
      listed = await rooms.listRooms();
    } catch (error) {
      this.logger.warn(`SFU rooms could not be listed: ${String(error)}`);
      this.silentSince ??= now;
      return;
    }
    this.silentSince = null;
    const byName = new Map(listed.map((room) => [room.name, room]));
    const active = await this.repository.activeSfuStreams();
    const activeIds = new Set(active.map((row) => row.id));

    for (const row of active) {
      try {
        const room = byName.get(row.id);
        const seen = room
          ? await this.reconcileRoom(rooms, row, room, now)
          : { changed: await this.markAway(row, now), row };
        // A phase that changed this round starts its grace now: only an unchanged one can be over.
        const end = seen.changed ? null : sfuTimeout(seen.row, now);
        // The write itself checks the phase again: a host who published since the read keeps the Live.
        if (end && this.ender && seen.row.phase) {
          await this.ender(row.id, end, {
            phase: seen.row.phase,
            before: new Date(now.getTime() - SFU_PHASE_GRACE_MS),
          });
        }
      } catch (error) {
        this.logger.warn(`SFU reconcile of Live ${row.id} failed: ${String(error)}`);
        await this.endUnchecked(row, now);
      }
    }

    // K13: a room of ours without a Live on air behind it.
    for (const room of listed) {
      if (isSfuRoomName(room.name) && !activeIds.has(room.name)) {
        await this.rooms.deleteRoom(room.name);
      }
    }
  }

  /**
   * K16: seats of a Live that is over (its release failed, or a join was still being written when it
   * ended) would count for hours. The seats are read first and the Lives after: a Live, or a
   * practice, is written before its first seat, so a room that is not open then never will be.
   */
  private async releaseEnded(now: Date): Promise<void> {
    const rooms = await this.capacity.roomsHeld(['LIVE_VIEWER', 'LIVE_PUBLISHER'], now);
    const held = rooms.filter(isSfuRoomName);
    if (held.length === 0) return;
    const open = await this.repository.openAmong(held);
    for (const room of held) {
      if (!open.has(room)) await this.capacity.releaseRoom(room, now);
    }
  }

  /** K12: the Live is on air and its room is gone. True when that changed the phase. */
  private async markAway(row: ActiveSfuStream, now: Date): Promise<boolean> {
    await this.repository.markHostAway(row.id, now);
    await this.capacity.releaseRoom(row.id, now);
    await this.guests?.roomLost(row.id, now);
    return row.phase !== 'HOST_AWAY';
  }

  /**
   * T6: a room that cannot be checked must not keep its Live on for ever. What the webhooks wrote is
   * all there is to go by, so a host who is away gets the time of a silent SFU, not the 60 seconds.
   */
  private async endUnchecked(row: ActiveSfuStream, now: Date): Promise<void> {
    const end = sfuTimeout(row, now, SFU_SILENCE_MS);
    if (!end || !this.ender || !row.phase) return;
    try {
      await this.ender(row.id, end, {
        phase: row.phase,
        before: new Date(now.getTime() - SFU_SILENCE_MS),
      });
    } catch (error) {
      this.logger.warn(`Ending Live ${row.id}, not checked, failed: ${String(error)}`);
    }
  }

  /** Whether the phase changed, and the row as read for the decision. */
  private async reconcileRoom(
    rooms: SfuRoomsService,
    listedRow: ActiveSfuStream,
    room: { sid: string; creationTime: bigint; creationTimeMs?: bigint },
    now: Date,
  ): Promise<{ changed: boolean; row: ActiveSfuStream }> {
    // The participants first, the row after: a host token issued while the SFU answered is in the row,
    // so its identity is not taken for a stranger (the other order removed the new host).
    const listedAt = new Date();
    const participants = await rooms.listParticipants(listedRow.id);
    const row = (await this.repository.activeSfuStream(listedRow.id)) ?? listedRow;
    const attendance = await this.repository.attendanceOfStream(row.id);
    const known = new Map(attendance.map((a) => [a.identity, a]));
    // Those in the room, not everyone who came by since the start: a Live may last all day.
    const identities = new Set(participants.map((p) => p.identity));
    const userIds = attendance.filter((a) => identities.has(a.identity)).map((a) => a.userId);
    const people = await this.live.allowedViewers(userIds, now);
    const blocked = await this.live.blockedAmong(row.hostId, userIds);
    // The people on camera (the database's truth) and who in the room has a block with one of them.
    const onCamera = (await this.guests?.open(row.id)) ?? [];
    const guestUserIds = new Set(onCamera.map((guest) => guest.userId));
    const identityOfUser = new Map(attendance.map((a) => [a.userId, a.identity]));
    const guestIdentities = new Set(
      onCamera.flatMap((guest) => identityOfUser.get(guest.userId) ?? []),
    );
    const blockedWithGuest = new Set<string>();
    for (const guest of onCamera) {
      for (const other of await this.live.blockedAmong(guest.userId, userIds)) {
        blockedWithGuest.add(other);
      }
    }

    // A person on camera is judged by the publishing rule (an open report of a minor, a suspension),
    // not only by the viewing one: the sweep takes them off camera too.
    const publishers =
      guestUserIds.size > 0
        ? await this.live.allowedHosts([...guestUserIds], now)
        : new Set<string>();
    const mayPublish = (userId: string): boolean =>
      !guestUserIds.has(userId) || publishers.has(userId);

    const stay = new Set<string>();
    for (const participant of participants) {
      const identity = participant.identity;
      if (identity === row.hostIdentity) continue;
      // The recorder is hidden in the room and has no row: it is never removed, counted or seated.
      if (Number(participant.kind) === PARTICIPANT_KIND_EGRESS) continue;
      const mine = known.get(identity);
      if (
        mine !== undefined &&
        mine.kickedAt === null &&
        people.has(mine.userId) &&
        mayPublish(mine.userId) &&
        !blocked.has(mine.userId) &&
        !blockedWithGuest.has(mine.userId)
      ) {
        stay.add(identity);
      } else {
        // A guest who cannot stay ends the turn first: the row, the seat and the lines go with it.
        if (mine !== undefined && guestUserIds.has(mine.userId)) {
          const cause =
            mine.kickedAt !== null
              ? 'removed'
              : !people.has(mine.userId) || !mayPublish(mine.userId)
                ? 'standing'
                : 'blocked';
          await this.guests?.endTurn(row.id, mine.userId, cause, now);
        }
        // Unknown (overwritten by a second token, or an old host identity), kicked or out of standing.
        await this.rooms.removeParticipant(row.id, identity, now);
      }
    }

    const host = participants.find((p) => p.identity === row.hostIdentity);
    let to: SwipeLiveSfuPhase | null = null;
    if (host && host.tracks.length > 0 && row.phase !== 'ON_AIR') to = 'ON_AIR';
    else if (host && row.phase === 'HOST_AWAY') to = 'ON_AIR';
    else if (!host && row.phase === 'ON_AIR') to = 'HOST_AWAY';

    await this.repository.syncRoom(
      row.id,
      { sid: room.sid, createdAt: roomCreatedAt(room) },
      stay,
      to ? { to, now } : null,
    );
    // The host's track is in the room and nobody was told (a lost webhook is caught here, also when
    // the Live was already on air with a host who had come back with no track).
    if (host && host.tracks.length > 0 && !row.startNotifiedAt) this.announce(row.id, now);
    // The guests: permissions both ways, the seat's kind and the wait of 30 seconds.
    await this.guests?.reconcile({
      streamId: row.id,
      hostIdentity: row.hostIdentity,
      host: host
        ? { identity: host.identity, canSubscribe: host.permission?.canSubscribe === true }
        : null,
      participants: participants
        .filter((p) => p.identity !== row.hostIdentity && stay.has(p.identity))
        .map((p) => ({
          identity: p.identity,
          canPublish: p.permission?.canPublish === true,
          tracks: p.tracks.length,
        })),
      identityOf: (userId) => identityOfUser.get(userId),
      now,
    });
    // K15. The host's seat is left alone while they are away: they have the grace to be back.
    const until = seatHeldUntil(now);
    const seats = { room: row.id, listedAt, roomEndsAt: until, now };
    await this.capacity.syncRoom({ ...seats, kind: 'LIVE_VIEWER', present: [...stay] });
    // A Live has no limit of duration: whoever is in the room keeps their seat, the host too.
    const here = host ? [host.identity, ...stay] : [...stay];
    const without = await this.capacity.renew(row.id, here, until);
    for (const identity of without) {
      // They are in already: with the budget full they stay, and the next round asks again.
      const kind =
        identity === host?.identity ? 'LIVE_PUBLISHER' : seatKindOf(guestIdentities.has(identity));
      if (await this.capacity.reserve(row.id, identity, kind, now)) {
        await this.capacity.confirmJoined(row.id, identity, until, now);
      }
    }
    // It ended meanwhile: that is why nobody had a seat. The end writes the row before it releases,
    // so either this sees it or its own release comes after these seats.
    if (without.length > 0 && !(await this.repository.activeSfuStream(row.id))) {
      await this.capacity.releaseRoom(row.id, now);
    }
    return { changed: to !== null, row };
  }
}

/**
 * Two jobs that run together: a failure of one never skips the other, and a rejection of the
 * first while the second still waits has a handler from the start. The first error is thrown.
 */
export async function bothOf(
  started: Promise<unknown>,
  work: () => Promise<unknown>,
): Promise<void> {
  const results = await Promise.allSettled([started, work()]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}
