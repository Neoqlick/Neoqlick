import type { Provider } from '@nestjs/common';
import { EgressClient, RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';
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
/** The recorder's API: only what the API calls (the recordings of Lives). */
export type LiveKitEgress = Pick<
  EgressClient,
  'startTrackCompositeEgress' | 'stopEgress' | 'listEgress'
>;

/**
 * How long an ask of the recorder may take, in seconds: a recorder with no room left does not refuse,
 * it hangs to the client's own timeout (10 s), so the ask is cut short.
 */
export const EGRESS_REQUEST_TIMEOUT_S = 4;

/** Verifies a webhook's signature and body hash and parses it. */
export type LiveKitReceiver = Pick<WebhookReceiver, 'receive'>;

export const LIVEKIT_ROOMS = Symbol('LIVEKIT_ROOMS');
export const LIVEKIT_RECEIVER = Symbol('LIVEKIT_RECEIVER');
export const LIVEKIT_EGRESS = Symbol('LIVEKIT_EGRESS');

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
    provide: LIVEKIT_EGRESS,
    inject: [AppConfigService],
    useFactory: (config: AppConfigService): LiveKitEgress | null => {
      const cfg = config.livekit;
      return cfg
        ? new EgressClient(cfg.url, cfg.apiKey, cfg.apiSecret, {
            requestTimeout: EGRESS_REQUEST_TIMEOUT_S,
          })
        : null;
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
