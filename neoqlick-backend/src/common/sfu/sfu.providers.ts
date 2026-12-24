import type { Provider } from '@nestjs/common';
import { RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';
import { AppConfigService } from '../../config/app-config.service.js';

/** The room API of the SFU: only what the API calls, so tests can fake it. */
export type LiveKitRooms = Pick<
  RoomServiceClient,
  | 'createRoom'
  | 'deleteRoom'
  | 'removeParticipant'
  | 'updateParticipant'
  | 'listRooms'
  | 'listParticipants'
>;
/** Verifies a webhook's signature and body hash and parses it. */
export type LiveKitReceiver = Pick<WebhookReceiver, 'receive'>;

export const LIVEKIT_ROOMS = Symbol('LIVEKIT_ROOMS');
export const LIVEKIT_RECEIVER = Symbol('LIVEKIT_RECEIVER');

/** Null where the SFU is not configured (never in production: the environment requires it). */
export const livekitProviders: Provider[] = [
  {
    provide: LIVEKIT_ROOMS,
    inject: [AppConfigService],
    useFactory: (config: AppConfigService): LiveKitRooms | null => {
      const cfg = config.livekit;
      return cfg ? new RoomServiceClient(cfg.url, cfg.apiKey, cfg.apiSecret) : null;
    },
  },
  {
    provide: LIVEKIT_RECEIVER,
    inject: [AppConfigService],
    useFactory: (config: AppConfigService): LiveKitReceiver | null => {
      const cfg = config.livekit;
      return cfg ? new WebhookReceiver(cfg.apiKey, cfg.apiSecret) : null;
    },
  },
];
