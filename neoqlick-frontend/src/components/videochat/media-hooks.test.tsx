// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocalMediaRecovery } from './media-hooks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeTrack extends EventTarget {
  stop = vi.fn();
  enabled = true;
  readyState = 'live';
  constructor(readonly kind: string) {
    super();
  }
  getSettings() {
    return { deviceId: `${this.kind}-device` };
  }
  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
}

const makeStream = () => {
  const tracks = [new FakeTrack('video'), new FakeTrack('audio')];
  return {
    tracks,
    getTracks: () => [...tracks],
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    removeTrack: (track: FakeTrack) => tracks.splice(tracks.indexOf(track), 1),
    addTrack: (track: FakeTrack) => tracks.push(track),
  };
};

type Stream = ReturnType<typeof makeStream>;

/** Two rooms on one camera, like the 1:1 room and the group call during the switch of phase. */
function Rooms({
  stream,
  call,
  group,
  hold,
  recovered,
  replace,
}: {
  stream: Stream;
  call: boolean;
  group: boolean;
  hold?: () => boolean;
  recovered?: (kind: string) => void;
  replace?: (kind: string, track: MediaStreamTrack) => Promise<void>;
}) {
  const asStream = () => stream as unknown as MediaStream;
  const first = useLocalMediaRecovery({
    stream: asStream,
    replace: replace ?? (async () => undefined),
    enabled: () => true,
    hold,
    onRecovered: recovered,
    active: call,
  });
  const second = useLocalMediaRecovery({
    stream: asStream,
    replace: async () => undefined,
    enabled: () => true,
    active: group,
  });
  return (
    <p>
      call:{first.lost ?? '-'} group:{second.lost ?? '-'}
    </p>
  );
}

let root: Root;
let host: HTMLDivElement;
let opened: Stream[];
const gum = () => navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
const render = (props: Parameters<typeof Rooms>[0]) =>
  act(async () => {
    root.render(<Rooms {...props} />);
  });

beforeEach(() => {
  opened = [];
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        const made = makeStream();
        opened.push(made);
        return made;
      }),
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('a reopened track goes into the room', () => {
  it('is handed to the room with its kind, and is the one the stream keeps', async () => {
    const stream = makeStream();
    const handed: Array<[string, unknown]> = [];
    await render({
      stream,
      call: true,
      group: false,
      replace: async (kind, track) => {
        handed.push([kind, track]);
      },
    });
    await act(async () => stream.tracks[0]!.end());
    expect(handed).toHaveLength(1);
    expect(handed[0]![0]).toBe('video');
    expect(handed[0]![1]).toBe(opened[0]!.tracks[0]);
    expect(stream.tracks).toContain(opened[0]!.tracks[0]);
  });

  it('a room that refuses it does not stop the call: the track is still the stream’s', async () => {
    const stream = makeStream();
    await render({
      stream,
      call: true,
      group: false,
      replace: async () => {
        throw new Error('the room is gone');
      },
    });
    await act(async () => stream.tracks[0]!.end());
    expect(stream.tracks.filter((track) => track.kind === 'video')).toHaveLength(1);
    expect(stream.tracks.find((track) => track.kind === 'video')).toBe(opened[0]!.tracks[0]);
  });
});

