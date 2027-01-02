// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));

vi.mock('@/lib/videochat-media', async () => import('./fake-call-media'));
vi.mock('@/components/layout/ErrorReporter', () => ({ reportBrowserError: () => undefined }));

import {
  GroupCall,
  type GroupEvent,
  type GroupPress,
  type GroupRoomHandle,
  type GroupState,
} from './GroupCall';
import { groups, MEDIA, resetFakeMedia } from './fake-call-media';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let handler: ((event: GroupEvent) => void) | null;
const send = vi.fn<(message: object) => boolean>();
const onPress = vi.fn<(press: GroupPress) => boolean>();

const noTranslation = {
  supported: false,
  on: false,
  setOn: () => undefined,
  translate: async () => null,
};

const ANA = { nickname: 'Ana', gender: null, country: null, language: null } as const;
const BO = { nickname: 'Bo', gender: null, country: null, language: null } as const;
const state = (patch: Partial<GroupState> = {}): GroupState => ({
  groupId: 'g',
  self: 's',
  members: [],
  media: MEDIA,
  identities: {},
  ...patch,
});
const giveUp = vi.fn();

function screen(
  group: GroupState,
  reconnecting = false,
  micOn = true,
  handle?: { current: GroupRoomHandle | null },
) {
  return (
    <GroupCall
      group={group}
      send={send}
      onPress={onPress}
      subscribe={(next) => {
        handler = next;
        return () => {
          handler = null;
        };
      }}
      stream={null}
      translation={noTranslation}
      micOn={micOn}
      camOn
      onToggleMic={() => undefined}
      onToggleCam={() => undefined}
      onLeave={() => undefined}
      onGiveUp={giveUp}
      mirror={false}
      reconnecting={reconnecting}
      handle={handle}
    />
  );
}

async function open(reconnecting = false) {
  await act(async () => {
    root.render(screen(state(), reconnecting));
  });
  await act(async () =>
    handler?.({ type: 'group-joined', member: { memberId: 'm1', profile: ANA } }),
  );
}

const press = (label: string) =>
  act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === label)?.click();
  });

const submit = () =>
  act(async () => {
    host
      .querySelector('dialog form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

const text = () => host.querySelector('dialog')?.textContent ?? '';

beforeEach(() => {
  resetFakeMedia();
  giveUp.mockReset();
  send.mockReset();
  onPress.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the group screen hands blocks and reports to the room', () => {
  it('Block of a member is handed over by their member id', async () => {
    onPress.mockReturnValue(true);
    await open();
    await press('block');
    expect(onPress).toHaveBeenCalledWith({ kind: 'block', memberId: 'm1' });
    expect(send).not.toHaveBeenCalled();
  });

  it('a report is handed over with its reason, and says nothing more when it went out', async () => {
    onPress.mockReturnValue(true);
    await open();
    await press('report');
    await submit();
    expect(onPress).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'report', memberId: 'm1', reason: 'MINOR' }),
    );
    expect(text()).not.toContain('reportNotSent');
  });

  it('a report that did not go out stays in its dialog, with the reason, and says so', async () => {
    onPress.mockReturnValue(false);
    await open();
    await press('report');
    await submit();
    expect(text()).toContain('reportNotSent');
  });
});

