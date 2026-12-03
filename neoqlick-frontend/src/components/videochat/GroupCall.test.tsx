// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
}));

import { GROUP_LINK_RESTART_MAX, GroupCall, type GroupEvent, type GroupPress } from './GroupCall';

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

async function open(reconnecting = false) {
  await act(async () => {
    root.render(
      <GroupCall
        group={{ groupId: 'g', self: 's', members: [] }}
        send={send}
        onPress={onPress}
        subscribe={(next) => {
          handler = next;
          return () => {
            handler = null;
          };
        }}
        stream={null}
        ice={() => ({ iceServers: [], iceTransportPolicy: 'all' })}
        translation={noTranslation}
        micOn
        camOn
        onToggleMic={() => undefined}
        onToggleCam={() => undefined}
        onLeave={() => undefined}
        mirror={false}
        reconnecting={reconnecting}
      />,
    );
  });
  await act(async () =>
    handler?.({
      type: 'group-joined',
      member: {
        memberId: 'm1',
        profile: { nickname: 'Ana', gender: null, country: null, language: null },
      },
    }),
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

  it('a link that keeps failing gives up after a few restarts, and a connected one starts over', async () => {
    const created: Array<{
      connectionState: string;
      offers: number;
      onconnectionstatechange: (() => void) | null;
    }> = [];
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        connectionState = 'new';
        offers = 0;
        remoteDescription = null;
        onconnectionstatechange: (() => void) | null = null;
        constructor() {
          created.push(this);
        }
        addTrack() {}
        close() {}
        async createOffer() {
          this.offers += 1;
          return { type: 'offer', sdp: 'o' };
        }
        async setLocalDescription() {}
      },
    );
    try {
      await act(async () => {
        root.render(
          <GroupCall
            group={{
              groupId: 'g',
              self: 's',
              members: [
                {
                  memberId: 'm1',
                  profile: { nickname: 'Ana', gender: null, country: null, language: null },
                },
              ],
            }}
            send={send}
            onPress={onPress}
            subscribe={(next) => {
              handler = next;
              return () => {
                handler = null;
              };
            }}
            stream={null}
            ice={() => ({ iceServers: [], iceTransportPolicy: 'all' })}
            translation={noTranslation}
            micOn
            camOn
            onToggleMic={() => undefined}
            onToggleCam={() => undefined}
            onLeave={() => undefined}
            mirror={false}
            reconnecting={false}
          />,
        );
      });
      const pc = created[0]!;
      const fail = async () =>
        act(async () => {
          pc.connectionState = 'failed';
          pc.onconnectionstatechange?.();
        });
      const first = pc.offers;
      for (let i = 0; i < 5; i += 1) await fail();
      expect(pc.offers - first).toBe(GROUP_LINK_RESTART_MAX);
      // Back to connected: the count starts over.
      await act(async () => {
        pc.connectionState = 'connected';
        pc.onconnectionstatechange?.();
      });
      await fail();
      expect(pc.offers - first).toBe(GROUP_LINK_RESTART_MAX + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('on group-back the member who made that link offers again; the other does not', async () => {
    const created: Array<{ connectionState: string; offers: number }> = [];
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        connectionState = 'failed';
        offers = 0;
        remoteDescription = null;
        constructor() {
          created.push(this);
        }
        addTrack() {}
        close() {}
        async createOffer() {
          this.offers += 1;
          return { type: 'offer', sdp: 'o' };
        }
        async setLocalDescription() {}
      },
    );
    try {
      // Arrival: an offer to each member inside (we made that link's offer).
      await act(async () => {
        root.render(
          <GroupCall
            group={{
              groupId: 'g',
              self: 's',
              members: [
                {
                  memberId: 'm1',
                  profile: { nickname: 'Ana', gender: null, country: null, language: null },
                },
              ],
            }}
            send={send}
            onPress={onPress}
            subscribe={(next) => {
              handler = next;
              return () => {
                handler = null;
              };
            }}
            stream={null}
            ice={() => ({ iceServers: [], iceTransportPolicy: 'all' })}
            translation={noTranslation}
            micOn
            camOn
            onToggleMic={() => undefined}
            onToggleCam={() => undefined}
            onLeave={() => undefined}
            mirror={false}
            reconnecting={false}
          />,
        );
      });
      // A member who joined after us made the offer to us: that link is not ours to offer on.
      await act(async () =>
        handler?.({
          type: 'group-joined',
          member: {
            memberId: 'm2',
            profile: { nickname: 'Bo', gender: null, country: null, language: null },
          },
        }),
      );
      await act(async () =>
        handler?.({
          type: 'group-signal',
          from: 'm2',
          data: { sdp: { type: 'offer', sdp: 'x' } },
        }),
      );
      const before = created.map((pc) => pc.offers);
      await act(async () => handler?.({ type: 'group-reconnecting', memberId: 'm1' }));
      await act(async () => handler?.({ type: 'group-back', memberId: 'm1' }));
      await act(async () => handler?.({ type: 'group-back', memberId: 'm2' }));
      const after = created.map((pc) => pc.offers);
      // The link of m1 (ours) offered once more; the link of m2 (theirs) did not.
      expect(after[0]).toBe(before[0]! + 1);
      expect(after.slice(1)).toEqual(before.slice(1));
      expect(
        send.mock.calls.filter(
          ([m]) =>
            (m as { type: string; to?: string }).to === 'm1' && JSON.stringify(m).includes('"sdp"'),
        ).length,
      ).toBeGreaterThanOrEqual(2);
    } finally {
      vi.unstubAllGlobals();
    }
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