describe('only one hook owns the recovery of a track', () => {
  it('a track that ends while both rooms are mounted is reopened once, and nothing leaks', async () => {
    const stream = makeStream();
    const dead = stream.tracks[0]!;
    // The group call took over; the room's hook is inactive but still mounted.
    await render({ stream, call: false, group: true });
    await act(async () => dead.end());
    expect(gum()).toHaveBeenCalledTimes(1);
    const videos = stream.tracks.filter((track) => track.kind === 'video');
    expect(videos).toHaveLength(1);
    expect(videos[0]).toBe(opened[0]!.tracks[0]);
    expect(dead.stop).toHaveBeenCalled();
    // Every track that was opened and is not in the stream is stopped (no camera light left on).
    for (const made of opened) {
      for (const track of made.tracks) {
        if (!stream.tracks.includes(track)) expect(track.stop).toHaveBeenCalled();
      }
    }
  });

  it('handing over from the room to the group stops the room from listening', async () => {
    const stream = makeStream();
    await render({ stream, call: true, group: false });
    await render({ stream, call: false, group: true });
    await act(async () => stream.tracks[0]!.end());
    expect(gum()).toHaveBeenCalledTimes(1);
  });

  it('the room that went inactive forgets its notice, so two alerts never show', async () => {
    const stream = makeStream();
    gum().mockRejectedValueOnce(new Error('gone'));
    await render({ stream, call: true, group: false });
    await act(async () => stream.tracks[0]!.end());
    expect(host.textContent).toContain('call:video');
    await render({ stream, call: false, group: true });
    expect(host.textContent).toContain('call:-');
  });

  it('a recovery that finishes after the room went inactive stops its new track', async () => {
    const stream = makeStream();
    let release: (() => void) | undefined;
    gum().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            const made = makeStream();
            opened.push(made);
            resolve(made);
          };
        }),
    );
    await render({ stream, call: true, group: false });
    await act(async () => stream.tracks[0]!.end());
    await render({ stream, call: false, group: false });
    await act(async () => release?.());
    expect(opened[0]!.tracks[0]!.stop).toHaveBeenCalled();
    expect(stream.tracks.includes(opened[0]!.tracks[0]!)).toBe(false);
  });

  it('a recovery that finishes after the room unmounted stops its new track and adds nothing', async () => {
    const stream = makeStream();
    const dead = stream.tracks[0]!;
    let release: (() => void) | undefined;
    gum().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            const made = makeStream();
            opened.push(made);
            resolve(made);
          };
        }),
    );
    await render({ stream, call: true, group: false });
    await act(async () => dead.end());
    // Leaving the group or closing the room: still active as far as its options say.
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => release?.());
    expect(opened[0]!.tracks[0]!.stop).toHaveBeenCalled();
    expect(stream.tracks.includes(opened[0]!.tracks[0]!)).toBe(false);
    expect(stream.tracks).toHaveLength(2);
    expect(stream.tracks[0]).toBe(dead);
    expect(dead.stop).not.toHaveBeenCalled();
  });
});

describe('a device swap in progress', () => {
  it('a swap that starts while a recovery waits for the camera takes over: the recovered track is stopped', async () => {
    const stream = makeStream();
    const dead = stream.tracks[0]!;
    let swapping = false;
    let release: (() => void) | undefined;
    gum().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => {
            const made = makeStream();
            opened.push(made);
            resolve(made);
          };
        }),
    );
    await render({ stream, call: true, group: false, hold: () => swapping });
    await act(async () => dead.end());
    swapping = true;
    await act(async () => release?.());
    expect(opened[0]!.tracks[0]!.stop).toHaveBeenCalled();
    expect(stream.tracks.includes(opened[0]!.tracks[0]!)).toBe(false);
  });

  it('holds the recovery: the room stops the old track before the new one is open', async () => {
    const stream = makeStream();
    let swapping = true;
    await render({ stream, call: true, group: false, hold: () => swapping });
    stream.tracks[0]!.readyState = 'ended';
    await act(async () => stream.tracks[0]!.dispatchEvent(new Event('ended')));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(gum()).not.toHaveBeenCalled();
    swapping = false;
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(gum()).toHaveBeenCalledTimes(1);
  });
});

describe('after a recovery', () => {
  it('tells the room, so it can attach the stream to its video elements again', async () => {
    const stream = makeStream();
    const recovered = vi.fn();
    await render({ stream, call: true, group: false, recovered });
    await act(async () => stream.tracks[0]!.end());
    expect(recovered).toHaveBeenCalledWith('video', opened[0]!.tracks[0]);
  });
});
