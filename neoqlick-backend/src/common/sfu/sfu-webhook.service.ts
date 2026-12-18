import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { WebhookEvent } from 'livekit-server-sdk';
import { toSfuEvent, sfuRoomKind, type SfuEvent, type SfuRoomKind } from './sfu-event.js';
import { LIVEKIT_RECEIVER, type LiveKitReceiver } from './sfu.providers.js';

/** What a feature does with the events of its own rooms. */
export type SfuEventHandler = (event: SfuEvent, now: Date) => Promise<void>;

/**
 * The one webhook of the SFU: verifies the signature and the body hash, reduces the event and hands
 * it to the feature that owns the room, by the room's name. A room nobody handles is ignored (the
 * answer is still 204: LiveKit retries what is not).
 */
@Injectable()
export class SfuWebhookService {
  private readonly handlers = new Map<SfuRoomKind, SfuEventHandler>();

  constructor(@Inject(LIVEKIT_RECEIVER) private readonly receiver: LiveKitReceiver | null) {}

  /** A feature registers itself once, at boot, for the kind of rooms it owns. */
  register(kind: SfuRoomKind, handler: SfuEventHandler): void {
    this.handlers.set(kind, handler);
  }

  async handle(body: string, authorization: string | undefined, now = new Date()): Promise<void> {
    if (!this.receiver) {
      throw new ServiceUnavailableException({
        detail: 'Live is not available right now',
        code: 'LIVE_UNAVAILABLE',
      });
    }
    let parsed: WebhookEvent;
    try {
      parsed = await this.receiver.receive(body, authorization);
    } catch {
      throw new UnauthorizedException();
    }
    const event = toSfuEvent(parsed);
    if (!event.id) throw new UnauthorizedException();
    await this.handlers.get(sfuRoomKind(event.room))?.(event, now);
  }
}
