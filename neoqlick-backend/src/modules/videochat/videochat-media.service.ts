import { Injectable, Logger } from '@nestjs/common';
import { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import type { SfuRoomKind } from '../../common/sfu/sfu-event.js';
import { SfuRevocationService } from '../../common/sfu/sfu-revocation.service.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuTokenService } from '../../common/sfu/sfu-token.service.js';
import { SfuWebhookService, type SfuEventHandler } from '../../common/sfu/sfu-webhook.service.js';
import { AppConfigService } from '../../config/app-config.service.js';
import type { MediaAccess } from './videochat.schemas.js';
import { OWN_DELETE_MS, SEAT_HOURS } from './videochat-media.rules.js';

/** The most people a room of each kind takes. */
export const PAIR_MAX_PEOPLE = 2;
export const GROUP_MAX_PEOPLE = 4;

const seatUntil = (now: Date): Date => new Date(now.getTime() + SEAT_HOURS * 60 * 60 * 1000);

/** Why a room or a token could not be had: the SFU is not there, or its budget has no place. */
export class VideochatMediaError extends Error {
  constructor(readonly kind: 'full' | 'unavailable') {
    super(kind);
  }
}

/**
 * Videochat's media on the shared SFU module: one room per pairing or group, seats in the one
 * budget, stable opaque identities and tokens of 120 s. Like `CallsMedia`, and the same promises:
 * **nothing here records** (no token carries a recording grant and no code starts an egress), and
 * nothing logged names a person, a token or an address (room names only).
 *
 * The gateway owns the pairings in memory and decides when to call each step; every step here can
 * take a while, so the gateway looks again at what it decided after each one.
 */
@Injectable()
export class VideochatMedia {
  private readonly logger = new Logger(VideochatMedia.name);
  /** Rooms the API deleted itself and when: their `room_finished` is not a loss. */
  private readonly ownDeletes = new Map<string, number>();

  constructor(
    private readonly config: AppConfigService,
    private readonly rooms: SfuRoomsService,
    private readonly tokens: SfuTokenService,
    private readonly capacity: SfuCapacityService,
    private readonly revocations: SfuRevocationService,
    private readonly webhook: SfuWebhookService,
  ) {}

  /** Whether Videochat can have media at all: the SFU and the identity key are configured. */
  get available(): boolean {
    return this.rooms.available && !!this.config.livekit && !!this.config.sfuIdentityKey;
  }

  /** A feature's handler for the events of its rooms (`VIDEOCHAT_PAIR` or `VIDEOCHAT_GROUP`). */
  register(
    kind: Extract<SfuRoomKind, 'VIDEOCHAT_PAIR' | 'VIDEOCHAT_GROUP'>,
    handler: SfuEventHandler,
  ) {
    this.webhook.register(kind, handler);
  }

  /** The stable identity of an account in a room: opaque, no account id in it. */
  identityOf(room: string, userId: string): string {
    return this.tokens.identity('p', room, userId);
  }

  /** Makes the room (idempotent: an existing one of that name is returned). `false` on failure. */
  async prepare(room: string, maxParticipants: number): Promise<boolean> {
    if (!this.available) return false;
    try {
      await this.rooms.createRoom({
        name: room,
        maxParticipants,
        emptyTimeout: 30,
        departureTimeout: 20,
      });
      return true;
    } catch (error) {
      this.logger.error(`SFU could not create room ${room}: ${String(error)}`);
      return false;
    }
  }

  /**
   * Seats for the people of a room in one admission (a pairing's two, 6 units; a group member's
   * one). Someone who holds a seat keeps it (a rejoin is never refused). `false`: no budget.
   */
  reserve(room: string, userIds: string[], now = new Date()): Promise<boolean> {
    return this.capacity.reserveAll(
      room,
      userIds.map((userId) => this.identityOf(room, userId)),
      'VIDEOCHAT',
      now,
      { expiresAt: seatUntil(now) },
    );
  }

  /** The 120 s token of a person for a room. Throws when the SFU is not configured. */
  async mint(room: string, userId: string): Promise<MediaAccess> {
    const access = await this.tokens.mint({
      identity: this.identityOf(room, userId),
      room,
      grant: 'participant',
    });
    return { url: access.url, token: access.token };
  }

  /** The token a request for one is answered with: the room is made again, the person's seat taken. */
  async issue(room: string, userId: string, maxParticipants: number): Promise<MediaAccess> {
    if (!(await this.prepare(room, maxParticipants))) throw new VideochatMediaError('unavailable');
    if (!(await this.reserve(room, [userId]))) throw new VideochatMediaError('full');
    try {
      return await this.mint(room, userId);
    } catch (error) {
      this.logger.error(`SFU token for ${room} failed: ${String(error)}`);
      throw new VideochatMediaError('unavailable');
    }
  }

  /** A room ended: it is deleted (and its `room_finished` is ours) and all its seats released. */
  async close(room: string, now = new Date()): Promise<void> {
    this.ownDeletes.set(room, now.getTime());
    await this.rooms.deleteRoom(room);
    await this.releaseSeats(room, now);
  }

  /** Whether a `room_finished` of this room is the API's own `deleteRoom`. */
  wasOwnDelete(room: string, now = new Date()): boolean {
    for (const [name, at] of this.ownDeletes) {
      if (now.getTime() - at >= OWN_DELETE_MS) this.ownDeletes.delete(name);
    }
    return this.ownDeletes.has(room);
  }

  /**
   * One person leaves a room that goes on: removed, and their seat released. `back` says whether
   * the account is in the room again (asked before each step: a slow removal must not throw out
   * somebody who came back, nor free the seat they hold).
   */
  async leave(
    room: string,
    userId: string,
    now = new Date(),
    back: () => boolean = () => false,
  ): Promise<void> {
    const identity = this.identityOf(room, userId);
    if (back()) return;
    await this.rooms.removeParticipant(room, identity, now);
    if (back()) return;
    try {
      await this.capacity.release(room, identity, now);
    } catch (error) {
      this.logger.warn(`Seat in ${room} not released: ${String(error)}`);
    }
  }

  /** A seat taken for somebody who then did not join (the checks after it failed). */
  async giveBack(room: string, userId: string, now = new Date()): Promise<void> {
    try {
      await this.capacity.release(room, this.identityOf(room, userId), now);
    } catch (error) {
      this.logger.warn(`Seat in ${room} not released: ${String(error)}`);
    }
  }

  async releaseSeats(room: string, now = new Date()): Promise<void> {
    try {
      await this.capacity.releaseRoom(room, now);
    } catch (error) {
      this.logger.warn(`Seats of ${room} not released: ${String(error)}`);
    }
  }

  /**
   * A forced removal (a block, a suspension): the identity cannot come back with a token that is
   * still valid for its 120 s. Written before the person is removed. Throws if it could not be
   * written (the caller removes them anyway).
   */
  revoke(room: string, userId: string, now = new Date()): Promise<void> {
    return this.revocations.revoke(
      [{ room, identity: this.identityOf(room, userId) }],
      seatUntil(now),
      now,
    );
  }

  /** A person invited back to a group after the member they blocked left may join again. */
  unrevoke(room: string, userId: string): Promise<void> {
    return this.revocations.clear(room, this.identityOf(room, userId));
  }

  isRevoked(room: string, identity: string, now = new Date()): Promise<boolean> {
    return this.revocations.isRevoked(room, identity, now);
  }

  removeParticipant(room: string, identity: string, now = new Date()): Promise<void> {
    return this.rooms.removeParticipant(room, identity, now);
  }

  /** The join is confirmed: the seat is the person's while the room lasts. */
  confirmJoined(room: string, identity: string, now = new Date()): Promise<void> {
    return this.capacity.confirmJoined(room, identity, seatUntil(now), now);
  }

  /**
   * Running rooms keep their seats, of a person who left for a moment too, however long they last.
   * Only the database is asked, so it holds while the SFU does not answer. After an outage longer
   * than the seats their rows may be gone: they are taken again when the budget has room. Returns
   * the accounts whose seat was taken again, so that the caller can give back the ones who left
   * meanwhile.
   */
  async renewSeats(room: string, userIds: string[], now = new Date()): Promise<string[]> {
    const identities = userIds.map((userId) => this.identityOf(room, userId));
    const until = seatUntil(now);
    const without = await this.capacity.renew(room, identities, until);
    if (without.length === 0) return [];
    const taken = await this.capacity.reserveAll(room, without, 'VIDEOCHAT', now, {
      expiresAt: until,
    });
    if (!taken) return [];
    const missing = new Set(without);
    return userIds.filter((userId) => missing.has(this.identityOf(room, userId)));
  }

  /** Rooms of Videochat that hold seats now. */
  roomsHeld(now = new Date()): Promise<string[]> {
    return this.capacity.roomsHeld(['VIDEOCHAT'], now);
  }

  /** The people in a room now, by identity; throws when the SFU cannot be asked. */
  async participants(room: string): Promise<string[]> {
    const list = await this.rooms.listParticipants(room);
    return list.map((participant) => participant.identity);
  }

  /** Every room of the SFU; throws when it cannot be asked. */
  listRooms() {
    return this.rooms.listRooms();
  }
}
