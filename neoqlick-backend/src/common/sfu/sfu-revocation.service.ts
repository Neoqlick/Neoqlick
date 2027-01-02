import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { SfuRevocationRepository } from './sfu-revocation.repository.js';

/** A revocation lives until its room's end plus this. */
export const SFU_REVOCATION_AFTER_ROOM_MS = 10 * 60 * 1000;

/**
 * Removed people cannot come back: `removeParticipant` does not revoke a token still valid for
 * 120 s, so a forced removal is also a row, which the webhook is to check on `participant_joined`
 * (no handler does yet: it comes with the Lives step and the Calls API step).
 */
@Injectable()
export class SfuRevocationService {
  constructor(private readonly revocations: SfuRevocationRepository) {}

  /** `roomEndsAt`: when the room will end at the latest. Pass `db` to join the cause's transaction. */
  revoke(
    entries: { room: string; identity: string }[],
    roomEndsAt: Date,
    now = new Date(),
    db?: Prisma.TransactionClient,
  ) {
    return this.revocations.revoke(
      entries,
      new Date(roomEndsAt.getTime() + SFU_REVOCATION_AFTER_ROOM_MS),
      now,
      db,
    );
  }

  isRevoked(room: string, identity: string, now = new Date()) {
    return this.revocations.isRevoked(room, identity, now);
  }

  clear(room: string, identity: string) {
    return this.revocations.clear(room, identity);
  }

  prune(now = new Date()) {
    return this.revocations.prune(now);
  }
}
