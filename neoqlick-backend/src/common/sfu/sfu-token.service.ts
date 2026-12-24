import { Injectable } from '@nestjs/common';
import { AccessToken } from 'livekit-server-sdk';
import { AppConfigService } from '../../config/app-config.service.js';
import { SFU_TOKEN_TTL_SECONDS } from './sfu-event.js';
import { sfuGrants, type SfuGrantKind } from './sfu-grants.js';
import { sfuIdentity, type SfuIdentityPrefix } from './sfu-identity.js';

export interface SfuAccess {
  url: string;
  token: string;
}

/** Mints SFU tokens (120 s, one room, the grants of `sfu-grants.ts`) and the stable identities. */
@Injectable()
export class SfuTokenService {
  constructor(private readonly config: AppConfigService) {}

  /**
   * The token of one identity for one room. `name` is set only where the page shows it (a Live's
   * host and its guests); calls set none. Throws when the SFU is not configured: callers check it first and answer
   * their own error.
   */
  async mint(input: {
    identity: string;
    room: string;
    grant: SfuGrantKind;
    name?: string;
    /** What the page reads of the person: a guest's slot. */
    metadata?: string;
  }): Promise<SfuAccess> {
    const cfg = this.config.livekit;
    if (!cfg) throw new Error('The SFU is not configured');
    const at = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity: input.identity,
      ttl: SFU_TOKEN_TTL_SECONDS,
      ...(input.name ? { name: input.name } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
    at.addGrant(sfuGrants[input.grant](input.room));
    return { url: cfg.publicUrl, token: await at.toJwt() };
  }

  /** The stable identity of an account in a room (needs `SFU_IDENTITY_KEY`). */
  identity(prefix: SfuIdentityPrefix, room: string, accountId: string): string {
    const key = this.config.sfuIdentityKey;
    if (!key) throw new Error('SFU_IDENTITY_KEY is not set');
    return sfuIdentity(key, prefix, room, accountId);
  }
}