describe('a lost socket keeps the group on screen', () => {
  const tile = () => host.textContent ?? '';
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === label) as
      HTMLButtonElement | undefined;

  it('a member whose socket closed shows Reconnecting until they are back, and stays in the group', async () => {
    await open();
    await act(async () => handler?.({ type: 'group-reconnecting', memberId: 'm1' }));
    expect(tile()).toContain('tileReconnecting');
    expect(tile()).toContain('Ana');
    await act(async () => handler?.({ type: 'group-back', memberId: 'm1' }));
    expect(tile()).not.toContain('tileReconnecting');
    expect(tile()).toContain('Ana');
  });

  it('a member who left is not shown as reconnecting any more', async () => {
    await open();
    await act(async () => handler?.({ type: 'group-reconnecting', memberId: 'm1' }));
    await act(async () => handler?.({ type: 'group-left', memberId: 'm1' }));
    expect(tile()).not.toContain('tileReconnecting');
    expect(tile()).not.toContain('Ana');
  });

  it('while our own socket is down block, report, invite and chat wait', async () => {
    await open(true);
    expect(button('block')!.disabled).toBe(true);
    expect(button('report')!.disabled).toBe(true);
    expect(button('invite')!.disabled).toBe(true);
    const form = host.querySelector('form')!;
    const input = form.querySelector('input')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(input, 'hello');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('with the socket up the same buttons work', async () => {
    await open(false);
    expect(button('block')!.disabled).toBe(false);
    expect(button('report')!.disabled).toBe(false);
  });
});

describe("the group's room", () => {
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    send.mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const tokenRequests = () =>
    send.mock.calls.filter(([message]) => (message as { type: string }).type === 'media-token');

  it('joins once with the token of `group`, and leaves it when the screen goes, never touching the camera', async () => {
    await open();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.access).toEqual(MEDIA);
    await act(async () => root.render(screen(state({ identities: { p_1: 'm1' } }))));
    expect(groups).toHaveLength(1);
    await act(async () => root.unmount());
    expect(groups[0]!.closed).toBe(true);
    // Unmounted once: the afterEach unmounts again.
    root = createRoot(host);
  });

  it('a tile is the member whose identity the server named, and none of another', async () => {
    await act(async () => {
      root.render(
        screen(
          state({
            members: [
              { memberId: 'm1', profile: ANA },
              { memberId: 'm2', profile: BO },
            ],
            identities: { p_ana: 'm1', p_bo: 'm2' },
          }),
        ),
      );
    });
    const view = groups[0]!.view;
    const ana = view.seatOf('p_ana');
    const bo = view.seatOf('p_bo');
    expect(ana).not.toBeNull();
    expect(bo).not.toBeNull();
    expect(ana).not.toBe(bo);
    // Somebody the server has not named has no tile.
    expect(view.seatOf('p_stranger')).toBeNull();
    // Each tile's element is the one of its place.
    const videos = host.querySelectorAll('li video');
    expect(view.video(ana!)).not.toBeNull();
    expect(view.video(bo!)).not.toBe(view.video(ana!));
    expect(videos.length).toBeGreaterThanOrEqual(2);
    // The tile of Ana says it is connecting until the room says she is there.
    expect(host.textContent).toContain('connecting');
    await act(async () => groups[0]!.events.onPeople([{ slot: ana!, picture: true }]));
    expect(host.textContent?.match(/connecting/g)).toHaveLength(1);
  });

  it('a new identity list after the first render reaches the room (the members are mapped when it comes)', async () => {
    await act(async () => {
      root.render(screen(state({ members: [{ memberId: 'm1', profile: ANA }] })));
    });
    expect(groups[0]!.view.seatOf('p_ana')).toBeNull();
    await act(async () => {
      root.render(
        screen(state({ members: [{ memberId: 'm1', profile: ANA }], identities: { p_ana: 'm1' } })),
      );
    });
    expect(groups[0]!.view.seatOf('p_ana')).not.toBeNull();
    expect(groups[0]!.sync).toHaveBeenCalled();
  });

  it('a lost room asks for a new token, joins with the answer, and the old room is left', async () => {
    await open();
    await act(async () => groups[0]!.events.onLost('dropped'));
    expect(groups[0]!.closed).toBe(true);
    await wait(0);
    expect(tokenRequests()).toHaveLength(1);
    await act(async () =>
      handler?.({ type: 'media-token', media: { url: MEDIA.url, token: 'two' } }),
    );
    expect(groups).toHaveLength(2);
    expect(groups[1]!.access.token).toBe('two');
    // An answer nobody asked for joins nothing.
    await act(async () =>
      handler?.({ type: 'media-token', media: { url: MEDIA.url, token: 'late' } }),
    );
    expect(groups).toHaveLength(2);
  });

  it('events of a room that was left are not heard', async () => {
    await open();
    const old = groups[0]!;
    await act(async () => old.events.onLost('dropped'));
    await wait(0);
    await act(async () =>
      handler?.({ type: 'media-token', media: { url: MEDIA.url, token: 'two' } }),
    );
    await act(async () => old.events.onLost('dropped'));
    await wait(10_000);
    // Only the one request of the first loss: the old room's second word changed nothing.
    expect(tokenRequests()).toHaveLength(1);
  });

  it('a token asked for while our own socket is down is asked for when it is back', async () => {
    send.mockReturnValue(false);
    await open(true);
    await act(async () => groups[0]!.events.onLost('dropped'));
    await wait(0);
    expect(tokenRequests()).toHaveLength(1);
    send.mockReturnValue(true);
    await act(async () =>
      root.render(screen(state({ members: [{ memberId: 'm1', profile: ANA }] }), false)),
    );
    expect(tokenRequests()).toHaveLength(2);
  });

  it('a token that is denied, a room that is replaced and waits that run out give the group up', async () => {
    await open();
    await act(async () => groups[0]!.events.onLost('dropped'));
    await wait(0);
    await act(async () => handler?.({ type: 'error', code: 'media-denied' }));
    expect(giveUp).toHaveBeenCalledTimes(1);

    giveUp.mockReset();
    await act(async () => groups[0]!.events.onLost('replaced'));
    // The first room was already lost above: a replaced one is heard only while it is the room.
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('a busy media server is tried again at the next wait, and the waits running out give up', async () => {
    await open();
    await act(async () => groups[0]!.events.onLost('dropped'));
    await wait(0);
    await act(async () => handler?.({ type: 'error', code: 'media-unavailable' }));
    await wait(2_000);
    expect(tokenRequests()).toHaveLength(2);
    // Nobody answers the next tries: after the last wait the group is given up.
    await wait(80_000);
    expect(tokenRequests()).toHaveLength(5);
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('a room replaced by the same person elsewhere leaves the group', async () => {
    await open();
    await act(async () => groups[0]!.events.onLost('replaced'));
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('what the person turned off is told to the room when it changes', async () => {
    await act(async () => root.render(screen(state(), false, true)));
    groups[0]!.applyOff.mockClear();
    await act(async () => root.render(screen(state(), false, false)));
    expect(groups[0]!.applyOff).toHaveBeenCalled();
  });

  it('a browser that keeps the sound off gets a tap, which asks the room for it', async () => {
    await open();
    await act(async () => groups[0]!.events.onSoundBlocked());
    await press('tapToHear');
    expect(groups[0]!.unmute).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('tapToHear');
  });

  it('hands the page a way to put a new camera and microphone in the current room', async () => {
    const handle: { current: GroupRoomHandle | null } = { current: null };
    await act(async () => root.render(screen(state(), false, true, handle)));
    const camera = {} as MediaStreamTrack;
    const microphone = {} as MediaStreamTrack;
    await handle.current!.replaceVideo(camera);
    await handle.current!.replaceAudio(microphone);
    handle.current!.sync();
    expect(groups[0]!.replaceVideo).toHaveBeenCalledWith(camera);
    expect(groups[0]!.replaceAudio).toHaveBeenCalledWith(microphone);
    expect(groups[0]!.sync).toHaveBeenCalled();
    // After a rejoin the same handle reaches the new room.
    await act(async () => groups[0]!.events.onLost('dropped'));
    await wait(0);
    await act(async () =>
      handler?.({ type: 'media-token', media: { url: MEDIA.url, token: 'two' } }),
    );
    await handle.current!.replaceVideo(camera);
    expect(groups[1]!.replaceVideo).toHaveBeenCalledWith(camera);
    await act(async () => root.unmount());
    expect(handle.current).toBeNull();
    root = createRoot(host);
  });

  it('a roster after a resume replaces who is in the group', async () => {
    await open();
    expect(host.textContent).toContain('Ana');
    await act(async () =>
      handler?.({
        type: 'group-roster',
        groupId: 'g',
        self: 's',
        members: [{ memberId: 'm2', profile: BO }],
      }),
    );
    expect(host.textContent).not.toContain('Ana');
    expect(host.textContent).toContain('Bo');
  });
});
