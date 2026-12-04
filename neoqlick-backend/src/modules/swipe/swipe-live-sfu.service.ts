import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { AccessToken, TrackSource, type WebhookEvent } from 'livekit-server-sdk';
import { AppConfigService } from '../../config/app-config.service.js';
import type { SwipeLiveSfuPhase } from '../../generated/prisma/client.js';
import { SwipeLiveRepository } from './swipe-live.repository.js';
import {
  LIVEKIT_RECEIVER,
  LIVEKIT_ROOMS,
  type LiveKitReceiver,
  type LiveKitRooms,
} from './swipe-live-sfu.providers.js';
import { SwipeLiveSfuRepository, type ActiveSfuStream } from './swipe-live-sfu.repository.js';
import {
  decideSfuEvent,
  isSfuRoomName,
  newHostIdentity,
  newViewerIdentity,
  SFU_ATTENDANCE_KEEP_MS,
  SFU_EVENT_KEEP_MS,
  SFU_PHASE_GRACE_MS,
  SFU_TOKEN_TTL_SECONDS,
  sfuTimeout,
  type SfuEvent,
  type SfuEventKind,
} from './swipe-live-sfu.rules.js';

export interface SfuAccess {
  url: string;
  token: string;
}

/** Ends the Live only if it is still in `guard.phase` since before `guard.before` (one conditional write). */
type Ender = (
  streamId: string,
  reason: 'host-never-connected' | 'host-left',
  guard: { phase: SwipeLiveSfuPhase; before: Date },
) => Promise<unknown>;

/** When a room was created: milliseconds when LiveKit says them, else whole seconds. */
export function roomCreatedAt(room?: { creationTime?: bigint; creationTimeMs?: bigint }): Date {
  const ms = Number(room?.creationTimeMs ?? 0n);
  return new Date(ms > 0 ? ms : Number(room?.creationTime ?? 0n) * 1000);
}

const unavailable = () =>
  new ServiceUnavailableException({
    detail: 'Live is not available right now',
    code: 'LIVE_UNAVAILABLE',
  });

const KINDS: Record<string, SfuEventKind> = {
  room_started: 'room_started',
  room_finished: 'room_finished',
  participant_joined: 'participant_joined',
  participant_left: 'participant_left',
  track_published: 'track_published',
};

/** A LiveKit event, reduced to what the rules read. Times come in seconds. */
export function toSfuEvent(event: WebhookEvent): SfuEvent {
  return {
    id: event.id,
    kind: KINDS[event.event] ?? 'other',
    room: event.room?.name ?? '',
    sid: event.room?.sid ?? '',
    roomCreatedAt: roomCreatedAt(event.room),
    identity: event.participant?.identity || null,
    at: new Date(Number(event.createdAt) * 1000),
  };
}

/**
 * Swipe Live on the SFU: rooms, tokens, the webhook, kicks and the reconcile (architecture
 * 6.2.1.17; the case table is in `swipe-live-sfu.rules.ts`). It never ends a Live itself: it asks
 * the owner of the Live's lifecycle (`SwipeLiveService`) through the registered `ender`.
 */
