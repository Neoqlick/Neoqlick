import { Injectable, Logger } from '@nestjs/common';
import { SfuCapacityService } from '../../common/sfu/sfu-capacity.service.js';
import { SFU_ROOM_PREFIX, SFU_TOKEN_TTL_SECONDS } from '../../common/sfu/sfu-event.js';
import { SfuRevocationService } from '../../common/sfu/sfu-revocation.service.js';
import { SfuRoomsService } from '../../common/sfu/sfu-rooms.service.js';
import { SfuTokenService } from '../../common/sfu/sfu-token.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { CALL_SEAT_HOURS } from './calls.rules.js';

/** When a seat taken or renewed now stops counting if nothing renews it. */
const seatUntil = (now: Date): Date => new Date(now.getTime() + CALL_SEAT_HOURS * 60 * 60 * 1000);

/** The room of a call: `ac_<callId>`, never anything that names a person. */
export const roomOf = (callId: string): string => `${SFU_ROOM_PREFIX.CALL}${callId}`;

/** The call id of a room name, or null when it is not a call's room. */
export function callIdOfRoom(room: string): string | null {
  if (!room.startsWith(SFU_ROOM_PREFIX.CALL)) return null;
  const id = room.slice(SFU_ROOM_PREFIX.CALL.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/** What the room and the seats need of a call. */
export interface CallMedia {
  id: string;
  callerId: string;
  calleeId: string;
  answeredAt: Date | null;
}

export interface MediaAccess {
  media: { url: string; token: string };
  expiresIn: number;
}

/**
 * The media of a call, through the shared SFU module: one room per call, two seats reserved in one
 * admission, stable identities, tokens of 120 s with the camera-and-microphone grant of a 1:1
 * participant. **Nothing here records**: no token carries a
 * recording grant and there is no code that starts a recording of an `ac_` room.
 */
@Injectable()
export class CallsMedia {
  private readonly logger = new Logger(CallsMedia.name);

  constructor(
    private readonly config: AppConfigService,
    private readonly rooms: SfuRoomsService,
    private readonly tokens: SfuTokenService,
    private readonly capacity: SfuCapacityService,
    private readonly revocations: SfuRevocationService,
  ) {}

  /** Whether calls can have media at all: the SFU and the identity key are configured. */
  get available(): boolean {
    return this.rooms.available && !!this.config.livekit && !!this.config.sfuIdentityKey;
  }

  /** The identity of a person in the call's room: stable, opaque, no account id. */
  identityOf(callId: string, userId: string): string {
    return this.tokens.identity('p', roomOf(callId), userId);
  }

  identitiesOf(call: Pick<CallMedia, 'id' | 'callerId' | 'calleeId'>): [string, string] {
    return [this.identityOf(call.id, call.callerId), this.identityOf(call.id, call.calleeId)];
  }

  /**
   * Before the accept's transaction: the room is made (idempotent: an existing one of that name is
   * returned), so no HTTP call to the SFU runs under the transaction's locks. A room made for an
   * accept that then loses is deleted by `dropRoom`, and one that is forgotten is closed by the SFU
   * itself when it stays empty (`emptyTimeout`) and by the sweep.
   */
  async prepare(call: Pick<CallMedia, 'id'>): Promise<boolean> {
    if (!this.available) return false;
    try {
      await this.createRoom(roomOf(call.id));
      return true;
    } catch (error) {
      this.logger.error(`SFU could not create room ${roomOf(call.id)}: ${String(error)}`);
      return false;
    }
  }

  /**
   * Inside the accept's transaction, last of its locks: both seats (6 units) in one admission on
   * the transaction's own connection, renewed while the call runs so that a rejoin is never
   * refused. `false`: the budget has no room for the pair. A rolled-back transaction takes
   * the seats with it.
   */
  async reserve(call: CallMedia, now: Date, db: Prisma.TransactionClient): Promise<boolean> {
    return this.capacity.reserveAll(roomOf(call.id), this.identitiesOf(call), 'CALL', now, {
      expiresAt: seatUntil(now),
      db,
    });
  }

  /** A room no running call owns (an accept that lost, an orphan): deleted and its seats released. */
  async dropRoom(room: string, now: Date): Promise<void> {
    await this.rooms.deleteRoom(room);
    await this.releaseSeats(room, now);
  }

  /** Makes the room (idempotent: an existing one of that name is returned). Throws on failure. */
  private createRoom(room: string) {
    return this.rooms.createRoom({
      name: room,
      maxParticipants: 2,
      emptyTimeout: 30,
      departureTimeout: 20,
    });
  }

  /**
   * Written with the end of a call that a block or a suspension ended, in the same transaction:
   * both identities cannot come back with a token that is still valid for its 120 s.
   */
  async revoke(call: CallMedia, db: Prisma.TransactionClient, now: Date): Promise<void> {
    const room = roomOf(call.id);
    await this.revocations.revoke(
      this.identitiesOf(call).map((identity) => ({ room, identity })),
      now,
      now,
      db,
    );
  }

  /**
   * A call ended: the room is deleted and its seats released. With `remove`, both identities are
   * removed first (a block or a suspension). Never throws.
   */
  async close(call: CallMedia, now: Date, remove = false): Promise<void> {
    const room = roomOf(call.id);
    try {
      if (remove) {
        for (const identity of this.identitiesOf(call)) {
          await this.rooms.removeParticipant(room, identity, now);
        }
      }
    } catch (error) {
      this.logger.warn(`Identities of ${room} not removed: ${String(error)}`);
    }
    await this.rooms.deleteRoom(room);
    await this.releaseSeats(room, now);
  }

  async releaseSeats(room: string, now: Date): Promise<void> {
    try {
      await this.capacity.releaseRoom(room, now);
    } catch (error) {
      this.logger.warn(`Seats of ${room} not released: ${String(error)}`);
    }
  }

  /** Removes one identity from a room (the webhook found one it did not issue, or a revoked one). */
  removeParticipant(room: string, identity: string, now: Date): Promise<void> {
    return this.rooms.removeParticipant(room, identity, now);
  }

  isRevoked(room: string, identity: string, now: Date): Promise<boolean> {
    return this.revocations.isRevoked(room, identity, now);
  }

  /**
   * A running call keeps both seats, of a person who left for a moment too, however long it lasts.
   * Only the database is asked, so it also holds while the SFU does not answer.
   *
   * After an outage longer than the seats, their rows may be gone: they are taken again, and
   * confirmed for whoever is in the room. With the budget full the two go on and the next round
   * asks again. True when seats were taken: the caller then checks that the call still runs.
   */
  async renewSeats(call: CallMedia, now: Date): Promise<boolean> {
    const room = roomOf(call.id);
    const until = seatUntil(now);
    const without = await this.capacity.renew(room, this.identitiesOf(call), until);
    if (without.length === 0) return false;
    // Asked first: if the SFU does not answer nothing is taken, and the next round does it whole.
    const present = await this.participants(call);
    if (!(await this.capacity.reserveAll(room, without, 'CALL', now, { expiresAt: until }))) {
      return false;
    }
    for (const identity of without) {
      if (present.includes(identity)) {
        await this.capacity.confirmJoined(room, identity, until, now);
      }
    }
    return true;
  }

  /** The join is confirmed: the seat is the person's while the call runs. */
  confirmJoined(call: CallMedia, identity: string, now: Date): Promise<void> {
    return this.capacity.confirmJoined(roomOf(call.id), identity, seatUntil(now), now);
  }

  /** How many of the two ever joined the room (kept after they leave). */
  joinedCount(call: Pick<CallMedia, 'id'>): Promise<number> {
    return this.capacity.joinedCount(roomOf(call.id));
  }

  /** The people in a call's room now, by identity; throws when the SFU cannot be asked. */
  async participants(call: Pick<CallMedia, 'id'>): Promise<string[]> {
    const list = await this.rooms.listParticipants(roomOf(call.id));
    return list.map((participant) => participant.identity);
  }

  /**
   * The token of a person for the call's room (first join or rejoin). The room is made again (idempotent: a
   * restarted SFU has lost it, `auto_create` is off), the seat is the person's own (a rejoin is
   * never refused; an expired one needs the budget), and the token has 120 s. `null`: the identity
   * is revoked, which the route answers as any failed check. Throws `CallsMediaError` on the rest.
   */
  async issue(call: CallMedia, userId: string, now: Date): Promise<MediaAccess | null> {
    if (!this.available) throw new CallsMediaError('unavailable');
    const room = roomOf(call.id);
    const identity = this.identityOf(call.id, userId);
    if (await this.isRevoked(room, identity, now)) return null;
    try {
      await this.createRoom(room);
    } catch (error) {
      this.logger.error(`SFU could not create room ${room}: ${String(error)}`);
      throw new CallsMediaError('unavailable');
    }
    if (!(await this.capacity.reserve(room, identity, 'CALL', now))) {
      throw new CallsMediaError('full');
    }
    const access = await this.tokens.mint({ identity, room, grant: 'participant' });
    return { media: { url: access.url, token: access.token }, expiresIn: SFU_TOKEN_TTL_SECONDS };
  }
}

/** Why a token could not be issued: the budget is full, or the SFU is not there. */
export class CallsMediaError extends Error {
  constructor(readonly kind: 'full' | 'unavailable') {
    super(kind);
  }
}
