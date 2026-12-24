import { describe, expect, it } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import { sfuIdentity } from './sfu-identity.js';
import { SfuTokenService } from './sfu-token.service.js';

const KEY = 'c'.repeat(64);
const CFG = {
  url: 'http://livekit:7880',
  publicUrl: 'wss://rtc.example',
  apiKey: 'k',
  apiSecret: 's'.repeat(32),
};

function service(over: { configured?: boolean; key?: string | null } = {}) {
  return new SfuTokenService({
    livekit: over.configured === false ? null : CFG,
    sfuIdentityKey: over.key === undefined ? KEY : over.key,
  } as unknown as AppConfigService);
}

function claims(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as {
    sub: string;
    name?: string;
    exp: number;
    nbf: number;
    video: Record<string, unknown>;
  };
}

describe('SfuTokenService.mint', () => {
  it('lives 120 seconds, names the identity and the room, and carries the public URL', async () => {
    const access = await service().mint({ identity: 'p_abc', room: 'ac_1', grant: 'participant' });
    expect(access.url).toBe('wss://rtc.example');
    const c = claims(access.token);
    expect(c.sub).toBe('p_abc');
    expect(c.exp - c.nbf).toBe(120);
    expect(c.video).toMatchObject({ roomJoin: true, room: 'ac_1' });
  });

  it('a participant publishes camera and microphone only, subscribes, and may never record', async () => {
    const { token } = await service().mint({ identity: 'p_a', room: 'ac_1', grant: 'participant' });
    const { video, name } = claims(token);
    expect(name).toBeUndefined();
    expect(video).toMatchObject({
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
      canPublishSources: ['camera', 'microphone'],
    });
    expect(video.hidden).toBeFalsy();
    for (const flag of ['canRecord', 'recorder', 'roomRecord', 'ingressAdmin', 'roomAdmin']) {
      expect(video[flag]).toBeFalsy();
    }
  });

  it('keeps the grants Swipe Live always had: a host publishes and does not subscribe, a viewer is hidden', async () => {
    const host = claims(
      (await service().mint({ identity: 'h_x', room: 'live', grant: 'liveHost', name: 'Ana' }))
        .token,
    );
    expect(host.name).toBe('Ana');
    expect(host.video).toMatchObject({
      roomJoin: true,
      room: 'live',
      canPublish: true,
      canPublishSources: ['camera', 'microphone'],
      canSubscribe: false,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    const viewer = claims(
      (await service().mint({ identity: 'v_x', room: 'live', grant: 'liveViewer' })).token,
    );
    expect(viewer.name).toBeUndefined();
    expect(viewer.video).toMatchObject({
      roomJoin: true,
      room: 'live',
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
      hidden: true,
    });
  });

  it('refuses to mint when the SFU is not configured', async () => {
    await expect(
      service({ configured: false }).mint({ identity: 'p', room: 'r', grant: 'participant' }),
    ).rejects.toThrow(/not configured/);
  });
});

describe('SfuTokenService.identity', () => {
  it('is the stable HMAC identity under the configured key', () => {
    expect(service().identity('p', 'ac_1', 'u1')).toBe(sfuIdentity(KEY, 'p', 'ac_1', 'u1'));
  });

  it('throws when SFU_IDENTITY_KEY is not set, never a guessable identity', () => {
    expect(() => service({ key: null }).identity('p', 'ac_1', 'u1')).toThrow(/SFU_IDENTITY_KEY/);
  });
});

describe('SfuTokenService.mint: guests of a Live', () => {
  it('a guest publishes camera and microphone, subscribes, is seen, and carries its name and slot', async () => {
    const { token } = await service().mint({
      identity: 'v_a',
      room: 'live',
      grant: 'liveGuest',
      name: 'Ana',
      metadata: '{"slot":2}',
    });
    const c = claims(token) as ReturnType<typeof claims> & { metadata?: string };
    expect(c.name).toBe('Ana');
    expect(c.metadata).toBe('{"slot":2}');
    expect(c.video).toMatchObject({
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
      canPublishSources: ['camera', 'microphone'],
    });
    expect(c.video.hidden).toBeFalsy();
  });

  it('a host with guests on camera subscribes, which a host alone does not', async () => {
    const { token } = await service().mint({
      identity: 'h_x',
      room: 'live',
      grant: 'liveHostWithGuests',
    });
    expect(claims(token).video).toMatchObject({ canPublish: true, canSubscribe: true });
  });
});
