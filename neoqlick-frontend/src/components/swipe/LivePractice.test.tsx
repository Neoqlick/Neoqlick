// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMediaEvents } from '@/lib/live-media';
import { PRACTICE_SILENCE_CHECK_MS } from './usePracticeSignals';
import { LiveStudio } from './LiveStudio';

/*
 * The practice: a room only the host is in, and "Go live" from it ("Before going live"). The
 * words are the keys, as in the other screen tests.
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

// Looks need WebGL, which this environment has not: a test that wants them turns them on.
const looksOn = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/live-looks', async (original) => ({
  ...(await original<object>()),
  looksSupported: () => looksOn.on,
  createLookPipeline: async () => {
    throw new Error('Not in this environment');
  },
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
const PRACTICE = { ...CARD, practice: true };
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
const line = () => host.querySelector('[data-live-top] output')?.textContent;
const controls = () => [...host.querySelectorAll('[data-live-controls] button')];
const flush = () => act(async () => {});

type Props = Partial<React.ComponentProps<typeof LiveStudio>>;
const start = vi.fn();
const end = vi.fn();
const go = vi.fn();
const card = vi.fn();

async function render(props: Props = {}) {
  start.mockReset().mockResolvedValue({ ok: true, stream: PRACTICE, ticket: TICKET });
  end.mockReset().mockResolvedValue({ ok: true });
  go.mockReset().mockResolvedValue({ ok: true, stream: CARD });
  card.mockReset().mockResolvedValue({ ok: true, stream: PRACTICE });
  await act(async () =>
    root.render(
      <LiveStudio
        locale="en"
        nickname="Host_1"
        blur={false}
        canPractice
        startAction={start}
        endAction={end}
        goAction={go}
        cardAction={card}
        {...props}
      />,
    ),
  );
}

async function practise(title = '') {
  await render();
  if (title) {
    const input = host.querySelector<HTMLInputElement>('#live-title')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, title);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  await press(byName('practice.more'));
  await press(byName('practice.start', dialog()!));
  await say({ type: 'ready', practice: true, viewers: [] });
}

describe('the setup', () => {
  it('has turn camera, "More" and close, and "More" holds only "Practice"', async () => {
    await render();
    const row = host.querySelector('h1')!.parentElement!;
    expect(
      [...row.querySelectorAll('button, a')].map(
        (b) => b.getAttribute('aria-label') ?? b.textContent,
      ),
    ).toEqual([
      'Swipe.live.studio.flipCam',
      'Swipe.live.practice.more',
      'Swipe.live.backToDirectory',
    ]);
    await press(byName('practice.more'));
    expect(dialog()!.className).not.toContain('sheetSeeThrough');
    // The sheet's own close, and the one choice.
    expect(
      [...dialog()!.querySelectorAll('button')].map((b) => b.textContent).filter(Boolean),
    ).toEqual(['Swipe.live.practice.start']);
  });

  it('has "Looks" between turn camera and "More" where the browser can, and its row of names', async () => {
    looksOn.on = true;
    try {
      await render();
      const row = host.querySelector('h1')!.parentElement!;
      expect(
        [...row.querySelectorAll('button, a')].map(
          (b) => b.getAttribute('aria-label') ?? b.textContent,
        ),
      ).toEqual([
        'Swipe.live.studio.flipCam',
        'Swipe.live.looks.title',
        'Swipe.live.practice.more',
        'Swipe.live.backToDirectory',
      ]);
      // The same round icon button as the practice's column: no word in the row, which at 360 px
      // is already full, and the name is the accessible one.
      const looksButton = byName('looks.title') as HTMLElement;
      expect(looksButton.textContent).toBe('');
      expect(looksButton.querySelector('svg')).not.toBeNull();
      expect(looksButton.getAttribute('aria-haspopup')).toBe('dialog');
      expect(looksButton.getAttribute('title')).toBe('Swipe.live.looks.title');
      expect(looksButton.className).not.toContain('more');
      await press(looksButton);
      expect(dialog()!.querySelector('h2')!.textContent).toBe('Swipe.live.looks.title');
      // Nothing dark behind it: the picture is seen as it will be.
      expect(dialog()!.className).toContain('sheetSeeThrough');
      expect([...dialog()!.querySelectorAll('label')].map((label) => label.textContent)).toEqual(
        ['None', 'Warm', 'Cool', 'Mono', 'Fade', 'Vivid', 'Noir'].map(
          (n) => `Swipe.live.looks.names.${n.toUpperCase()}`,
        ),
      );
    } finally {
      looksOn.on = false;
    }
  });

  it('has no "Looks" for a browser that cannot make them, and says nothing', async () => {
    await render();
    expect(byName('looks.title')).toBeUndefined();
  });

  it('draws neither "More" nor "Practice" for an API that does not say it can', async () => {
    await render({ canPractice: false });
    expect(byName('practice.more')).toBeUndefined();
    expect(text()).not.toContain('practice.start');
  });

  it('keeps starting a Live exactly as it was: one tap, no practice in the request', async () => {
    await render();
    start.mockResolvedValue({ ok: true, stream: CARD, ticket: TICKET });
    await act(async () =>
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    expect(start).toHaveBeenCalledExactlyOnceWith('en', { fallbackTitle: 'Host_1' });
    await say({ type: 'ready', viewers: [] });
    expect(host.querySelector('.liveBadge, [class*="liveBadge"]')).not.toBeNull();
    expect(line()).toBeUndefined();
  });
});

describe('the practice', () => {
  it('asks for a practice with the title typed and nothing declared, and says nobody can see it', async () => {
    await practise('Night');
    expect(start).toHaveBeenCalledExactlyOnceWith('en', { title: 'Night', practice: true });
    expect(line()).toBe('Swipe.live.practice.nobody');
  });

  it('has no LIVE, viewers, comments or guests, and a column of microphone, camera and turn camera', async () => {
    await practise();
    expect(host.querySelector('[class*="liveBadge"]')).toBeNull();
    expect(host.querySelector('[class*="viewerPill"]')).toBeNull();
    expect(host.querySelector('input[aria-label="Swipe.live.commentPlaceholder"]')).toBeNull();
    expect(controls().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Swipe.live.studio.muteMic',
      'Swipe.live.studio.camOff',
      'Swipe.live.studio.flipCam',
    ]);
    // No red button: the close button on top is the one way out, and says what it does.
    expect(byName('studio.end')).toBeUndefined();
    expect(host.querySelector('[data-live-top] button')!.getAttribute('aria-label')).toBe(
      'Swipe.live.practice.end',
    );
    // The foot has the declaration and "Go live".
    expect(text()).toContain('Swipe.live.studio.declaration');
    expect(byName('practice.goLive')).toBeDefined();
  });

  it('has "Looks" as the fourth button of the column where the browser can, and still no viewers', async () => {
    looksOn.on = true;
    try {
      await practise();
      expect(controls().map((b) => b.getAttribute('aria-label'))).toEqual([
        'Swipe.live.studio.muteMic',
        'Swipe.live.studio.camOff',
        'Swipe.live.studio.flipCam',
        'Swipe.live.looks.title',
      ]);
      await press(controls()[3] as HTMLElement);
      expect(dialog()!.querySelectorAll('input[type="radio"]')).toHaveLength(7);
    } finally {
      looksOn.on = false;
    }
  });

  it('ends at once, with nothing to confirm, and says "Practice ended"', async () => {
    await practise();
    await press(byName('practice.end'));
    expect(byName('practice.end')).toBeUndefined();
    expect(end).toHaveBeenCalledExactlyOnceWith('en', ID);
    expect(dialog()).toBeNull();
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.practice.ended');
  });

  it('is ended with the same words when the room says it ended (the cap)', async () => {
    await practise();
    await say({ type: 'ended' });
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.practice.ended');
  });
});

describe('"Go live"', () => {
  it('takes the sentence away before the answer, never restarts anything, and is the Live after it', async () => {
    await practise();
    let answer: (value: unknown) => void = () => {};
    go.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const camerasBefore = getUserMedia.mock.calls.length;
    await press(byName('practice.goLive'));
    expect(go).toHaveBeenCalledExactlyOnceWith('en', ID);
    // Before the answer: no sentence, and the button waits.
    expect(text()).not.toContain('practice.nobody');
    expect(byName('studio.starting')!.hasAttribute('disabled')).toBe(true);
    await act(async () => answer({ ok: true, stream: CARD }));
    expect(line()).toBeUndefined();
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Swipe.live.commentPlaceholder"]')).not.toBeNull();
    // The camera, the room and the media were never opened again.
    expect(getUserMedia.mock.calls.length).toBe(camerasBefore);
    expect(room.opened).toBe(1);
    expect(FakeSocket.made).toBe(1);
    // Ending now is the Live's: the red button is back, and it and the close ask first.
    expect(byName('practice.end')).toBeUndefined();
    expect(byName('viewer.leave')).toBeDefined();
    await press(byName('studio.end'));
    expect(dialog()).not.toBeNull();
  });

  it('does not lose the focus when the foot and the column change', async () => {
    await practise();
    await press(byName('practice.goLive'));
    expect(byName('practice.goLive')).toBeUndefined();
    expect(host.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(host.querySelector('[data-live-layer]'));
  });

  it('is final with the socket’s word, and an older "ready" does not bring the sentence back', async () => {
    await practise();
    go.mockReturnValue(new Promise(() => {}));
    await press(byName('practice.goLive'));
    await say({ type: 'live' });
    await say({ type: 'ready', practice: true, viewers: [] });
    expect(text()).not.toContain('practice.nobody');
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
    // The answer that comes after changes nothing either.
    await flush();
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
  });

  it('listens to a "ready" that says the room is on air, also before it was pressed', async () => {
    await practise();
    await say({ type: 'ready', practice: false, viewers: [] });
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
  });

  it('with no answer, asks for the card: a card that is still a practice brings the sentence back', async () => {
    await practise();
    go.mockResolvedValue({ ok: false, message: 'Swipe.live.errors.generic' });
    await press(byName('practice.goLive'));
    expect(card).toHaveBeenCalledExactlyOnceWith(ID);
    expect(line()).toBe('Swipe.live.practice.nobody');
    expect(text()).toContain('Swipe.live.errors.generic');
    // And "Go live" can be pressed again.
    expect(byName('practice.goLive')!.hasAttribute('disabled')).toBe(false);
  });

  it('with no answer, a card without "practice" is the Live, and the sentence stays away', async () => {
    await practise();
    go.mockResolvedValue({ ok: false, message: 'Swipe.live.errors.generic' });
    card.mockResolvedValue({ ok: true, stream: CARD });
    await press(byName('practice.goLive'));
    expect(text()).not.toContain('practice.nobody');
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
    expect(text()).not.toContain('Swipe.live.errors.generic');
  });

  it('with no answer and no card, says nothing that it does not know, and lets the host try again', async () => {
    await practise();
    go.mockResolvedValue({ ok: false, message: 'Swipe.live.errors.generic' });
    card.mockResolvedValue({ ok: false, gone: false });
    await press(byName('practice.goLive'));
    expect(text()).not.toContain('practice.nobody');
    expect(host.querySelector('[class*="liveBadge"]')).toBeNull();
    expect(byName('practice.goLive')!.hasAttribute('disabled')).toBe(false);
    // The next "ready" does not bring the sentence back either: only a card does.
    await say({ type: 'ready', practice: true, viewers: [] });
    expect(text()).not.toContain('practice.nobody');
  });

  it('asks for the card when the network drops and the request rejects', async () => {
    await practise();
    go.mockRejectedValue(new TypeError('Failed to fetch'));
    card.mockResolvedValue({ ok: true, stream: CARD });
    await press(byName('practice.goLive'));
    expect(card).toHaveBeenCalledExactlyOnceWith(ID);
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
  });

  it('is not stuck when both requests are lost: it can be pressed again, and the next "ready" tells the truth', async () => {
    await practise();
    go.mockRejectedValue(new TypeError('Failed to fetch'));
    card.mockRejectedValue(new TypeError('Failed to fetch'));
    await press(byName('practice.goLive'));
    expect(text()).not.toContain('practice.nobody');
    expect(text()).toContain('Swipe.live.errors.generic');
    expect(byName('practice.goLive')!.hasAttribute('disabled')).toBe(false);
    await say({ type: 'ready', practice: false, viewers: [] });
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
    expect(byName('viewer.leave')).toBeDefined();
    expect(text()).not.toContain('Swipe.live.errors.generic');
  });

  it('hears that it is on air from a "ready" while the answer of "Go live" has not come', async () => {
    await practise();
    go.mockReturnValue(new Promise(() => {}));
    await press(byName('practice.goLive'));
    await say({ type: 'ready', practice: false, viewers: [] });
    expect(host.querySelector('[class*="liveBadge"]')).not.toBeNull();
  });

  it('takes a 404 for a practice that has ended', async () => {
    await practise();
    go.mockResolvedValue({ ok: false, message: 'x', gone: true });
    await press(byName('practice.goLive'));
    expect(host.querySelector('h1')!.textContent).toBe('Swipe.live.practice.ended');
    expect(card).not.toHaveBeenCalled();
  });
});

describe('what the practice says about the line and the microphone', () => {
  it('says "Weak connection" for the host’s own poor or lost connection, and takes it back', async () => {
    await practise();
    await act(async () => room.events!.onQuality!(true));
    expect(line()).toBe('Swipe.live.practice.weak');
    await act(async () => room.events!.onQuality!(false));
    expect(line()).toBe('Swipe.live.practice.nobody');
  });

  it('says "No sound" when LiveKit detects silence, asks again every few seconds one at a time, and takes it back', async () => {
    await practise();
    await act(async () => room.events!.onSilence!());
    expect(line()).toBe('Swipe.live.practice.noSound');
    // A slow answer is not overtaken: one question at a time.
    let answer: (value: boolean) => void = () => {};
    room.checkSilence.mockReturnValueOnce(new Promise<boolean>((resolve) => (answer = resolve)));
    await act(async () => vi.advanceTimersByTimeAsync(PRACTICE_SILENCE_CHECK_MS * 3));
    expect(room.checkSilence).toHaveBeenCalledTimes(1);
    room.checkSilence.mockResolvedValue(false);
    await act(async () => answer(true));
    await act(async () => vi.advanceTimersByTimeAsync(PRACTICE_SILENCE_CHECK_MS));
    expect(room.checkSilence).toHaveBeenCalledTimes(2);
    expect(line()).toBe('Swipe.live.practice.nobody');
  });

  it('shows no "No sound" with the microphone off on purpose, and asks once when it is opened again', async () => {
    await practise();
    await press(byName('studio.muteMic'));
    await act(async () => room.events!.onSilence!());
    expect(line()).toBe('Swipe.live.practice.nobody');
    expect(room.checkSilence).not.toHaveBeenCalled();
    room.checkSilence.mockResolvedValue(true);
    await press(byName('studio.muteMic'));
    expect(room.checkSilence).toHaveBeenCalledTimes(1);
    expect(line()).toBe('Swipe.live.practice.noSound');
  });

  it('says nothing of either once the Live is on air', async () => {
    await practise();
    await act(async () => room.events!.onSilence!());
    await say({ type: 'live' });
    await act(async () => vi.advanceTimersByTimeAsync(PRACTICE_SILENCE_CHECK_MS * 2));
    expect(line()).toBeUndefined();
    expect(room.checkSilence).not.toHaveBeenCalled();
  });
});
