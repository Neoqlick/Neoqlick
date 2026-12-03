import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applySenderCaps,
  callCaps,
  GROUP_CAPS,
  normalizeIce,
  reacquireTrack,
  REMOTE_MUTE_MS,
  rtcConfiguration,
  watchRemoteVideo,
} from './relay-media';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('normalizeIce and rtcConfiguration', () => {
  const stun = { urls: ['stun:t:3478'] };
  const turn = {
    urls: ['turn:t:3479', 'stun:t:3478'],
    username: '1900000000:abc',
    credential: 'x',
  };

  it('drops STUN and credential-less entries under the relay policy', () => {
    const ice = normalizeIce([stun, turn], 'relay');
    expect(ice.iceServers).toEqual([{ ...turn, urls: ['turn:t:3479'] }]);
    expect(ice.iceTransportPolicy).toBe('relay');
  });

  it('keeps everything under "all" (development without TURN)', () => {
    expect(normalizeIce([stun], 'all').iceServers).toEqual([stun]);
  });

  it('infers the policy when the server sent none', () => {
    expect(normalizeIce([stun, turn]).iceTransportPolicy).toBe('relay');
    expect(normalizeIce([stun]).iceTransportPolicy).toBe('all');
  });

  it('builds every connection with the policy and max-bundle', () => {
    expect(rtcConfiguration(normalizeIce([turn], 'relay'))).toEqual({
      iceServers: [{ ...turn, urls: ['turn:t:3479'] }],
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
    });
  });
});

describe('sender caps', () => {
  const sender = (kind: string, height = 720) => {
    const state = { encodings: [] as Array<Record<string, number>> };
    return {
      state,
      track: { kind, getSettings: () => ({ height }) },
      getParameters: () => state,
      setParameters: vi.fn(async () => undefined),
    };
  };
  const connection = (...senders: ReturnType<typeof sender>[]) =>
    ({ getSenders: () => senders }) as unknown as RTCPeerConnection;

  it('caps a 1:1 video sender by pointer and leaves audio alone', async () => {
    const video = sender('video');
    const audio = sender('audio');
    await applySenderCaps(connection(video, audio), callCaps(false));
    expect(video.state.encodings[0]).toEqual({ maxBitrate: 800_000, maxFramerate: 24 });
    expect(audio.state.encodings).toEqual([]);
    const phone = sender('video');
    await applySenderCaps(connection(phone), callCaps(true));
    expect(phone.state.encodings[0]).toEqual({ maxBitrate: 500_000, maxFramerate: 24 });
  });

  it('scales a group link towards 360p and never up', async () => {
    const big = sender('video', 720);
    const small = sender('video', 240);
    await applySenderCaps(connection(big, small), GROUP_CAPS);
    expect(big.state.encodings[0]).toEqual({
      maxBitrate: 300_000,
      maxFramerate: 15,
      scaleResolutionDownBy: 2,
    });
    expect(small.state.encodings[0]!.scaleResolutionDownBy).toBe(1);
  });

  it('ignores a browser that refuses the parameters', async () => {
    const video = sender('video');
    video.setParameters.mockRejectedValue(new Error('no'));
    await expect(applySenderCaps(connection(video), callCaps(false))).resolves.toBeUndefined();
  });
});

