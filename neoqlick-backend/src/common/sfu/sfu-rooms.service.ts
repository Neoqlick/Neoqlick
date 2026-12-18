import { Inject, Injectable, Logger } from '@nestjs/common';
import { LIVEKIT_ROOMS, type LiveKitRooms } from './sfu.providers.js';

/** What `createRoom` takes: the room's rules, never recording. */
export interface SfuRoomOptions {
  name: string;
  emptyTimeout: number;
  departureTimeout: number;
  maxParticipants: number;
}

/**
 * The room API of the SFU for every feature. Creating a room reports its failure (the caller
 * decides the answer); deleting and removing never throw, because they run on cleanup paths where
 * the SFU being down must not undo the decision that led there.
 */
@Injectable()
export class SfuRoomsService {
  private readonly logger = new Logger(SfuRoomsService.name);

  constructor(@Inject(LIVEKIT_ROOMS) private readonly rooms: LiveKitRooms | null) {}

  /** Whether the SFU is configured at all. */
  get available(): boolean {
    return this.rooms !== null;
  }

  /** Makes the room (idempotent: an existing one of that name is returned). Throws on any failure. */
  async createRoom(options: SfuRoomOptions) {
    if (!this.rooms) throw new Error('The SFU is not configured');
    return this.rooms.createRoom(options);
  }

  async deleteRoom(room: string): Promise<void> {
    try {
      await this.rooms?.deleteRoom(room);
    } catch (error) {
      this.logger.warn(`SFU could not delete room ${room}: ${String(error)}`);
    }
  }

  /**
   * Removes an identity from the room; one not in the room is fine. `revokeTokenTs` is sent but
   * LiveKit 1.13.11 ignores it, so a token issued before stays valid for its 120 s: a forced removal
   * also needs a `SfuRevocation` row, which the webhook is to check on `participant_joined`.
   */
  async removeParticipant(room: string, identity: string, now = new Date()): Promise<void> {
    try {
      await this.rooms?.removeParticipant(room, identity, {
        revokeTokenTs: BigInt(Math.floor(now.getTime() / 1000)),
      });
    } catch (error) {
      this.logger.debug(`SFU could not remove ${identity} from ${room}: ${String(error)}`);
    }
  }

  /** Throws when the SFU cannot be listed (the caller skips its round). */
  async listRooms() {
    if (!this.rooms) throw new Error('The SFU is not configured');
    return this.rooms.listRooms();
  }

  async listParticipants(room: string) {
    if (!this.rooms) throw new Error('The SFU is not configured');
    return this.rooms.listParticipants(room);
  }
}
