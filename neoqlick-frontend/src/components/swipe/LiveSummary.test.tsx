// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaEvents } from '@/lib/live-media';
import { LiveStudio } from './LiveStudio';

/*
 * What the host reads when their Live ends ("After the Live"): the ordinary ended page at once,
 * the lines under it when they come. The words are the keys, as in the other screen tests.
 */
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? `${namespace}.${key}` : `${namespace}.${key}:${values.count}`,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, prefetch: _prefetch, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as React.ReactNode}
    </a>
  ),
}));

const room = vi.hoisted(() => ({
  events: null as null | LiveMediaEvents,
  opened: 0,
  checkSilence: vi.fn<() => Promise<boolean | null>>(),
}));
vi.mock('@/lib/live-media', () => ({
  broadcastLive: (_access: unknown, _source: unknown, events: LiveMediaEvents) => {
    room.events = events;
    room.opened += 1;
    return {
      close: vi.fn(),
      replaceVideo: vi.fn(async () => {}),
      applyOff: vi.fn(async () => {}),
      sync: vi.fn(),
      checkSilence: room.checkSilence,
    };
  },
  watchLive: () => ({}),
  soundRefused: () => false,
}));

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static made = 0;
  static last: FakeSocket;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.made += 1;
    FakeSocket.last = this;
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
  }
}

const ID = '11111111-1111-4111-8111-111111111111';
const CARD = {
  id: ID,
  title: '',
  audience: 'DECK' as const,
  viewerCount: 0,
  startedAt: '2026-12-03T00:00:00.000Z',
  fromMatch: false,
  mine: true,
  host: { nickname: 'Host_1', verified: false, photoId: null },
};
const TICKET = {
  ticket: 't',
  expiresIn: 30,
  role: 'host' as const,
  livekit: { url: 'wss://rtc.test', token: 'media-token' },
};

let host: HTMLElement;
let root: Root;
const getUserMedia = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  FakeSocket.made = 0;
  room.opened = 0;
  room.events = null;
  room.checkSilence.mockReset().mockResolvedValue(true);
  vi.stubGlobal('WebSocket', FakeSocket);
  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn().mockResolvedValue(undefined),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    writable: true,
    value: null,
  });
  const track = { stop: vi.fn(), enabled: true, kind: 'video', readyState: 'live' };
  getUserMedia.mockReset().mockImplementation(async () => ({
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  }));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const byName = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>('button, a')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === `Swipe.live.${name}`,
  );
const press = (element: HTMLElement | undefined) =>
  act(async () => {
    element!.focus();
    element!.click();
  });
const say = (message: Record<string, unknown>) =>
  act(async () => FakeSocket.last.onmessage?.({ data: JSON.stringify(message) }));
const dialog = () => host.querySelector('dialog');
const text = () => host.textContent ?? '';

const SUMMARY = {
  duration: 4320,
  watchers: 12,
  peakViewers: 5,
  hearts: 0,
  comments: 9,
  newMatches: 0,
};
const START = vi.fn();
const END = vi.fn();
const SUMMARY_ACTION = vi.fn();

async function render(props: Partial<React.ComponentProps<typeof LiveStudio>> = {}) {
  START.mockReset().mockResolvedValue({ ok: true, stream: CARD, ticket: TICKET });
  END.mockReset().mockResolvedValue({ ok: true });
  SUMMARY_ACTION.mockReset().mockResolvedValue({ ok: true, summary: SUMMARY });
  await act(async () =>
    root.render(
      <LiveStudio
        locale="es"
        nickname="Host_1"
        blur={false}
        startAction={START}
        endAction={END}
        summaryAction={SUMMARY_ACTION}
        {...props}
      />,
    ),
  );
}

