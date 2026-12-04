// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SeqPerson } from '@/lib/flash-viewer-machine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const openFlashMock = vi.hoisted(() => vi.fn());
const reactFlashMock = vi.hoisted(() => vi.fn());
const replyFlashMock = vi.hoisted(() => vi.fn());
const reportFlashMock = vi.hoisted(() => vi.fn());
const blockFlashMock = vi.hoisted(() => vi.fn());

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));

vi.mock('@/app/[locale]/swipe/flash/[id]/actions', () => ({
  openFlashAction: openFlashMock,
  reactFlashAction: reactFlashMock,
  replyFlashAction: replyFlashMock,
  reportFlashAction: reportFlashMock,
  blockFlashAction: blockFlashMock,
}));

import { FlashViewer } from './FlashViewer';

const person = (key: string, flashes: Array<string | { id: string; once: true }>, extra = {}) =>
  ({
    key,
    nickname: key,
    verified: false,
    fromMatch: false,
    photoId: null,
    matchId: null,
    mine: false,
    flashes: flashes.map((flash) =>
      typeof flash === 'string'
        ? { id: flash, once: false, seen: false, ageHours: 2 }
        : { id: flash.id, once: true, seen: false, ageHours: 2 },
    ),
    ...extra,
  }) satisfies SeqPerson;

const ANA = person('ana', ['a1', 'a2', 'a3']);
const BEN = person('ben', ['b1', 'b2']);
const CAT = person('cat', [{ id: 'c1', once: true }, 'c2']);

let container: HTMLDivElement;
let root: Root;
let assign: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;

async function render(
  people: SeqPerson[],
  extra: { start?: { person: number; flash: number } } = {},
) {
  await act(async () => {
    root.render(
      <FlashViewer
        locale="en"
        people={people}
        start={extra.start ?? { person: 0, flash: 0 }}
        blur={false}
        base="/en"
        backHref="/en/deck"
        fileBaseHref="/en/flash-file"
        ownFileBaseHref="/en/flash-file/own"
      />,
    );
  });
}

/** Lets time pass (the clock of the viewer, the guard, the 5 s) and the promises settle. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const surface = () => container.querySelector<HTMLElement>('[role="group"]')!;
const rootEl = () => container.querySelector<HTMLElement>('[data-phase]')!;
const phase = () => rootEl().dataset.phase;
const text = () => container.textContent ?? '';
const button = (label: string) =>
  [...container.querySelectorAll('button, a')].find(
    (element) =>
      element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  ) as HTMLElement | undefined;

async function pointer(type: string, x: number, y = 400) {
  await act(async () => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: x, clientY: y, pointerId: 1, pointerType: 'touch', button: 0 });
    surface().dispatchEvent(event);
  });
}
async function tap(x: number) {
  await pointer('pointerdown', x);
  await pointer('pointerup', x);
}
async function swipe(from: number, to: number, dy = 0) {
  await pointer('pointerdown', from);
  await pointer('pointermove', to, 400 + dy);
  await pointer('pointerup', to, 400 + dy);
}
async function key(name: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    // As in a browser, a key goes to the focused element and bubbles up to the window.
    const focused = document.activeElement;
    (focused instanceof HTMLElement && focused !== document.body ? focused : window).dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }),
    );
  });
}

/** Presses Open on the card or gate once its guard has passed, and lets the file arrive. */
async function pressOpen() {
  await wait(500);
  await act(async () => {
    button('Swipe.flash.viewer.open')!.click();
  });
  await wait(0);
}