describe('reacquireTrack', () => {
  const stubMedia = (getUserMedia: ReturnType<typeof vi.fn>) =>
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });

  it('opens the same device by id, with the video caps', async () => {
    const track = { kind: 'video', stop: vi.fn() };
    const getUserMedia = vi.fn(async () => ({
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
      getTracks: () => [track],
    }));
    stubMedia(getUserMedia);
    expect(await reacquireTrack('video', 'cam1')).toBe(track);
    expect(getUserMedia).toHaveBeenCalledWith({
      video: {
        width: { ideal: 640, max: 1280 },
        height: { ideal: 480, max: 720 },
        frameRate: { ideal: 24, max: 30 },
        deviceId: { exact: 'cam1' },
      },
      audio: false,
    });
  });

  it('resolves null when the device does not come back', async () => {
    stubMedia(vi.fn().mockRejectedValue(new Error('gone')));
    expect(await reacquireTrack('audio', 'mic1')).toBeNull();
  });

  describe.each(['OverconstrainedError', 'NotFoundError'])('a device that is gone (%s)', (name) => {
    const gone = () => Object.assign(new Error('gone'), { name });
    const stream = (track: object) => ({
      getVideoTracks: () => [track],
      getAudioTracks: () => [track],
      getTracks: () => [track],
    });

    it('falls back once to the default device', async () => {
      const track = { kind: 'video', stop: vi.fn() };
      const getUserMedia = vi.fn().mockRejectedValueOnce(gone()).mockResolvedValue(stream(track));
      stubMedia(getUserMedia);
      expect(await reacquireTrack('video', 'unplugged')).toBe(track);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(getUserMedia.mock.calls[1]![0].video.deviceId).toBeUndefined();
    });

    it('opens the default microphone with plain audio', async () => {
      const track = { kind: 'audio', stop: vi.fn() };
      const getUserMedia = vi.fn().mockRejectedValueOnce(gone()).mockResolvedValue(stream(track));
      stubMedia(getUserMedia);
      expect(await reacquireTrack('audio', 'mic1')).toBe(track);
      expect(getUserMedia.mock.calls[1]![0]).toEqual({ audio: true, video: false });
    });

    it('tries only twice, and resolves null when the default fails too', async () => {
      const getUserMedia = vi.fn().mockRejectedValue(gone());
      stubMedia(getUserMedia);
      expect(await reacquireTrack('video', 'unplugged')).toBeNull();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
    });
  });

  it('does not fall back on a refusal (permission), nor without a device id', async () => {
    const denied = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    stubMedia(denied);
    expect(await reacquireTrack('video', 'cam1')).toBeNull();
    expect(denied).toHaveBeenCalledTimes(1);
    const missing = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('no'), { name: 'NotFoundError' }));
    stubMedia(missing);
    expect(await reacquireTrack('video', undefined)).toBeNull();
    expect(missing).toHaveBeenCalledTimes(1);
  });
});

describe('watchRemoteVideo', () => {
  const remote = () => {
    const track = Object.assign(new EventTarget(), { kind: 'video' });
    const stream = Object.assign(new EventTarget(), { getVideoTracks: () => [track] });
    return { track, stream: stream as unknown as MediaStream & EventTarget };
  };

  it('reports paused after the mute lasted, resumed on unmute', () => {
    vi.useFakeTimers();
    const { track, stream } = remote();
    const seen: boolean[] = [];
    watchRemoteVideo(stream, (paused) => seen.push(paused));
    track.dispatchEvent(new Event('mute'));
    vi.advanceTimersByTime(REMOTE_MUTE_MS - 1);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([true]);
    track.dispatchEvent(new Event('unmute'));
    expect(seen).toEqual([true, false]);
  });

  it('a short mute and a cleanup report nothing', () => {
    vi.useFakeTimers();
    const { track, stream } = remote();
    const seen: boolean[] = [];
    const stop = watchRemoteVideo(stream, (paused) => seen.push(paused));
    track.dispatchEvent(new Event('mute'));
    stop();
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual([]);
  });

  it('watches a video track that arrives after the stream', () => {
    vi.useFakeTimers();
    const stream = new EventTarget() as unknown as MediaStream & EventTarget;
    (stream as unknown as { getVideoTracks: () => unknown[] }).getVideoTracks = () => [];
    const seen: boolean[] = [];
    watchRemoteVideo(stream, (paused) => seen.push(paused));
    const track = Object.assign(new EventTarget(), { kind: 'video' });
    stream.dispatchEvent(Object.assign(new Event('addtrack'), { track }));
    track.dispatchEvent(new Event('mute'));
    vi.advanceTimersByTime(REMOTE_MUTE_MS);
    expect(seen).toEqual([true]);
  });
});
