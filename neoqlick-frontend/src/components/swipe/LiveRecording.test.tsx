// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaEvents } from '@/lib/live-media';
import { forgetRecordChoice } from '@/lib/live-recording';
import { LiveStudio } from './LiveStudio';

/*
 * What the host's page says and sends about recording a Live: "More", the three sentences by the
 * start button, what is sent to the start and to "Go live", the word while the recorder runs, "Not
 * recorded right now", and the ended page. The words are the keys, as in the other screen tests.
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
  forgetRecordChoice();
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

const BLOCKED = {
  getItem: () => {
    throw new Error('denied');
  },
  setItem: () => {
    throw new Error('denied');
  },
  removeItem: () => {
    throw new Error('denied');
  },
};
const START = vi.fn();
const END = vi.fn();
const SUMMARY_ACTION = vi.fn();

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

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

const GO = vi.fn();
const CARD_RECORDED = { ...CARD, record: true };
const PRACTICE = { ...CARD, practice: true };

async function open(props: Partial<React.ComponentProps<typeof LiveStudio>> = {}) {
  START.mockReset().mockResolvedValue({ ok: true, stream: CARD_RECORDED, ticket: TICKET });
  END.mockReset().mockResolvedValue({ ok: true });
  GO.mockReset().mockResolvedValue({ ok: true, stream: CARD_RECORDED });
  SUMMARY_ACTION.mockReset().mockResolvedValue({ ok: false });
  await act(async () =>
    root.render(
      <LiveStudio
        locale="en"
        nickname="Host_1"
        blur={false}
        canRecord
        canPractice
        startAction={START}
        endAction={END}
        goAction={GO}
        summaryAction={SUMMARY_ACTION}
        {...props}
      />,
    ),
  );
}

const sentence = () => host.querySelector('#live-declaration')?.textContent;
const info = () => host.querySelector('[data-live-info]')?.textContent ?? '';
const more = () => byName('practice.more');

beforeEach(() => window.localStorage.clear());

describe('the sentence by the start button', () => {
  it('says the Live is recorded, with no tick or choice beside it, and starts with record true', async () => {
    await open();
    expect(sentence()).toBe('Swipe.live.studio.declaration');
    expect(host.querySelector('input[type="checkbox"], input[type="radio"]')).toBeNull();
    await goLive();
    expect(START).toHaveBeenCalledExactlyOnceWith('en', { fallbackTitle: 'Host_1', record: true });
  });

  it('has "Don\'t record this Live" in "More", and the choice changes the sentence and what is sent', async () => {
    await open();
    await press(more());
    const toggle = byName('recording.turnOff', dialog()!);
    expect(toggle).toBeDefined();
    expect(byName('recording.turnOn', dialog()!)).toBeUndefined();
    await press(toggle);
    // The choice is remembered in this browser, and nowhere else.
    expect(window.localStorage.getItem('nq-live-record')).toBe('off');
    expect(byName('recording.turnOn', dialog()!)).toBeDefined();
    await press(byName('closeSheet', dialog()!));
    expect(sentence()).toBe('Swipe.live.studio.declarationOff');
    await goLive();
    expect(START).toHaveBeenCalledExactlyOnceWith('en', { fallbackTitle: 'Host_1', record: false });
  });

  it('still does not record when the browser will not keep the choice', async () => {
    vi.stubGlobal('localStorage', BLOCKED);
    try {
      await open();
      await press(more());
      await press(byName('recording.turnOff', dialog()!));
      expect(byName('recording.turnOn', dialog()!)).toBeDefined();
      await press(byName('closeSheet', dialog()!));
      expect(sentence()).toBe('Swipe.live.studio.declarationOff');
      await goLive();
      expect(START).toHaveBeenCalledExactlyOnceWith('en', {
        fallbackTitle: 'Host_1',
        record: false,
      });
    } finally {
      vi.unstubAllGlobals();
      forgetRecordChoice();
    }
  });

  it('draws "More" for the recording alone, with no practice and no schedule', async () => {
    await open({ canPractice: false });
    await press(more());
    expect(byName('recording.turnOff', dialog()!)).toBeDefined();
    expect(byName('practice.start', dialog()!)).toBeUndefined();
  });

  it('turns back to "Record this Live" and to the first sentence', async () => {
    await open();
    await press(more());
    await press(byName('recording.turnOff', dialog()!));
    await press(byName('recording.turnOn', dialog()!));
    expect(window.localStorage.getItem('nq-live-record')).toBeNull();
    await press(byName('closeSheet', dialog()!));
    expect(sentence()).toBe('Swipe.live.studio.declaration');
  });

  it('remembers the choice for the next time the page opens', async () => {
    window.localStorage.setItem('nq-live-record', 'off');
    await open();
    expect(sentence()).toBe('Swipe.live.studio.declarationOff');
    await goLive();
    expect(START.mock.calls[0]![1]).toMatchObject({ record: false });
  });

  it('says it cannot be recorded when the API says so, offers no choice and sends record false', async () => {
    await open({ canRecord: false, canPractice: false });
    expect(sentence()).toBe('Swipe.live.studio.declarationCannot');
    // "More" holds nothing now: it is not drawn.
    expect(more()).toBeUndefined();
    await goLive();
    expect(START).toHaveBeenCalledExactlyOnceWith('en', { fallbackTitle: 'Host_1', record: false });
  });

  it('keeps "cannot" over the choice: a remembered "record" is not sent where it cannot be', async () => {
    await open({ canRecord: false });
    await press(more());
    expect(byName('recording.turnOff', dialog()!)).toBeUndefined();
    expect(byName('recording.turnOn', dialog()!)).toBeUndefined();
    await press(byName('closeSheet', dialog()!));
    await goLive();
    expect(START.mock.calls[0]![1]).toMatchObject({ record: false });
  });

  it('is the same sentence in the foot of a practice, and "Go live" sends what it said', async () => {
    START.mockReset();
    await open();
    START.mockResolvedValue({ ok: true, stream: PRACTICE, ticket: TICKET });
    await press(more());
    await press(byName('practice.start', dialog()!));
    await say({ type: 'ready', practice: true, viewers: [] });
    // A practice declares nothing and records nothing: no record in its start.
    expect(START).toHaveBeenCalledExactlyOnceWith('en', { practice: true });
    expect(host.querySelector('#live-practice-declaration')!.textContent).toBe(
      'Swipe.live.studio.declaration',
    );
    await press(byName('practice.goLive'));
    expect(GO).toHaveBeenCalledExactlyOnceWith('en', ID, true);
  });

  it('sends false from a practice whose foot said it would not be recorded', async () => {
    window.localStorage.setItem('nq-live-record', 'off');
    await open();
    START.mockResolvedValue({ ok: true, stream: PRACTICE, ticket: TICKET });
    await press(more());
    await press(byName('practice.start', dialog()!));
    await say({ type: 'ready', practice: true, viewers: [] });
    expect(host.querySelector('#live-practice-declaration')!.textContent).toBe(
      'Swipe.live.studio.declarationOff',
    );
    await press(byName('practice.goLive'));
    expect(GO).toHaveBeenCalledExactlyOnceWith('en', ID, false);
  });
});

describe('on air', () => {
  it('shows "Recorded" beside LIVE only while the recorder runs', async () => {
    await open();
    await goLive();
    expect(info()).not.toContain('Swipe.live.recordedWord');
    await say({ type: 'recording', on: true });
    // Nothing of protocol 5 is believed from a `ready` that did not say `v: 5`.
    expect(info()).not.toContain('Swipe.live.recordedWord');
    await say({ type: 'ready', v: 5, record: true, recording: true, viewers: [] });
    expect(info()).toContain('Swipe.live.recordedWord');
    await say({ type: 'recording', on: false });
    expect(info()).not.toContain('Swipe.live.recordedWord');
    await say({ type: 'recording', on: true });
    expect(info()).toContain('Swipe.live.recordedWord');
    // The word is no button: the top row has none for it.
    expect(
      [...host.querySelectorAll('[data-live-top] button, [data-live-top] a')].map(
        (item) => item.textContent,
      ),
    ).not.toContain('Swipe.live.recordedWord');
  });

  it("keeps the host's own comments free of the viewers' line", async () => {
    await open();
    await goLive();
    await say({ type: 'ready', v: 5, record: true, recording: true, viewers: [] });
    expect(text()).not.toContain('Swipe.live.notes.recorded');
  });

  it('says "Not recorded right now" when the start answers that it will not be', async () => {
    await open();
    START.mockResolvedValue({ ok: true, stream: { ...CARD, record: false }, ticket: TICKET });
    await goLive();
    expect(text()).toContain('Swipe.live.recording.notNow');
  });

  it('says it too when it was asked and the recorder does not start in 20 seconds, and not before', async () => {
    await open();
    await goLive();
    // The server is there: it says so every few seconds.
    for (const ms of [5_000, 5_000, 5_000, 4_000]) {
      await wait(ms);
      await say({ type: 'beat' });
    }
    expect(text()).not.toContain('Swipe.live.recording.notNow');
    await wait(1_500);
    expect(text()).toContain('Swipe.live.recording.notNow');
    // And takes it back when the recorder starts after all.
    await say({ type: 'ready', v: 5, record: true, recording: true, viewers: [] });
    expect(text()).not.toContain('Swipe.live.recording.notNow');
  });

  it('says nothing when the recorder starts in time', async () => {
    await open();
    await goLive();
    await wait(5_000);
    await say({ type: 'ready', v: 5, record: true, recording: true, viewers: [] });
    await wait(30_000);
    expect(text()).not.toContain('Swipe.live.recording.notNow');
  });

  it('says nothing when the host chose not to record: that is no news', async () => {
    window.localStorage.setItem('nq-live-record', 'off');
    await open();
    START.mockResolvedValue({ ok: true, stream: { ...CARD, record: false }, ticket: TICKET });
    await goLive();
    await wait(60_000);
    expect(text()).not.toContain('Swipe.live.recording.notNow');
    expect(info()).not.toContain('Swipe.live.recordedWord');
  });
});

describe('when the Live ends', () => {
  it('says nothing of what was saved for a Live that was not recorded, and offers no recordings', async () => {
    window.localStorage.setItem('nq-live-record', 'off');
    await open();
    START.mockResolvedValue({ ok: true, stream: { ...CARD, record: false }, ticket: TICKET });
    await goLive();
    await endByButton();
    expect(text()).not.toContain('endedBody');
    expect(host.querySelector('a[href="/swipe/recordings"]')).toBeNull();
  });

  it('has the way to the recordings beside "Done" for a Live that was recorded', async () => {
    await open();
    await goLive();
    await say({ type: 'ready', v: 5, record: true, recording: true, viewers: [] });
    await endByButton();
    expect(text()).not.toContain('endedBody');
    const link = host.querySelector<HTMLAnchorElement>('a[href="/swipe/recordings"]')!;
    expect(link.textContent).toBe('Swipe.live.recording.link');
    expect(host.querySelector('a[href="/swipe/live"]')).not.toBeNull();
  });

  it('has no button to recordings for a Live asked to be recorded whose recorder never ran', async () => {
    await open();
    await goLive();
    await endByButton();
    expect(text()).not.toContain('endedBody');
    expect(host.querySelector('a[href="/swipe/recordings"]')).toBeNull();
  });
});
