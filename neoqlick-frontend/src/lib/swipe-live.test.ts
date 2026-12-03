import { describe, expect, it } from 'vitest';
import { isDeviceBusyError, switchTrack } from './media-switch';
import { liveRtcConfig, shouldKeepLivePeer } from './swipe-live';

const TURN = { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' };
const STUN = { urls: ['stun:s.example:3478'] };

describe('liveRtcConfig', () => {
  it('uses the policy the API sends', () => {
    expect(liveRtcConfig({ iceServers: [TURN], iceTransportPolicy: 'relay' })).toEqual({
      iceServers: [TURN],
      iceTransportPolicy: 'relay',
    });
    expect(liveRtcConfig({ iceServers: [], iceTransportPolicy: 'all' }).iceTransportPolicy).toBe(
      'all',
    );
  });

  it('an API that sends none: relay when a TURN entry has credentials, all otherwise', () => {
    expect(liveRtcConfig({ iceServers: [STUN, TURN] }).iceTransportPolicy).toBe('relay');
    expect(liveRtcConfig({ iceServers: [STUN] }).iceTransportPolicy).toBe('all');
    expect(liveRtcConfig({ iceServers: [] }).iceTransportPolicy).toBe('all');
    // A TURN url with no credentials cannot relay anything.
    expect(liveRtcConfig({ iceServers: [{ urls: ['turn:t.example'] }] }).iceTransportPolicy).toBe(
      'all',
    );
    expect(
      liveRtcConfig({
        iceServers: [{ urls: 'turns:t.example:5349', username: 'u', credential: 'c' }],
      }).iceTransportPolicy,
    ).toBe('relay');
  });
});

describe('shouldKeepLivePeer', () => {
  const peer = (connectionState: string, signalingState: string) =>
    ({ connectionState, signalingState }) as Pick<
      RTCPeerConnection,
      'connectionState' | 'signalingState'
    >;

  it('keeps a connected peer and one negotiating with a settled signaling state', () => {
    expect(shouldKeepLivePeer(peer('connected', 'stable'))).toBe(true);
    expect(shouldKeepLivePeer(peer('connecting', 'stable'))).toBe(true);
  });

  it('rebuilds a peer stuck waiting for an answer, failed, disconnected or closed', () => {
    expect(shouldKeepLivePeer(peer('new', 'have-local-offer'))).toBe(false);
    expect(shouldKeepLivePeer(peer('connecting', 'have-local-offer'))).toBe(false);
    expect(shouldKeepLivePeer(peer('failed', 'stable'))).toBe(false);
    expect(shouldKeepLivePeer(peer('disconnected', 'stable'))).toBe(false);
    expect(shouldKeepLivePeer(peer('closed', 'closed'))).toBe(false);
  });
});

describe('switchTrack', () => {
  const track = (name: string) => ({ name }) as unknown as MediaStreamTrack;
  const busy = Object.assign(new Error('busy'), { name: 'NotReadableError' });

  it('recognises the errors of a device that cannot start', () => {
    for (const name of ['NotReadableError', 'OverconstrainedError', 'AbortError']) {
      expect(isDeviceBusyError({ name })).toBe(true);
    }
    expect(isDeviceBusyError({ name: 'NotAllowedError' })).toBe(false);
    expect(isDeviceBusyError(null)).toBe(false);
  });

  it('returns the new track without touching the old one when it opens', async () => {
    const calls: string[] = [];
    const result = await switchTrack({
      open: async () => track('new'),
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(result).toMatchObject({ restored: false, released: false });
    expect(calls).toEqual([]);
  });

  it('frees the old track on a busy error and retries once', async () => {
    const calls: string[] = [];
    let attempt = 0;
    const result = await switchTrack({
      open: async () => {
        calls.push('open');
        if (attempt++ === 0) throw busy;
        return track('new');
      },
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(calls).toEqual(['open', 'release', 'open']);
    expect(result).toMatchObject({ restored: false, released: true });
  });

  it('restores the previous device when the retry fails too', async () => {
    const result = await switchTrack({
      open: async () => {
        throw busy;
      },
      release: () => undefined,
      restore: async () => track('old'),
    });
    expect(result).toMatchObject({ restored: true, released: true });
  });

  it('gives the error back when nothing can be opened, saying the old track is gone', async () => {
    const result = await switchTrack({
      open: async () => {
        throw busy;
      },
      release: () => undefined,
      restore: async () => {
        throw busy;
      },
    });
    expect(result).toMatchObject({ track: null, released: true, error: busy });
  });

  it('a refusal that is not busy leaves the old track alone and does not retry', async () => {
    const calls: string[] = [];
    const denied = Object.assign(new Error('no'), { name: 'NotAllowedError' });
    const result = await switchTrack({
      open: async () => {
        calls.push('open');
        throw denied;
      },
      release: () => calls.push('release'),
      restore: async () => track('old'),
    });
    expect(calls).toEqual(['open']);
    expect(result).toMatchObject({ track: null, released: false, error: denied });
  });
});