/** The ids of the Flashes whose view was asked for, in order. */
const viewed = () => openFlashMock.mock.calls.map((call) => call[1] as string);
/** The tokens whose file was fetched. */
const fetched = () => fetchMock.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  assign = vi.fn();
  vi.stubGlobal('location', {
    ...window.location,
    pathname: '/en/swipe/flash/a1',
    search: '',
    assign,
    reload: vi.fn(),
  });
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 390,
    bottom: 693,
    width: 390,
    height: 693,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  openFlashMock.mockImplementation(async (_locale: string, id: string) => ({
    status: 'showing',
    opened: {
      token: `tok-${id}`.padEnd(32, 'x'),
      expiresIn: 60,
      width: 1080,
      height: 1920,
      once: false,
      myReaction: null,
    },
  }));
  reactFlashMock.mockResolvedValue({ ok: true });
  replyFlashMock.mockResolvedValue({ ok: true });
  reportFlashMock.mockResolvedValue({ ok: true });
  blockFlashMock.mockResolvedValue({ ok: true });
  fetchMock = vi.fn(async () => new Response(new Blob(['x']), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  let counter = 0;
  URL.createObjectURL = vi.fn(() => `blob:flash-${(counter += 1)}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('the viewer as a full-screen sequence', () => {
  it('says the Flash is not available when there is nothing to play', async () => {
    await render([]);
    expect(text()).toContain('Swipe.flash.viewer.gone');
    expect(container.querySelector('a[href="/en/deck"]')).not.toBeNull();
    expect(openFlashMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts on the person card with nothing requested, Open focused and the page behind inert', async () => {
    const header = document.createElement('header');
    document.body.appendChild(header);
    await render([ANA, BEN]);
    expect(phase()).toBe('card');
    expect(text()).toContain('Swipe.flash.viewer.cardNotice');
    expect(document.activeElement).toBe(button('Swipe.flash.viewer.open'));
    expect(openFlashMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(header.inert).toBe(true);
    expect(document.documentElement.style.overflow).toBe('hidden');
    // Only Skip beside Open: no Report, no Block, no reactions.
    expect(button('Swipe.flash.viewer.skip')).toBeDefined();
    expect(button('Swipe.flash.viewer.more')).toBeDefined();
    expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
    header.remove();
  });

  it('keeps the header, footer and tab bar behind inert and aria-hidden, and gives them back', async () => {
    const behind = ['header', 'nav', 'footer'].map((tag) => {
      const element = document.createElement(tag);
      document.body.appendChild(element);
      return element;
    });
    behind[1]!.setAttribute('aria-hidden', 'false');
    await render([ANA]);
    for (const element of behind) {
      expect(element.inert, element.tagName).toBe(true);
      expect(element.getAttribute('aria-hidden'), element.tagName).toBe('true');
    }
    await act(async () => root.unmount());
    root = createRoot(container);
    for (const element of behind) expect(element.inert, element.tagName).toBe(false);
    expect(behind[0]!.hasAttribute('aria-hidden')).toBe(false);
    expect(behind[1]!.getAttribute('aria-hidden')).toBe('false');
    for (const element of behind) element.remove();
  });

  it('ignores Open in the first 500 ms, then asks for that one Flash only', async () => {
    await render([ANA, BEN]);
    const open = button('Swipe.flash.viewer.open')!;
    expect(open.getAttribute('aria-disabled')).toBe('true');
    await wait(499);
    await act(async () => open.click());
    expect(openFlashMock).not.toHaveBeenCalled();
    await wait(1);
    expect(open.getAttribute('aria-disabled')).toBe('false');
    await act(async () => open.click());
    await wait(0);
    expect(viewed()).toEqual(['a1']);
    expect(fetched()).toEqual([`/en/flash-file/${'tok-a1'.padEnd(32, 'x')}`]);
  });

  it('shows the picture from a Blob and starts the 5 s when it is ready', async () => {
    await render([ANA]);
    await pressOpen();
    expect(phase()).toBe('playing');
    const img = container.querySelector('img[alt]')!;
    expect(img.getAttribute('src')).toBe('blob:flash-1');
    expect(img.getAttribute('draggable')).toBe('false');
    expect(container.querySelector<HTMLElement>('[data-fill]')!.dataset.fill).toBe('0');
    await wait(2500);
    expect(Number(container.querySelector<HTMLElement>('[data-fill]')!.dataset.fill)).toBeCloseTo(
      0.5,
      1,
    );
  });

  it('does not start the clock while the file is loading', async () => {
    let finish: (response: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    await render([ANA]);
    await wait(500);
    await act(async () => button('Swipe.flash.viewer.open')!.click());
    await wait(30_000);
    expect(phase()).toBe('loading');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(text()).toContain('Swipe.flash.viewer.loading');
    expect(viewed()).toEqual(['a1']);
    await act(async () => finish(new Response(new Blob(['x']), { status: 200 })));
    await wait(0);
    expect(phase()).toBe('playing');
    await wait(4900);
    expect(viewed()).toEqual(['a1']);
    await wait(100);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('auto-advances to the next Flash at 5 s, asking for it then and not before', async () => {
    await render([ANA]);
    await pressOpen();
    await wait(4900);
    expect(viewed()).toEqual(['a1']);
    await wait(100);
    expect(viewed()).toEqual(['a1', 'a2']);
    expect(fetched()).toHaveLength(2);
    // The third Flash is not touched until it is reached.
    expect(viewed()).not.toContain('a3');
  });

  it('never asks for a Flash it has not reached: a whole visit by taps, swipes and skips', async () => {
    await render([ANA, BEN, CAT]);
    await pressOpen(); // a1
    expect(viewed()).toEqual(['a1']);
    await swipe(300, 100); // to Ben's card, a1 left
    expect(phase()).toBe('card');
    expect(viewed()).toEqual(['a1']);
    await swipe(300, 100); // to Cat's card, Ben skipped without a look
    await swipe(100, 300); // and back to Ben's
    expect(viewed()).toEqual(['a1']);
    await act(async () => button('Swipe.flash.viewer.skip')!.click()); // Skip Ben
    expect(viewed()).toEqual(['a1']);
    await wait(60_000); // the card does not advance by itself
    expect(viewed()).toEqual(['a1']);
    expect(fetched()).toHaveLength(1);
  });

  it('with a held press, a pause, a sheet, a hidden tab, nothing more is asked for', async () => {
    await render([ANA]);
    await pressOpen();
    await pointer('pointerdown', 200);
    await wait(60_000);
    expect(viewed()).toEqual(['a1']);
    await pointer('pointerup', 200);
    await act(async () => button('Swipe.flash.viewer.pause')!.click());
    await wait(60_000);
    expect(viewed()).toEqual(['a1']);
    await act(async () => button('Swipe.flash.viewer.play')!.click());
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await wait(60_000);
    expect(viewed()).toEqual(['a1']);
  });
});

describe('taps, hold and swipes', () => {
  async function openSecond() {
    await render([ANA]);
    await pressOpen();
    await wait(5000); // a2 requested and shown
    expect(viewed()).toEqual(['a1', 'a2']);
  }

  it('the right 70% is next, the left 30% previous (and previous returns to the Flash in memory)', async () => {
    await openSecond();
    await tap(100); // 25% of the frame: previous
    expect(phase()).toBe('playing');
    expect(container.querySelector('img[alt]')!.getAttribute('src')).toBe('blob:flash-1');
    // a1 was kept in memory: shown again with no new request.
    expect(viewed()).toEqual(['a1', 'a2']);
    await tap(300); // right: next to a2 again (still in memory)
    expect(container.querySelector('img[alt]')!.getAttribute('src')).toBe('blob:flash-2');
    await tap(300); // right: a3 is reached, asked for now
    expect(viewed()).toEqual(['a1', 'a2', 'a3']);
  });

  it('a tap at 29% is previous and at 31% is next', async () => {
    await openSecond();
    await tap(0.31 * 390);
    expect(viewed()).toEqual(['a1', 'a2', 'a3']);
    await wait(0);
    await tap(0.29 * 390);
    expect(container.querySelector('img[alt]')!.getAttribute('src')).toBe('blob:flash-2');
  });

  it('holding from 200 ms pauses and hides the controls, release resumes', async () => {
    await render([ANA]);
    await pressOpen();
    await pointer('pointerdown', 200);
    await wait(199);
    expect(rootEl().dataset.held).toBe('false');
    await wait(1);
    expect(rootEl().dataset.held).toBe('true');
    await wait(20_000);
    expect(viewed()).toEqual(['a1']);
    await pointer('pointerup', 200);
    expect(rootEl().dataset.held).toBe('false');
    // The release is not a tap: still on a1.
    expect(viewed()).toEqual(['a1']);
    await wait(5000);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('a swipe left goes to the next person’s card and a swipe right back', async () => {
    await render([ANA, BEN]);
    await pressOpen();
    await swipe(300, 150);
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"ben"');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:flash-1');
    await swipe(150, 300);
    // Ana was acknowledged in this session: no second card, her Flash is asked for again.
    expect(phase()).not.toBe('card');
    expect(text()).not.toContain('cardNotice');
    expect(viewed()).toEqual(['a1', 'a1']);
  });

  it('a person never acknowledged still gets the card when swiped back to', async () => {
    await render([ANA, BEN, CAT]);
    await swipe(300, 150);
    await swipe(300, 150);
    await swipe(150, 300);
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"ben"');
  });

  it('keeps a 24 px edge dead zone on both sides', async () => {
    await render([ANA, BEN]);
    await swipe(10, 200);
    await swipe(380, 150);
    expect(text()).toContain('"nickname":"ana"');
    await swipe(24, 200);
    // From exactly 24 px it is a swipe right: the first person has no previous, so it stays.
    expect(text()).toContain('"nickname":"ana"');
    await swipe(300, 150);
    expect(text()).toContain('"nickname":"ben"');
  });

  it('a swipe down or the close link leaves; a short one does not', async () => {
    await render([ANA]);
    await swipe(200, 205, 50);
    expect(assign).not.toHaveBeenCalled();
    await swipe(200, 205, 120);
    expect(assign).toHaveBeenCalledWith('/en/deck');
    expect(
      container.querySelector('a[href="/en/deck"][aria-label="Swipe.flash.viewer.close"]'),
    ).not.toBeNull();
  });

  it('a tap on the card’s empty area opens nothing', async () => {
    await render([ANA]);
    await wait(1000);
    await tap(300);
    await tap(50);
    expect(phase()).toBe('card');
    expect(openFlashMock).not.toHaveBeenCalled();
  });
});

describe('the end of a sequence', () => {
  it('goes to the next person’s card after the last Flash, and to the deck after the last person', async () => {
    await render([person('ben', ['b1']), person('dan', ['d1'])]);
    await pressOpen();
    await wait(5000);
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"dan"');
    expect(viewed()).toEqual(['b1']);
    await pressOpen();
    expect(viewed()).toEqual(['b1', 'd1']);
    await wait(5000);
    expect(assign).toHaveBeenCalledWith('/en/deck');
  });
});

describe('ONCE in a sequence', () => {
  it('a first ONCE Flash: the card’s Open sends nothing, the gate’s Open does', async () => {
    await render([CAT]);
    await pressOpen();
    expect(phase()).toBe('gate');
    expect(text()).toContain('Swipe.flash.viewer.onceWarning');
    expect(openFlashMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await pressOpen();
    expect(viewed()).toEqual(['c1']);
    expect(phase()).toBe('playing');
  });

  it('skipping the gate is not opening: nothing is asked for it, the next Flash comes', async () => {
    await render([CAT]);
    await pressOpen();
    await tap(300);
    expect(viewed()).toEqual(['c2']);
    expect(text()).not.toContain('"nickname":"c1"');
  });

  it('the gate does not advance by itself and its Open has the 500 ms guard', async () => {
    await render([CAT]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.open')!.click());
    expect(openFlashMock).not.toHaveBeenCalled();
    await wait(60_000);
    expect(phase()).toBe('gate');
  });

  it('offers neither Report nor Block on a card or a gate', async () => {
    await render([CAT]);
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    expect(button('Swipe.flash.viewer.report')).toBeUndefined();
    expect(button('Swipe.flash.viewer.block')).toBeUndefined();
    await act(async () => button('Swipe.flash.viewer.cancel')!.click());
    await pressOpen();
    expect(phase()).toBe('gate');
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    expect(button('Swipe.flash.viewer.report')).toBeUndefined();
    expect(button('Swipe.flash.viewer.block')).toBeUndefined();
  });
});

describe('failures', () => {
  it('a 404 skips the Flash without a pause and announces it', async () => {
    openFlashMock.mockResolvedValueOnce({ status: 'gone' });
    await render([ANA]);
    await pressOpen();
    expect(viewed()).toEqual(['a1', 'a2']);
    expect(phase()).toBe('playing');
    expect(container.querySelectorAll('[data-fill]')).toHaveLength(2);
    expect(container.querySelector('output')!.textContent).toContain('step');
  });

  it('another failure shows a retry that asks for the same Flash again', async () => {
    openFlashMock.mockResolvedValueOnce({ status: 'error', message: 'Not now' });
    await render([ANA]);
    await pressOpen();
    expect(phase()).toBe('error');
    expect(text()).toContain('Not now');
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(viewed()).toEqual(['a1', 'a1']);
    expect(phase()).toBe('playing');
  });

  it('a 429 stops the sequence with its text', async () => {
    openFlashMock.mockResolvedValueOnce({ status: 'limit', message: 'Too many' });
    await render([ANA, BEN]);
    await pressOpen();
    expect(phase()).toBe('limit');
    expect(text()).toContain('Too many');
    await swipe(300, 100);
    expect(phase()).toBe('limit');
  });

  it('a file that fails to download is an error with a retry', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render([ANA]);
    await pressOpen();
    expect(phase()).toBe('error');
  });
});

describe('the page and the tab', () => {
  it('stops the timer while the tab is hidden and goes on when it is back', async () => {
    await render([ANA]);
    await pressOpen();
    await wait(2000);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await wait(60_000);
    expect(viewed()).toEqual(['a1']);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await wait(2900);
    expect(viewed()).toEqual(['a1']);
    await wait(100);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('with prefers-reduced-motion nothing advances by itself, a tap still does', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('reduce'),
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    await render([ANA]);
    await pressOpen();
    await wait(60_000);
    expect(viewed()).toEqual(['a1']);
    await tap(300);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('drops every picture on pagehide', async () => {
    await render([ANA]);
    await pressOpen();
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:flash-1');
  });

  it('follows the Flash with replaceState, never pushState', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    await render([ANA]);
    await pressOpen();
    expect(window.history.replaceState).toHaveBeenCalledWith(
      window.history.state,
      '',
      '/en/swipe/flash/a1',
    );
    await wait(5000);
    expect(window.history.replaceState).toHaveBeenLastCalledWith(
      window.history.state,
      '',
      '/en/swipe/flash/a2',
    );
    expect(push).not.toHaveBeenCalled();
  });
});

describe('the keyboard', () => {
  it('arrows move, shift-arrows change person, space pauses, Escape leaves', async () => {
    await render([ANA, BEN]);
    await pressOpen();
    await key('ArrowRight');
    expect(viewed()).toEqual(['a1', 'a2']);
    await key('ArrowLeft');
    expect(container.querySelector('img[alt]')!.getAttribute('src')).toBe('blob:flash-1');
    await key(' ');
    expect(rootEl().dataset.paused).toBe('true');
    await key(' ');
    expect(rootEl().dataset.paused).toBe('false');
    await key('ArrowRight', { shiftKey: true });
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"ben"');
    await key('Escape');
    expect(assign).toHaveBeenCalledWith('/en/deck');
  });

  it('Escape closes the sheet first', async () => {
    await render([ANA]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    expect(container.querySelector('dialog')).not.toBeNull();
    await key('Escape');
    expect(container.querySelector('dialog')).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it('the Open button’s own key is left to the button', async () => {
    await render([ANA]);
    await wait(600);
    button('Swipe.flash.viewer.open')!.focus();
    await key(' ');
    expect(rootEl().dataset.paused).toBe('false');
  });
});

describe('reactions, reply, report and block', () => {
  const MATCH = person('mia', ['m1'], {
    fromMatch: true,
    matchId: '22222222-2222-4222-8222-222222222222',
  });

  it('shows the six reactions and the sentence only on an opened Flash, and sends one', async () => {
    await render([ANA]);
    expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
    await pressOpen();
    expect(text()).toContain('Swipe.flash.viewer.reactionNotice');
    await act(async () => button('Swipe.flash.viewers.reactions.FIRE')!.click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenCalledWith('en', 'a1', 'FIRE');
    expect(button('Swipe.flash.viewers.reactions.FIRE')!.getAttribute('aria-pressed')).toBe('true');
    // The timer keeps running while reacting.
    await wait(5000);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('offers the reply box only for a match, pausing while it has the focus', async () => {
    await render([ANA]);
    await pressOpen();
    expect(container.querySelector('input[type="text"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render([MATCH, BEN]);
    await pressOpen();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => input.focus());
    await wait(20_000);
    expect(phase()).toBe('playing');
    expect(openFlashMock.mock.calls.filter((call) => call[1] === 'm1')).toHaveLength(1);
    await act(async () => input.blur());
    await wait(5000);
    expect(phase()).toBe('card');
  });

  it('a reply carries the Flash reference', async () => {
    await render([MATCH]);
    await pressOpen();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'hello');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    await wait(0);
    expect(replyFlashMock).toHaveBeenCalledWith(
      'en',
      '22222222-2222-4222-8222-222222222222',
      'm1',
      'hello',
    );
    expect(text()).toContain('Swipe.flash.viewer.replySent');
    expect(
      container.querySelector('a[href="/en/matches/22222222-2222-4222-8222-222222222222"]'),
    ).not.toBeNull();
  });

  it('after a report the next person’s card shows, not the author’s next Flash', async () => {
    await render([ANA, BEN]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.report')!.click());
    const reason = container.querySelector<HTMLInputElement>('input[type="radio"]')!;
    await act(async () => reason.click());
    await act(async () => {
      const submit = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].at(
        -1,
      )!;
      submit.click();
    });
    await wait(0);
    expect(reportFlashMock).toHaveBeenCalledTimes(1);
    expect(reportFlashMock.mock.calls[0]![1]).toBe('a1');
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"ben"');
    expect(viewed()).toEqual(['a1']);
  });

  it('after a block the next person’s card shows', async () => {
    await render([ANA, BEN]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.block')!.click());
    await act(async () => button('Swipe.flash.viewer.blockYes')!.click());
    await wait(0);
    expect(blockFlashMock).toHaveBeenCalledWith('en', 'a1');
    expect(phase()).toBe('card');
    expect(text()).toContain('"nickname":"ben"');
  });

  it('with nobody after, a block goes back to the deck', async () => {
    await render([ANA]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.block')!.click());
    await act(async () => button('Swipe.flash.viewer.blockYes')!.click());
    await wait(0);
    expect(assign).toHaveBeenCalledWith('/en/deck');
  });
});

describe('the author’s own Flashes', () => {
  const OWN = person('mine', ['o1', 'o2'], { mine: true, nickname: null });

  it('play with no card, no gate, no view and no reactions, through the author route', async () => {
    await render([OWN]);
    await wait(0);
    expect(openFlashMock).not.toHaveBeenCalled();
    expect(fetched()).toEqual(['/en/flash-file/own/o1']);
    expect(phase()).toBe('playing');
    expect(text()).not.toContain('Swipe.flash.viewer.cardNotice');
    expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
    expect(button('Swipe.flash.viewer.more')).toBeUndefined();
    await wait(5000);
    expect(fetched()).toEqual(['/en/flash-file/own/o1', '/en/flash-file/own/o2']);
    expect(openFlashMock).not.toHaveBeenCalled();
  });
});

describe('a sheet in use', () => {
  it('keeps arrows and taps from moving, and a report is about the Flash it was opened on', async () => {
    await render([ANA]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.report')!.click());
    await key('ArrowRight');
    await tap(300);
    await swipe(300, 100);
    expect(viewed()).toEqual(['a1']);
    expect(phase()).toBe('playing');
    const reason = container.querySelector<HTMLInputElement>('input[type="radio"]')!;
    await act(async () => reason.click());
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].at(-1)!.click();
    });
    await wait(0);
    expect(reportFlashMock.mock.calls[0]![1]).toBe('a1');
  });

  it('gives the focus back to More when it closes', async () => {
    await render([ANA]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.cancel')!.click());
    expect(document.activeElement).toBe(button('Swipe.flash.viewer.more'));
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await key('Escape');
    expect(document.activeElement).toBe(button('Swipe.flash.viewer.more'));
  });
});

describe('ONCE: a retry, and a way back', () => {
  it('retries only the file with the token it has: the view is asked once', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render([CAT]);
    await pressOpen();
    await pressOpen();
    expect(phase()).toBe('error');
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(phase()).toBe('playing');
    expect(viewed()).toEqual(['c1']);
    expect(fetched()).toHaveLength(2);
    expect(fetched()[0]).toBe(fetched()[1]);
  });

  it('after the token has run out (less a 5 s margin) the view is asked again and the server decides', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render([CAT]);
    await pressOpen();
    await pressOpen();
    await wait(54_000);
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    // Still inside the margin: the token is reused, no new view.
    expect(viewed()).toEqual(['c1']);
    await act(async () => root.unmount());
    root = createRoot(container);
  });

  it('a token past its life (60 s less the margin) asks the view again: re-issued, it plays', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render([CAT]);
    await pressOpen();
    await pressOpen();
    await wait(56_000);
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(viewed()).toEqual(['c1', 'c1']);
    expect(phase()).toBe('playing');
  });

  it('an expired token the server answers 404 is gone: on to the next', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render([CAT]);
    await pressOpen();
    await pressOpen();
    await wait(61_000);
    openFlashMock.mockResolvedValueOnce({ status: 'gone' });
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(viewed()).toEqual(['c1', 'c1', 'c2']);
    expect(container.querySelector('output')!.textContent).toContain('announceGone');
  });

  it('a 404 on the file with a reused token means it was served: gone, not “Try again”', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await render([CAT]);
    await pressOpen();
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(phase()).not.toBe('error');
    expect(viewed()).toEqual(['c1', 'c2']);
  });

  it('a spent ONCE Flash has no gate when swiped back to: the next Flash, no second view', async () => {
    await render([CAT, BEN]);
    await pressOpen();
    await pressOpen();
    await swipe(300, 100);
    expect(phase()).toBe('card');
    await swipe(100, 300);
    await wait(0);
    expect(phase()).not.toBe('gate');
    expect(viewed()).toEqual(['c1', 'c2']);
  });
});

describe('the guard and the keys held down', () => {
  it('does not count while the tab is hidden and restarts when it is back', async () => {
    await render([ANA]);
    await wait(300);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await wait(10_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await wait(499);
    await act(async () => button('Swipe.flash.viewer.open')!.click());
    expect(openFlashMock).not.toHaveBeenCalled();
    await wait(1);
    await act(async () => button('Swipe.flash.viewer.open')!.click());
    await wait(0);
    expect(viewed()).toEqual(['a1']);
  });

  it('ignores the auto-repeat of a held key on Open (card and gate)', async () => {
    await render([CAT]);
    await wait(600);
    const press = (repeat: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat,
        bubbles: true,
        cancelable: true,
      });
      button('Swipe.flash.viewer.open')!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(press(true)).toBe(true);
    expect(press(false)).toBe(false);
    await act(async () => button('Swipe.flash.viewer.open')!.click());
    await wait(600);
    expect(phase()).toBe('gate');
    expect(press(true)).toBe(true);
  });
});

describe('announcements', () => {
  it('a 404 and the next person’s card are both announced', async () => {
    openFlashMock.mockResolvedValueOnce({ status: 'gone' });
    await render([person('solo', ['s1']), BEN]);
    await pressOpen();
    const said = container.querySelector('output')!.textContent ?? '';
    expect(said).toContain('announceGone');
    expect(said).toContain('announceCard');
  });
});

describe('the keyboard and the bar at the bottom', () => {
  it('lifts the bottom bar by what the keyboard covers, follows it, and stops on unmount', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
    const remove = vi.spyOn(viewport, 'removeEventListener');
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    await render([ANA]);
    const shift = () => rootEl().style.getPropertyValue('--kb-shift');
    expect(shift()).toBe('0px');
    // The chrome ends at 693 (the mocked rect); the keyboard leaves 500 px visible.
    viewport.height = 500;
    await act(async () => viewport.dispatchEvent(new Event('resize')));
    expect(shift()).toBe('193px');
    viewport.offsetTop = 40;
    await act(async () => viewport.dispatchEvent(new Event('scroll')));
    expect(shift()).toBe('153px');
    viewport.height = 844;
    viewport.offsetTop = 0;
    await act(async () => viewport.dispatchEvent(new Event('resize')));
    expect(shift()).toBe('0px');
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
    Object.defineProperty(window, 'visualViewport', { value: undefined, configurable: true });
  });
});
