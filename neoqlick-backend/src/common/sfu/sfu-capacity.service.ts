import { Injectable } from '@nestjs/common';
import type { Prisma, SfuSeatKind } from '../../generated/prisma/client.js';
import { AppConfigService } from '../../config/app-config.service.js';
import { SFU_SEAT_MARGIN_MS } from './sfu-capacity.rules.js';
import { SFU_TOKEN_TTL_SECONDS } from './sfu-event.js';
import { SfuSeatRepository } from './sfu-seat.repository.js';

/** Fixed end of a prune: rows this old stopped counting long ago. */
const PRUNE_AFTER_MS = 60 * 60 * 1000;

/**
 * The one capacity counter of the SFU. A seat is reserved when a token is issued, confirmed by the
 * join, and released on leave, end or expiry. The caller answers its own error when `reserve` says
 * the budget is full (`LIVE_CAPACITY`, and later the call's and Videochat's).
 */
@Injectable()
export class SfuCapacityService {
  constructor(
    private readonly config: AppConfigService,
    private readonly seats: SfuSeatRepository,
  ) {}

  /** True when the person has a seat (new or already held); false when the budget is full. */
  async reserve(
    room: string,
    identity: string,
    kind: SfuSeatKind,
    now = new Date(),
  ): Promise<boolean> {
    const decision = await this.seats.admit({
      room,
      identity,
      kind,
      now,
      budget: this.config.sfuBudgetUnits,
      expiresAt: new Date(now.getTime() + SFU_TOKEN_TTL_SECONDS * 1000 + SFU_SEAT_MARGIN_MS),
    });
    return decision !== 'full';
  }

  /**
   * Seats for several people in one admission (a call's two): all of them fit or none is taken.
   * True when every person has a seat (new or already held). `expiresAt`: when an unconfirmed
   * seat stops counting (default: the token's life); `db`: the caller's transaction, see
   * `SfuSeatRepository.admitAll`.
   */
  async reserveAll(
    room: string,
    identities: string[],
    kind: SfuSeatKind,
    now = new Date(),
    options: { expiresAt?: Date; db?: Prisma.TransactionClient } = {},
  ): Promise<boolean> {
    const decisions = await this.seats.admitAll(
      identities.map((identity) => ({
        room,
        identity,
        kind,
        now,
        budget: this.config.sfuBudgetUnits,
        expiresAt:
          options.expiresAt ??
          new Date(now.getTime() + SFU_TOKEN_TTL_SECONDS * 1000 + SFU_SEAT_MARGIN_MS),
      })),
      options.db,
    );
    return decisions !== 'full';
  }

  /**
   * A live seat changes kind (a viewer goes on camera, a guest goes back to watching): 'full' only
   * when the new kind takes more and the budget has no room; the seat is untouched then. With
   * `createIfMissing` a seat that is not live is taken new, else left alone. `db`: the caller's
   * transaction, see `SfuSeatRepository.changeKind`.
   */
  async changeKind(
    room: string,
    identity: string,
    kind: SfuSeatKind,
    options: { createIfMissing: boolean; db?: Prisma.TransactionClient; now?: Date },
  ): Promise<'same' | 'change' | 'full' | 'missing'> {
    const now = options.now ?? new Date();
    return this.seats.changeKind(
      {
        room,
        identity,
        kind,
        now,
        budget: this.config.sfuBudgetUnits,
        expiresAt: new Date(now.getTime() + SFU_TOKEN_TTL_SECONDS * 1000 + SFU_SEAT_MARGIN_MS),
      },
      { createIfMissing: options.createIfMissing },
      options.db,
    );
  }

  joinedCount(room: string) {
    return this.seats.joinedCount(room);
  }

  confirmJoined(room: string, identity: string, roomEndsAt: Date, now = new Date()) {
    return this.seats.confirmJoined(room, identity, roomEndsAt, now);
  }

  release(room: string, identity: string, now = new Date(), db?: Prisma.TransactionClient) {
    return this.seats.release(room, identity, now, db);
  }

  releaseRoom(room: string, now = new Date()) {
    return this.seats.releaseRoom(room, now);
  }

  roomsHeld(kinds: SfuSeatKind[], now = new Date()) {
    return this.seats.roomsHeld(kinds, now);
  }

  releaseAbsent(room: string, present: string[], now = new Date()) {
    return this.seats.releaseAbsent(room, present, now);
  }

  syncRoom(input: Parameters<SfuSeatRepository['syncRoom']>[0]) {
    return this.seats.syncRoom(input);
  }

  /**
   * Whoever is in the room keeps their seat until `until`, however long the room lasts. Returns who
   * is there without one.
   */
  renew(room: string, present: string[], until: Date) {
    return this.seats.renew(room, present, until);
  }

  prune(now = new Date()) {
    return this.seats.prune(new Date(now.getTime() - PRUNE_AFTER_MS));
  }
}