async function goLive() {
  await act(async () =>
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await say({ type: 'ready', viewers: [] });
}

async function endByButton() {
  await press(byName('studio.end'));
  await press(byName('studio.end', dialog()!));
}

const home = () => host.querySelector<HTMLAnchorElement>('a[href="/swipe/live"]');
const status = () => host.querySelector('output');
const rows = () => [...host.querySelectorAll('output li')].map((li) => li.textContent);
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

describe('every way a Live ends for its host', () => {
  it.each([
    ['they end it', () => endByButton()],
    [
      'the team, the connection or another device end it (the room says so)',
      () => say({ type: 'ended' }),
    ],
  ])('%s: the ordinary page first, then the lines under it', async (_name, end) => {
    await render();
    await goLive();
    const cameraTrack = (await getUserMedia.mock.results[0]!.value).getTracks()[0];
    let release!: (value: unknown) => void;
    SUMMARY_ACTION.mockReturnValueOnce(new Promise((resolve) => void (release = resolve)));
    await end();
    // The camera is off before the page appears, and the page does not wait for the summary.
    expect(cameraTrack.stop).toHaveBeenCalled();
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.studio.endedTitle');
    expect(text()).toContain('Swipe.live.studio.endedBody');
    expect(SUMMARY_ACTION).toHaveBeenCalledExactlyOnceWith(ID);
    expect(rows()).toEqual([]);
    const button = home()!;
    const title = host.querySelector('h1');
    expect(button.textContent).toBe('Swipe.live.backToDirectory');
    expect(document.activeElement).toBe(title);

    await act(async () => release({ ok: true, summary: SUMMARY }));
    // The lines come in under the button: it is the same element, in the same place.
    expect(home()).toBe(button);
    expect(host.querySelector('h1')).toBe(title);
    expect(button.textContent).toBe('Swipe.live.summary.done');
    expect(rows()).toEqual([
      'Swipe.live.summary.length1 h 12 min',
      'Swipe.live.summary.people:1212',
      'Swipe.live.summary.peak5',
      'Swipe.live.summary.comments:99',
    ]);
    // The lines are in the one region that is read out, and nothing is drawn but text.
    expect(status()!.querySelector('svg, img, canvas, button')).toBeNull();
  });

  it('a Live nobody came to says so, in the place of the people', async () => {
    await render();
    SUMMARY_ACTION.mockResolvedValue({
      ok: true,
      summary: { duration: 30, watchers: 0, peakViewers: 0, hearts: 0, comments: 0, newMatches: 0 },
    });
    await goLive();
    await say({ type: 'ended' });
    expect(rows()).toEqual(['Swipe.live.summary.length30 s', 'Swipe.live.summary.nobody']);
  });

  it('asks again once when the API had not finished ending, and shows what the second answer says', async () => {
    await render();
    SUMMARY_ACTION.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({
      ok: true,
      summary: SUMMARY,
    });
    await goLive();
    await say({ type: 'ended' });
    expect(rows()).toEqual([]);
    await wait(1500);
    expect(SUMMARY_ACTION).toHaveBeenCalledTimes(2);
    expect(rows()).toHaveLength(4);
  });

  it.each([
    ['a failure or a 404', () => SUMMARY_ACTION.mockResolvedValue({ ok: false })],
    ['a rejected action (no network)', () => SUMMARY_ACTION.mockRejectedValue(new TypeError('x'))],
  ])('%s twice leaves the ordinary ended page, and asks no more', async (_name, setUp) => {
    await render();
    setUp();
    await goLive();
    await say({ type: 'ended' });
    await wait(1500);
    await wait(10_000);
    expect(SUMMARY_ACTION).toHaveBeenCalledTimes(2);
    expect(rows()).toEqual([]);
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.studio.endedTitle');
    expect(text()).toContain('Swipe.live.studio.endedBody');
    expect(home()!.textContent).toBe('Swipe.live.backToDirectory');
  });

  it('an API or a website without the action leaves the ordinary page', async () => {
    await render({ summaryAction: undefined });
    await goLive();
    await say({ type: 'ended' });
    expect(rows()).toEqual([]);
    expect(home()!.textContent).toBe('Swipe.live.backToDirectory');
  });

  it('a practice has no summary and asks for none', async () => {
    await render({ canPractice: true });
    START.mockResolvedValue({ ok: true, stream: { ...CARD, practice: true }, ticket: TICKET });
    await press(byName('practice.more'));
    await press(byName('practice.start', dialog()!));
    await say({ type: 'ready', practice: true, viewers: [] });
    await press(byName('practice.end'));
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.practice.ended');
    expect(SUMMARY_ACTION).not.toHaveBeenCalled();
    expect(status()).toBeNull();
  });

  it('leaving the page before the answer sets nothing and asks no more', async () => {
    await render();
    SUMMARY_ACTION.mockResolvedValue({ ok: false });
    await goLive();
    await say({ type: 'ended' });
    await act(async () => root.unmount());
    await wait(5000);
    expect(SUMMARY_ACTION).toHaveBeenCalledTimes(1);
    root = createRoot(host);
  });
});