@Injectable()
export class SwipeLiveSfuService {
  private readonly logger = new Logger(SwipeLiveSfuService.name);
  private ender: Ender | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly repository: SwipeLiveSfuRepository,
    private readonly live: SwipeLiveRepository,
    @Inject(LIVEKIT_ROOMS) private readonly rooms: LiveKitRooms | null,
    @Inject(LIVEKIT_RECEIVER) private readonly receiver: LiveKitReceiver | null,
  ) {}

  registerEnder(ender: Ender): void {
    this.ender = ender;
  }

  /** The SFU's address and keys, or the 503 of a Live that cannot be on it (K1). */
  private requireSfu() {
    const cfg = this.config.livekit;
    if (!cfg || !this.rooms) throw unavailable();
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
        maxParticipants: this.config.liveMaxViewersTotal + 5,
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

  /** K11: a Live ended, whatever the cause: its room goes (a no-op for a mesh Live or no room). */
  async closeRoom(streamId: string): Promise<void> {
    if (!this.rooms) return;
    try {
      if (!(await this.repository.isSfu(streamId))) return;
    } catch (error) {
      this.logger.warn(`Could not look up Live ${streamId} to close its room: ${String(error)}`);
      return;
    }
    await this.safeDeleteRoom(streamId);
  }

  private async safeDeleteRoom(room: string): Promise<void> {
    try {
      await this.rooms?.deleteRoom(room);
    } catch (error) {
      this.logger.warn(`SFU could not delete room ${room}: ${String(error)}`);
    }
  }

  /** Removes an identity and revokes its tokens; an identity not in the room is fine. */
  private async safeRemove(room: string, identity: string, now = new Date()): Promise<void> {
    try {
      await this.rooms?.removeParticipant(room, identity, {
        revokeTokenTs: BigInt(Math.floor(now.getTime() / 1000)),
      });
    } catch (error) {
      this.logger.debug(`SFU could not remove ${identity} from ${room}: ${String(error)}`);
    }
  }

  // ---- Tokens ------------------------------------------------------------------------------------

  private async token(
    identity: string,
    room: string,
    grant: 'host' | 'viewer',
    name?: string,
  ): Promise<SfuAccess> {
    const { cfg } = this.requireSfu();
    const at = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity,
      ttl: SFU_TOKEN_TTL_SECONDS,
      ...(name ? { name } : {}),
    });
    at.addGrant(
      grant === 'host'
        ? {
            roomJoin: true,
            room,
            canPublish: true,
            canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
            canSubscribe: false,
            canPublishData: false,
            canUpdateOwnMetadata: false,
          }
        : {
            roomJoin: true,
            room,
            canPublish: false,
            canSubscribe: true,
            canPublishData: false,
            hidden: true,
          },
    );
    return { url: cfg.publicUrl, token: await at.toJwt() };
  }

  /**
   * K4: the host's token. The room is ensured (it is recreated after a finish: the host has the
   * grace to be back), the host identity is replaced and the old one removed and revoked.
   */
  async hostAccess(streamId: string, nickname: string, now = new Date()): Promise<SfuAccess> {
    this.requireSfu();
    // A Live that ended (or was never ours) gets no room made for it.
    if (!(await this.repository.activeSfuStream(streamId))) {
      throw new NotFoundException('Live stream not found');
    }
    await this.ensureRoom(streamId);
    const identity = newHostIdentity();
    const previous = await this.repository.claimHostIdentity(streamId, identity);
    if (previous === false) throw new NotFoundException('Live stream not found');
    if (previous) await this.safeRemove(streamId, previous, now);
    return this.token(identity, streamId, 'host', nickname);
  }

  /** K5 to K8: a viewer's token. Visibility is the caller's; kicks and capacity are decided here. */
  async viewerAccess(streamId: string, userId: string, now = new Date()): Promise<SfuAccess> {
    this.requireSfu();
    const identity = newViewerIdentity();
    const admitted = await this.repository.admitViewer({
      streamId,
      userId,
      identity,
      cap: this.config.liveMaxViewersTotal,
      now,
    });
    if ('gone' in admitted) throw new NotFoundException('Live stream not found');
    if ('kicked' in admitted)
      throw new ForbiddenException('You were removed from this Live stream');
    if ('full' in admitted) {
      throw new ServiceUnavailableException({
        detail: 'Live is busy, try again in a moment',
        code: 'LIVE_CAPACITY',
      });
    }
    for (const old of admitted.previous) await this.safeRemove(old.streamId, old.identity, now);
    return this.token(identity, streamId, 'viewer');
  }

  /** Whether the person was removed from this Live (a durable kick; K5). */
  wasKicked(streamId: string, userId: string): Promise<boolean> {
    return this.repository.wasKicked(streamId, userId);
  }

  /** Whether the person is known to have been in this Live (for the reports). */
  attended(streamId: string, userId: string): Promise<boolean> {
    return this.repository.attended(streamId, userId);
  }

  // ---- Moderation --------------------------------------------------------------------------------

  /** K9: the host removes a viewer: no new token, and the participant is removed and revoked. */
  async kick(streamId: string, userId: string, now = new Date()): Promise<void> {
    const identity = await this.repository.kick(streamId, userId, now);
    if (identity) await this.safeRemove(streamId, identity, now);
  }

  /** K10: a block between the host and a person takes the person out of the host's rooms. */
  async onBlock(a: string, b: string): Promise<void> {
    for (const [hostId, userId] of [
      [a, b],
      [b, a],
    ] as const) {
      for (const row of await this.repository.attendanceWithHost(hostId, userId)) {
        await this.safeRemove(row.streamId, row.identity);
      }
    }
  }

  /** K10: a person out of standing leaves every room they are in. */
  async removeUser(userId: string): Promise<void> {
    for (const row of await this.repository.attendanceOfUser(userId)) {
      await this.safeRemove(row.streamId, row.identity);
    }
  }

  // ---- Webhook -----------------------------------------------------------------------------------

  /** `POST /v1/internal/livekit/webhook`: verified, then applied once (table W1 to W24). */
  async handleWebhook(
    body: string,
    authorization: string | undefined,
    now = new Date(),
  ): Promise<void> {
    if (!this.receiver) throw unavailable();
    let parsed: WebhookEvent;
    try {
      parsed = await this.receiver.receive(body, authorization);
    } catch {
      throw new UnauthorizedException();
    }
    const event = toSfuEvent(parsed);
    if (!event.id) throw new UnauthorizedException();

    const owner =
      event.identity && event.kind === 'participant_joined'
        ? await this.repository.identityOwner(event.room, event.identity)
        : null;
    const allowed = owner ? await this.mayStay(owner.userId, owner.hostId, now) : false;

    const result = await this.repository.applyEvent(event, now, (stream, attendance) =>
      decideSfuEvent(stream, attendance, allowed, event),
    );
    if (result.duplicate) return;
    const { decision } = result;
    if (decision.removeIdentity && event.identity) {
      await this.safeRemove(event.room, event.identity, now);
    }
    if (decision.deleteRoom) await this.safeDeleteRoom(event.room);
  }

  /** Standing and blocks: whether this person may be in this host's Live now. */
  private async mayStay(userId: string, hostId: string, now: Date): Promise<boolean> {
    const people = await this.live.allowedViewers([userId], now);
    if (!people.has(userId)) return false;
    return !(await this.live.isBlockedBetween(userId, hostId));
  }

  // ---- Sweep and reconcile -----------------------------------------------------------------------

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
    } catch (error) {
      this.logger.warn(`SFU housekeeping failed: ${String(error)}`);
    }
    const rooms = this.rooms;
    if (!rooms) return;
    let listed;
    try {
      listed = await rooms.listRooms();
    } catch (error) {
      this.logger.warn(`SFU rooms could not be listed: ${String(error)}`);
      return;
    }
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
      }
    }

    // K13: a room of ours without a Live on air behind it.
    for (const room of listed) {
      if (isSfuRoomName(room.name) && !activeIds.has(room.name)) {
        await this.safeDeleteRoom(room.name);
      }
    }
  }

  /** K12: the Live is on air and its room is gone. True when that changed the phase. */
  private async markAway(row: ActiveSfuStream, now: Date): Promise<boolean> {
    await this.repository.markHostAway(row.id, now);
    return row.phase !== 'HOST_AWAY';
  }

  /** Whether the phase changed, and the row as read for the decision. */
  private async reconcileRoom(
    rooms: LiveKitRooms,
    listedRow: ActiveSfuStream,
    room: { sid: string; creationTime: bigint; creationTimeMs?: bigint },
    now: Date,
  ): Promise<{ changed: boolean; row: ActiveSfuStream }> {
    // The participants first, the row after: a host token issued while the SFU answered is in the row,
    // so its identity is not taken for a stranger (the other order removed and revoked the new host).
    const participants = await rooms.listParticipants(listedRow.id);
    const row = (await this.repository.activeSfuStream(listedRow.id)) ?? listedRow;
    const attendance = await this.repository.attendanceOfStream(row.id);
    const known = new Map(attendance.map((a) => [a.identity, a]));
    const userIds = attendance.map((a) => a.userId);
    const people = await this.live.allowedViewers(userIds, now);
    const blocked = await this.live.blockedAmong(row.hostId, userIds);

    const stay = new Set<string>();
    for (const participant of participants) {
      const identity = participant.identity;
      if (identity === row.hostIdentity) continue;
      const mine = known.get(identity);
      if (
        mine !== undefined &&
        mine.kickedAt === null &&
        people.has(mine.userId) &&
        !blocked.has(mine.userId)
      ) {
        stay.add(identity);
      } else {
        // Unknown (overwritten by a second token, or an old host identity), kicked or out of standing.
        await this.safeRemove(row.id, identity, now);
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
    return { changed: to !== null, row };
  }
}
