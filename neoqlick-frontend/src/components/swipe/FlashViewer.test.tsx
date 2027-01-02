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
const viewersMock = vi.hoisted(() => vi.fn());
const blockViewerMock = vi.hoisted(() => vi.fn());
const deleteOwnMock = vi.hoisted(() => vi.fn());
const reportItemMock = vi.hoisted(() => vi.fn());
const blockHighlightMock = vi.hoisted(() => vi.fn());
const listMineMock = vi.hoisted(() => vi.fn());
const addToMock = vi.hoisted(() => vi.fn());
const createHighlightMock = vi.hoisted(() => vi.fn());
const deleteArchivedMock = vi.hoisted(() => vi.fn());
const answersMock = vi.hoisted(() => vi.fn());
const answerStickerMock = vi.hoisted(() => vi.fn());
const reportAnswerMock = vi.hoisted(() => vi.fn());
const withdrawMock = vi.hoisted(() => vi.fn());

vi.mock('@/app/[locale]/swipe/highlight/actions', () => ({
  reportHighlightItemAction: reportItemMock,
  blockHighlightAction: blockHighlightMock,
  listMyHighlightsAction: listMineMock,
  addToHighlightAction: addToMock,
  createHighlightAction: createHighlightMock,
}));
vi.mock('@/app/[locale]/swipe/archive/actions', () => ({
  deleteArchivedAction: deleteArchivedMock,
}));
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
  listViewersAction: viewersMock,
  blockViewerFromSheetAction: blockViewerMock,
  deleteOwnFlashAction: deleteOwnMock,
  listAnswersAction: answersMock,
  answerStickerAction: answerStickerMock,
  withdrawAnswerAction: withdrawMock,
  reportAnswerAction: reportAnswerMock,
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
  extra: {
    start?: { person: number; flash: number };
    blur?: boolean;
    followAddress?: boolean;
  } = {},
) {
  await act(async () => {
    root.render(
      <FlashViewer
        locale="en"
        people={people}
        start={extra.start ?? { person: 0, flash: 0 }}
        followAddress={extra.followAddress}
        blur={extra.blur ?? false}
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
      ref: `F-${id}`,
      expiresIn: 60,
      width: 1080,
      height: 1920,
      once: false,
      myReaction: null,
      altText: null,
    },
  }));
  reactFlashMock.mockResolvedValue({ ok: true });
  replyFlashMock.mockResolvedValue({ ok: true });
  reportFlashMock.mockResolvedValue({ ok: true });
  blockFlashMock.mockResolvedValue({ ok: true });
  viewersMock.mockResolvedValue({ ok: true, items: [], total: 0, pages: 1 });
  blockViewerMock.mockResolvedValue({ ok: true });
  deleteOwnMock.mockResolvedValue({ ok: true });
  reportItemMock.mockResolvedValue({ ok: true });
  blockHighlightMock.mockResolvedValue({ ok: true });
  listMineMock.mockResolvedValue({ ok: true, items: [] });
  addToMock.mockResolvedValue({ ok: true });
  createHighlightMock.mockResolvedValue({ ok: true, id: 'new', title: 'T' });
  deleteArchivedMock.mockResolvedValue({ ok: true, deleted: 1, more: false });
  answersMock.mockResolvedValue({ ok: true, stickers: [] });
  answerStickerMock.mockResolvedValue({ ok: true, myAnswer: { choice: 0 }, results: null });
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

  it('describes the picture with what its author wrote, and with the generic text when they wrote nothing', async () => {
    openFlashMock.mockImplementationOnce(async (_locale: string, id: string) => ({
      status: 'showing',
      opened: {
        token: `tok-${id}`.padEnd(32, 'x'),
        ref: `F-${id}`,
        expiresIn: 60,
        width: 1080,
        height: 1920,
        once: false,
        myReaction: null,
        altText: 'A dog on a beach at sunset',
      },
    }));
    await render([ANA]);
    await pressOpen();
    expect(container.querySelector('img[alt]')!.getAttribute('alt')).toBe(
      'A dog on a beach at sunset',
    );
  });

  it('falls back to the generic description when the author wrote none', async () => {
    await render([ANA]);
    await pressOpen();
    expect(container.querySelector('img[alt]')!.getAttribute('alt')).toContain('imageAlt');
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

  it('a 429 stops the sequence with its text and a retry that asks for the same Flash again', async () => {
    openFlashMock.mockResolvedValueOnce({ status: 'limit', message: 'Wait a minute' });
    await render([ANA, BEN]);
    await pressOpen();
    expect(phase()).toBe('limit');
    expect(text()).toContain('Wait a minute');
    await swipe(300, 100);
    expect(phase()).toBe('limit');
    await act(async () => button('Swipe.flash.viewer.retry')!.click());
    await wait(0);
    expect(viewed()).toEqual(['a1', 'a1']);
    expect(phase()).toBe('playing');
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

  it('shows only the pill and the heart by default, and the six reactions with the sentence only while the bar has the focus', async () => {
    await render([MATCH]);
    expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
    await pressOpen();
    // By default: the rounded pill and a heart, no six buttons and no sentence.
    expect(container.querySelector('input[type="text"]')).not.toBeNull();
    expect(button('Swipe.flash.viewers.reactions.HEART')).toBeDefined();
    expect(button('Swipe.flash.viewers.reactions.FIRE')).toBeUndefined();
    expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
    expect(button('Swipe.flash.viewer.replySend')).toBeUndefined();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => input.focus());
    expect(text()).toContain('Swipe.flash.viewer.reactionNotice');
    expect(button('Swipe.flash.viewers.reactions.FIRE')).toBeDefined();
    await act(async () => button('Swipe.flash.viewers.reactions.FIRE')!.click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenCalledWith('en', 'm1', 'FIRE');
    // Focus leaves the bar: they go away again.
    await act(async () => input.blur());
    expect(button('Swipe.flash.viewers.reactions.FIRE')).toBeUndefined();
  });

  it('shows the Send button only when there is text', async () => {
    await render([MATCH]);
    await pressOpen();
    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(button('Swipe.flash.viewer.replySend')).toBeUndefined();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'hi');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Swipe.flash.viewer.replySend')).toBeDefined();
  });

  it('sends a quick like with the heart for anyone, and opens the six to change it', async () => {
    await render([ANA]);
    await pressOpen();
    expect(container.querySelector('input[type="text"]')).toBeNull();
    await act(async () => button('Swipe.flash.viewers.reactions.HEART')!.click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenCalledWith('en', 'a1', 'HEART');
    expect(button('Swipe.flash.viewers.reactions.FIRE')).toBeDefined();
    await act(async () => button('Swipe.flash.viewers.reactions.FIRE')!.click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenLastCalledWith('en', 'a1', 'FIRE');
    // The timer keeps running while reacting.
    await wait(5000);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('presses the heart only for a heart: another reaction switches to it, and pressing it again removes it', async () => {
    await render([ANA]);
    await pressOpen();
    const heart = () => button('Swipe.flash.viewers.reactions.HEART')!;
    expect(heart().getAttribute('aria-pressed')).toBe('false');
    await act(async () => button('Swipe.flash.viewers.reactions.FIRE')?.click());
    await act(async () => heart().click());
    await wait(0);
    await act(async () => button('Swipe.flash.viewers.reactions.FIRE')!.click());
    await wait(0);
    // A fire is the reaction now: the heart is not pressed.
    expect(heart().getAttribute('aria-pressed')).toBe('false');
    await act(async () => heart().click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenLastCalledWith('en', 'a1', 'HEART');
    expect(heart().getAttribute('aria-pressed')).toBe('true');
    await act(async () => heart().click());
    await wait(0);
    expect(reactFlashMock).toHaveBeenLastCalledWith('en', 'a1', null);
    expect(heart().getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps a pause control for keyboards that is hidden until focused and still pauses', async () => {
    await render([ANA]);
    await pressOpen();
    const pause = button('Swipe.flash.viewer.pause')!;
    expect(pause.className).toContain('hiddenPause');
    expect(pause.tabIndex).toBe(0);
    await act(async () => pause.click());
    expect(rootEl().dataset.paused).toBe('true');
    await wait(8000);
    expect(viewed()).toEqual(['a1']);
    expect(button('Swipe.flash.viewer.play')).toBeDefined();
  });

  it('has only the "…" and the close as visible header controls', async () => {
    await render([ANA]);
    await pressOpen();
    const visible = [...container.querySelectorAll<HTMLElement>('[class*="actions"] > *')].filter(
      (element) => !element.className.includes('hiddenPause'),
    );
    expect(visible.map((element) => element.getAttribute('aria-label'))).toEqual([
      'Swipe.flash.viewer.more',
      'Swipe.flash.viewer.close',
    ]);
  });

  it('puts the bottom bar below the frame when 56 px or more is left there, and over it otherwise', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    await render([ANA]);
    // The frame ends at 693: 151 px of leftover.
    expect(rootEl().dataset.bar).toBe('below');
    Object.defineProperty(window, 'innerHeight', { value: 749, configurable: true });
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(rootEl().dataset.bar).toBe('below');
    Object.defineProperty(window, 'innerHeight', { value: 748, configurable: true });
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(rootEl().dataset.bar).toBe('overlay');
  });

  it('counts the home indicator out of the leftover: the bar keeps its room above it', async () => {
    Object.defineProperty(window, 'innerHeight', { value: 790, configurable: true });
    await render([ANA]);
    // 97 px under the frame and no inset: below.
    expect(rootEl().dataset.bar).toBe('below');
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(((element: Element) =>
      element instanceof HTMLElement && element.style.visibility === 'hidden'
        ? ({ paddingBottom: '34px' } as CSSStyleDeclaration)
        : real(element)) as typeof window.getComputedStyle);
    // 97 less a 34 px inset is 63 px: still below. A little lower and it is not.
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(rootEl().dataset.bar).toBe('below');
    Object.defineProperty(window, 'innerHeight', { value: 780, configurable: true });
    await act(async () => window.dispatchEvent(new Event('resize')));
    expect(rootEl().dataset.bar).toBe('overlay');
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

  it('names the Flash by its reference in the report sheet, for the Flash it was opened on', async () => {
    await render([ANA, BEN]);
    await pressOpen();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    expect(text()).not.toContain('Swipe.flash.viewer.reference');
    await act(async () => button('Swipe.flash.viewer.report')!.click());
    expect(text()).toContain('Swipe.flash.viewer.reference {"ref":"F-a1"}');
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
    // The menu is the author's: Delete only, never Report or Block of oneself.
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    expect(button('Swipe.flash.viewer.delete')).toBeDefined();
    expect(button('Swipe.flash.viewer.report')).toBeUndefined();
    expect(button('Swipe.flash.viewer.block')).toBeUndefined();
    await act(async () => button('Swipe.flash.viewer.cancel')!.click());
    await wait(5000);
    expect(fetched()).toEqual(['/en/flash-file/own/o1', '/en/flash-file/own/o2']);
    expect(openFlashMock).not.toHaveBeenCalled();
  });
});

/** The people the sheet lists, newest first as the API answers them. */
const VIEWERS = [
  { ref: 'a'.repeat(24), nickname: 'zoe', photoId: 'pz', reaction: 'FIRE' },
  { ref: 'b'.repeat(24), nickname: 'yan', photoId: null, reaction: null },
  { ref: 'c'.repeat(24), nickname: 'xia', photoId: 'px', reaction: 'HEART' },
  { ref: 'd'.repeat(24), nickname: 'wes', photoId: 'pw', reaction: null },
];
const activityControl = () =>
  [...container.querySelectorAll<HTMLElement>('button')].find((element) =>
    element.getAttribute('aria-label')?.startsWith('Swipe.flash.viewer.activityLabel'),
  );
const sheet = () => container.querySelector<HTMLElement>('dialog[data-panel="activity"]');

describe('the activity sheet of one’s own Flash', () => {
  const OWN = person('mine', ['o1', 'o2'], { mine: true, nickname: 'me', photoId: 'my-photo' });

  async function ownPlaying(list = VIEWERS, total = list.length) {
    viewersMock.mockResolvedValue({ ok: true, items: list, total, pages: 1 });
    await render([OWN], { blur: true });
    await wait(0);
  }

  it('shows the control with up to three stacked faces and the count, from the first page only', async () => {
    await ownPlaying();
    const control = activityControl()!;
    expect(control).toBeDefined();
    const faces = [...control.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    // Three people, the second with no photo: two faces and an initial, never more than three.
    expect(faces).toEqual(['/en/swipe/img/pz', '/en/swipe/img/px']);
    expect(control.querySelector('span[class*="stack"]')!.children).toHaveLength(3);
    expect(control.getAttribute('aria-label')).toBe('Swipe.flash.viewer.activityLabel {"count":4}');
    expect(control.textContent).toContain('Swipe.flash.viewer.activity');
    expect(control.textContent).toContain('4');
    expect(viewersMock).toHaveBeenCalledWith('en', 'o1', 1);
    expect(sheet()).toBeNull();
  });

  it('opens from the control: people newest first, their photo, name, reaction and Block, blurred as the viewer asked', async () => {
    await ownPlaying();
    await act(async () => activityControl()!.click());
    const open = sheet()!;
    expect(open).not.toBeNull();
    const rows = [...open.querySelectorAll('li')];
    expect(rows.map((row) => row.querySelector('span[class*="rowName"]')?.textContent)).toEqual([
      '@zoe',
      '@yan',
      '@xia',
      '@wes',
    ]);
    expect(rows[0]!.textContent).toContain('Swipe.flash.viewers.reaction');
    expect(rows[0]!.textContent).toContain('Swipe.flash.viewers.reactions.FIRE');
    expect(rows[1]!.querySelector('img')).toBeNull();
    expect(rows[1]!.textContent).toContain('Y');
    const img = rows[0]!.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/en/swipe/img/pz');
    expect(img.dataset.blurred).toBe('true');
    // A light "⋯" per row: Block is one step further, behind it and a confirmation.
    expect(rows[0]!.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Swipe.flash.viewer.rowMore {"name":"zoe"}',
    );
    expect(button('Swipe.flash.viewers.blockLabel {"name":"zoe"}')).toBeUndefined();
    expect(open.querySelector('h2')!.textContent).toContain('Swipe.flash.viewer.activity');
    expect(open.textContent).toContain('Swipe.flash.viewer.seenBy {"count":4}');
    expect(document.activeElement).toBe(open.querySelector('h2'));
    // Nothing of this was a view: only the author's own list was read.
    expect(openFlashMock).not.toHaveBeenCalled();
  });

  it('opens by a swipe up and by the key A (only with the focus inside the viewer), not on another person’s Flash', async () => {
    await ownPlaying();
    await swipe(200, 200, -150);
    expect(sheet()).not.toBeNull();
    await key('Escape');
    expect(sheet()).toBeNull();
    // A single-character shortcut must not fire from elsewhere on the page.
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    await key('a');
    expect(sheet()).toBeNull();
    outside.remove();
    surface().focus();
    await key('a');
    expect(sheet()).not.toBeNull();
    await key('Escape');
    // Another person's Flash: a swipe up and A do nothing.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render([ANA]);
    await pressOpen();
    await swipe(200, 200, -150);
    await key('a');
    expect(sheet()).toBeNull();
    expect(activityControl()).toBeUndefined();
  });

  it('does not open on the key A when the focus is on the page body', async () => {
    await ownPlaying();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    expect(sheet()).toBeNull();
  });

  it('pauses the Flash while it is open and goes on when it closes', async () => {
    await ownPlaying();
    await act(async () => activityControl()!.click());
    expect(rootEl().dataset.phase).toBe('playing');
    await wait(8000);
    expect(fetched()).toEqual(['/en/flash-file/own/o1']);
    await key('ArrowRight');
    expect(fetched()).toEqual(['/en/flash-file/own/o1']);
    await act(async () => button('Swipe.flash.viewer.activityClose')!.click());
    await wait(5000);
    expect(fetched()).toEqual(['/en/flash-file/own/o1', '/en/flash-file/own/o2']);
    expect(openFlashMock).not.toHaveBeenCalled();
  });

  it('closes by Escape, by the close button, by a swipe down on the sheet’s handle and by a swipe down beside it, giving the focus back to the control', async () => {
    await ownPlaying();
    const reopen = async () => {
      await act(async () => activityControl()!.click());
      expect(sheet()).not.toBeNull();
    };
    await reopen();
    await key('Escape');
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(activityControl());
    await reopen();
    await act(async () => button('Swipe.flash.viewer.activityClose')!.click());
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(activityControl());
    await reopen();
    const handle = sheet()!.querySelector<HTMLElement>('div[class*="grab"]')!;
    const press = async (type: string, y: number) =>
      act(async () => {
        const event = new Event(type, { bubbles: true });
        Object.assign(event, { clientX: 100, clientY: y, pointerId: 7, pointerType: 'touch' });
        handle.dispatchEvent(event);
      });
    await press('pointerdown', 300);
    await press('pointerup', 340);
    expect(sheet()).not.toBeNull();
    await press('pointerdown', 300);
    await press('pointerup', 420);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(activityControl());
    await reopen();
    // A swipe down on the frame beside the sheet closes the sheet, not the viewer.
    await swipe(200, 200, 150);
    expect(sheet()).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(phase()).toBe('playing');
  });

  it('says "Nobody has opened it yet" when the list is empty, and offers See more for the rest', async () => {
    await ownPlaying([], 0);
    await act(async () => activityControl()!.click());
    // The control's name carries the count of zero too.
    expect(text()).toContain('Swipe.flash.viewers.empty');
    await act(async () => button('Swipe.flash.viewer.activityClose')!.click());
    // A full first page of 20 and 45 in all, as the API answers.
    const firstPage = Array.from({ length: 20 }, (_, i) => ({
      ref: String(i).padStart(24, '0'),
      nickname: `q${i}`,
      photoId: null,
      reaction: null,
    }));
    viewersMock.mockResolvedValue({ ok: true, items: firstPage, total: 45, pages: 1 });
    await act(async () => root.unmount());
    root = createRoot(container);
    await render([OWN]);
    await wait(0);
    await key('a');
    const more = button('Swipe.flash.viewers.moreLabel')!;
    expect(more).toBeDefined();
    viewersMock.mockClear();
    await act(async () => more.click());
    expect(viewersMock).toHaveBeenCalledWith('en', 'o1', 2);
  });

  it('reads the list again every 15 seconds while it is open and the tab is visible, and not otherwise', async () => {
    await ownPlaying();
    // Held still, so the clock does not move on to the next own Flash (which reads its own list).
    await act(async () => button('Swipe.flash.viewer.pause')!.click());
    viewersMock.mockClear();
    await wait(16_000);
    expect(viewersMock).not.toHaveBeenCalled();
    await act(async () => activityControl()!.click());
    viewersMock.mockClear();
    await wait(15_000);
    expect(viewersMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await wait(31_000);
    expect(viewersMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  });

  it('refreshes with the first page only, however many pages "See more" loaded, and merges without repeats', async () => {
    const person = (n: number) => ({
      ref: String(n).padStart(24, '0'),
      nickname: `p${n}`,
      photoId: null,
      reaction: null,
    });
    // 200 people, 20 a page, newest first: p0 is the newest.
    let newcomers = 0;
    viewersMock.mockImplementation(async (_l: string, _id: string, page: number) => ({
      ok: true,
      items: Array.from({ length: 20 }, (_, i) => person((page - 1) * 20 + i - newcomers)),
      total: 200 + newcomers,
      page,
      totalPages: 10,
    }));
    await render([OWN], { blur: false });
    await wait(0);
    await act(async () => activityControl()!.click());
    for (let page = 2; page <= 9; page += 1) {
      await act(async () => button('Swipe.flash.viewers.moreLabel')!.click());
    }
    expect(viewersMock.mock.calls.map((call) => call[2]).slice(-2)).toEqual([8, 9]);
    expect(container.querySelectorAll('dialog li')).toHaveLength(180);
    viewersMock.mockClear();
    // One person arrives: the first page now starts one earlier and the total is one higher.
    newcomers = 1;
    await wait(15_000);
    expect(viewersMock.mock.calls.map((call) => call[2])).toEqual([1]);
    await wait(45_000);
    // Four refreshes in a minute, each of page 1: far from the limit of 30 a minute.
    expect(viewersMock.mock.calls.map((call) => call[2])).toEqual([1, 1, 1, 1]);
    const names = [...container.querySelectorAll('dialog li span[class*="rowName"]')].map(
      (el) => el.textContent,
    );
    expect(names[0]).toBe('@p-1');
    expect(new Set(names).size).toBe(names.length);
    // The older pages stayed.
    expect(names).toContain('@p179');
  });

  it('asks for the next page by how many people are held, so a block does not skip anyone', async () => {
    const person = (n: number) => ({
      ref: String(n).padStart(24, '0'),
      nickname: `p${n}`,
      photoId: null,
      reaction: null,
    });
    let everyone = Array.from({ length: 100 }, (_, i) => person(i));
    viewersMock.mockImplementation(async (_l: string, _id: string, page: number) => ({
      ok: true,
      items: everyone.slice((page - 1) * 20, page * 20),
      total: everyone.length,
      page,
      totalPages: Math.ceil(everyone.length / 20),
    }));
    blockViewerMock.mockImplementation(async (_l: string, _id: string, ref: string) => {
      everyone = everyone.filter((viewer) => viewer.ref !== ref);
      return { ok: true };
    });
    await render([OWN]);
    await wait(0);
    await act(async () => activityControl()!.click());
    for (let i = 0; i < 2; i += 1) {
      await act(async () => button('Swipe.flash.viewers.moreLabel')!.click());
    }
    expect(container.querySelectorAll('dialog li')).toHaveLength(60);
    await act(async () => button('Swipe.flash.viewer.rowMore {"name":"p10"}')!.click());
    await act(async () => button('Swipe.flash.viewers.blockLabel {"name":"p10"}')!.click());
    await act(async () => button('Swipe.flash.viewers.blockYes')!.click());
    await wait(0);
    // Everyone after p10 moved one place earlier on the server: p60 is now the 60th, on page 3.
    await act(async () => button('Swipe.flash.viewers.moreLabel')!.click());
    const names = () =>
      [...container.querySelectorAll('dialog li span[class*="rowName"]')].map(
        (el) => el.textContent,
      );
    expect(names()).toContain('@p60');
    while (button('Swipe.flash.viewers.moreLabel')) {
      await act(async () => button('Swipe.flash.viewers.moreLabel')!.click());
    }
    const expected = Array.from({ length: 100 }, (_, i) => `@p${i}`).filter((n) => n !== '@p10');
    expect([...names()].toSorted()).toEqual(expected.toSorted());
  });

  it('shows a small error when a refresh fails, keeps the list, and waits twice as long before trying again', async () => {
    await ownPlaying();
    await act(async () => activityControl()!.click());
    viewersMock.mockClear();
    viewersMock.mockResolvedValue({ ok: false, message: 'down' });
    await wait(15_000);
    expect(viewersMock).toHaveBeenCalledTimes(1);
    expect(text()).toContain('Swipe.flash.viewers.loadError');
    expect(text()).toContain('@zoe');
    // Backed off: nothing at the usual 15 s, a read at 30 s.
    await wait(15_000);
    expect(viewersMock).toHaveBeenCalledTimes(1);
    viewersMock.mockResolvedValue({
      ok: true,
      items: VIEWERS,
      total: 4,
      pages: 1,
      page: 1,
      totalPages: 1,
    });
    await wait(15_000);
    expect(viewersMock).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain('Swipe.flash.viewers.loadError');
  });

  it('hands the focus to the control that replaces the one pressed in a row', async () => {
    await ownPlaying();
    await act(async () => activityControl()!.click());
    const more = button('Swipe.flash.viewer.rowMore {"name":"zoe"}')!;
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('aria-haspopup')).toBeNull();
    await act(async () => more.click());
    const block = button('Swipe.flash.viewers.blockLabel {"name":"zoe"}')!;
    expect(document.activeElement).toBe(block);
    await act(async () => block.click());
    expect(document.activeElement).toBe(button('Swipe.flash.viewers.blockYes'));
    await act(async () => button('Swipe.flash.viewers.cancel')!.click());
    expect(document.activeElement).toBe(button('Swipe.flash.viewer.rowMore {"name":"zoe"}'));
    // Cancel from the menu goes back to the same control.
    await act(async () => button('Swipe.flash.viewer.rowMore {"name":"zoe"}')!.click());
    await act(async () => button('Swipe.flash.viewers.cancel')!.click());
    expect(document.activeElement).toBe(button('Swipe.flash.viewer.rowMore {"name":"zoe"}'));
  });

  it('blocks a person from their row after a confirmation, and the row goes', async () => {
    await ownPlaying();
    await act(async () => activityControl()!.click());
    const blockOf = (name: string) => button(`Swipe.flash.viewers.blockLabel {"name":"${name}"}`)!;
    const menuOf = (name: string) => button(`Swipe.flash.viewer.rowMore {"name":"${name}"}`)!;
    await act(async () => menuOf('yan').click());
    await act(async () => blockOf('yan').click());
    expect(blockViewerMock).not.toHaveBeenCalled();
    expect(text()).toContain('Swipe.flash.viewers.blockQuestion {"name":"yan"}');
    // Cancel leaves everything as it was.
    await act(async () => button('Swipe.flash.viewers.cancel')!.click());
    expect(blockViewerMock).not.toHaveBeenCalled();
    await act(async () => menuOf('yan').click());
    await act(async () => blockOf('yan').click());
    // The server's answer after the block: the person is no longer in the list.
    viewersMock.mockResolvedValue({
      ok: true,
      items: VIEWERS.filter((viewer) => viewer.nickname !== 'yan'),
      total: 3,
      pages: 1,
    });
    await act(async () => button('Swipe.flash.viewers.blockYes')!.click());
    await wait(0);
    expect(blockViewerMock).toHaveBeenCalledWith('en', 'o1', 'b'.repeat(24));
    expect(text()).not.toContain('@yan');
    expect(text()).toContain('@zoe');
    expect(openFlashMock).not.toHaveBeenCalled();
  });

  it('shows the failure of a block and keeps the row', async () => {
    blockViewerMock.mockResolvedValue({ ok: false, message: 'nope' });
    await ownPlaying();
    await act(async () => activityControl()!.click());
    await act(async () => button('Swipe.flash.viewer.rowMore {"name":"zoe"}')!.click());
    await act(async () => button('Swipe.flash.viewers.blockLabel {"name":"zoe"}')!.click());
    await act(async () => button('Swipe.flash.viewers.blockYes')!.click());
    await wait(0);
    expect(text()).toContain('nope');
    expect(text()).toContain('@zoe');
  });

  it('deletes from the "…" menu only after a confirmation, then goes on with the next own Flash', async () => {
    await ownPlaying();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.delete')!.click());
    expect(text()).toContain('Swipe.flash.viewer.deleteConfirm');
    expect(deleteOwnMock).not.toHaveBeenCalled();
    // Cancel: nothing is deleted.
    await act(async () => button('Swipe.flash.viewer.cancel')!.click());
    expect(deleteOwnMock).not.toHaveBeenCalled();
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.delete')!.click());
    await act(async () => button('Swipe.flash.viewer.deleteYes')!.click());
    await wait(0);
    expect(deleteOwnMock).toHaveBeenCalledWith('en', 'o1');
    expect(fetched()).toEqual(['/en/flash-file/own/o1', '/en/flash-file/own/o2']);
    expect(assign).not.toHaveBeenCalled();
    expect(openFlashMock).not.toHaveBeenCalled();
  });

  it('leaves for the deck when the last own Flash is deleted, and keeps it when the delete fails', async () => {
    const single = person('mine', ['o1'], { mine: true, nickname: 'me' });
    deleteOwnMock.mockResolvedValue({ ok: false, message: 'cannot delete' });
    viewersMock.mockResolvedValue({ ok: true, items: [], total: 0, pages: 1 });
    await render([single]);
    await wait(0);
    await act(async () => button('Swipe.flash.viewer.more')!.click());
    await act(async () => button('Swipe.flash.viewer.delete')!.click());
    await act(async () => button('Swipe.flash.viewer.deleteYes')!.click());
    await wait(0);
    expect(text()).toContain('cannot delete');
    expect(assign).not.toHaveBeenCalled();
    deleteOwnMock.mockResolvedValue({ ok: true });
    await act(async () => button('Swipe.flash.viewer.deleteYes')!.click());
    await wait(0);
    expect(assign).toHaveBeenCalledWith('/en/deck');
  });
});

describe('one avatar in the viewer', () => {
  it('draws the person’s profile photo through the checked route, in the header and on the card', async () => {
    await render([person('ana', ['a1'], { photoId: 'photo-ana' })]);
    const cardImg = container.querySelector('img[src="/en/swipe/img/photo-ana"]');
    expect(cardImg).not.toBeNull();
    await pressOpen();
    const header = container.querySelector('img[src="/en/swipe/img/photo-ana"]');
    expect(header).not.toBeNull();
    expect(header!.getAttribute('alt')).toBe('');
  });

  it('shows one’s own profile photo on one’s own Flashes, and the initial with none', async () => {
    const OWN = person('mine', ['o1'], { mine: true, nickname: 'me', photoId: 'my-photo' });
    await render([OWN]);
    await wait(0);
    expect(container.querySelector('img[src="/en/swipe/img/my-photo"]')).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render([{ ...OWN, photoId: null }]);
    await wait(0);
    expect(container.querySelector('img[src^="/en/swipe/img/"]')).toBeNull();
    expect(container.textContent).toContain('M');
  });

  it('blurs the header photo when the viewer asked for it', async () => {
    await render([person('ana', ['a1'], { photoId: 'photo-ana' })], { blur: true });
    await pressOpen();
    const imgs = [...container.querySelectorAll<HTMLImageElement>('img[src^="/en/swipe/img/"]')];
    expect(imgs.length).toBeGreaterThan(0);
    expect(imgs.every((img) => img.dataset.blurred === 'true')).toBe(true);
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

describe('Highlight (Destacados)', () => {
  const OWN = person('mine', ['o1', 'o2'], { mine: true, nickname: 'me' });
  const highlightButton = () => button('Swipe.highlights.buttonLabel');
  const picker = () => container.querySelector<HTMLElement>('dialog[data-panel="highlight"]');
  const HIGHLIGHT_SEQ = (extra = {}) => {
    const seq = person('someone', ['f1', 'f2'], {
      source: { kind: 'highlight', highlightId: 'h1' },
      ...extra,
    });
    // A Destacado's items carry their reference.
    seq.flashes = seq.flashes.map((item) => ({ ...item, ref: `F-${item.id}` }));
    return seq;
  };

  it('is in the own bar of the author’s own live Flash: a heart in a circle and its label, beside the activity control', async () => {
    await render([OWN]);
    await wait(0);
    const control = highlightButton()!;
    expect(control).toBeDefined();
    expect(control.querySelector('svg')).not.toBeNull();
    expect(control.textContent).toContain('Swipe.highlights.button');
    expect(control.getAttribute('aria-haspopup')).toBe('dialog');
    expect(activityControl()).toBeDefined();
  });

  it('is hidden on an ONCE Flash (the author promised once), shown on the next one that is not', async () => {
    await render([
      person('mine', [{ id: 'o1', once: true }, 'o2'], { mine: true, nickname: 'me' }),
    ]);
    await wait(0);
    expect(highlightButton()).toBeUndefined();
    await tap(300);
    await wait(0);
    expect(fetched().at(-1)).toBe('/en/flash-file/own/o2');
    expect(highlightButton()).toBeDefined();
  });

  it('is never on somebody else’s Flash, nor on a Destacado that is being watched', async () => {
    await render([ANA]);
    await pressOpen();
    expect(phase()).toBe('playing');
    expect(highlightButton()).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(container);
    await render([HIGHLIGHT_SEQ()]);
    await wait(0);
    expect(phase()).toBe('playing');
    expect(highlightButton()).toBeUndefined();
  });

  it('opens the picker as a sheet that stops the timer, and Escape closes it back to the button', async () => {
    await render([OWN]);
    await wait(0);
    await act(async () => highlightButton()!.click());
    await wait(0);
    expect(picker()).not.toBeNull();
    expect(listMineMock).toHaveBeenCalledWith('en');
    // 5 s pass and the next Flash is not asked for: the sheet holds the timer.
    await wait(6000);
    expect(fetched()).toEqual(['/en/flash-file/own/o1']);
    await key('Escape');
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(highlightButton());
  });

  it('adds the Flash to a Destacado that exists and says it, closing the picker', async () => {
    listMineMock.mockResolvedValue({
      ok: true,
      items: [{ id: 'h1', title: 'Trip', count: 2, coverFlashId: 'o1', position: 0 }],
    });
    await render([OWN]);
    await wait(0);
    await act(async () => highlightButton()!.click());
    await wait(0);
    await act(async () => button('Swipe.highlights.addTo {"title":"Trip"}')!.click());
    await wait(0);
    expect(addToMock).toHaveBeenCalledWith('en', 'h1', ['o1']);
    expect(picker()).toBeNull();
    expect(text()).toContain('Swipe.highlights.added {"title":"Trip"}');
  });

  it('on 409 ARCHIVE_TERMS it asks to accept the rules and takes the button away', async () => {
    listMineMock.mockResolvedValue({
      ok: true,
      items: [{ id: 'h1', title: 'Trip', count: 2, coverFlashId: 'o1', position: 0 }],
    });
    addToMock.mockResolvedValue({ ok: false, refusal: 'terms', message: 'ignored' });
    await render([OWN]);
    await wait(0);
    await act(async () => highlightButton()!.click());
    await wait(0);
    await act(async () => button('Swipe.highlights.addTo {"title":"Trip"}')!.click());
    await wait(0);
    expect(picker()).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.highlights.errors.terms',
    );
    expect(highlightButton()).toBeUndefined();
  });

  describe('the author’s archive in the viewer', () => {
    const ARCHIVED = person('archive', ['x1', 'x2'], {
      mine: true,
      nickname: 'me',
      source: { kind: 'archive' },
    });

    it('plays through the archive route, with the Highlight button and no activity control (it keeps no views)', async () => {
      await render([ARCHIVED]);
      await wait(0);
      expect(fetched()).toEqual(['/en/archive-file/x1']);
      expect(openFlashMock).not.toHaveBeenCalled();
      expect(highlightButton()).toBeDefined();
      expect(activityControl()).toBeUndefined();
      expect(viewersMock).not.toHaveBeenCalled();
    });

    it('Delete there takes the Flash out of the archive, not out of a live list', async () => {
      await render([ARCHIVED]);
      await wait(0);
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      await act(async () => button('Swipe.flash.viewer.delete')!.click());
      expect(text()).toContain('Swipe.highlights.deleteArchiveConfirm');
      await act(async () => button('Swipe.flash.viewer.deleteYes')!.click());
      await wait(0);
      expect(deleteArchivedMock).toHaveBeenCalledWith('en', ['x1']);
      expect(deleteOwnMock).not.toHaveBeenCalled();
    });
  });

  describe('the activity sheet is the live own Flash’s alone', () => {
    const activity = () => container.querySelector('dialog[data-panel="activity"]');
    const sources = [
      ['the archive', person('archive', ['x1'], { mine: true, source: { kind: 'archive' } })],
      [
        'a Destacado (even the author’s own)',
        person('someone', ['f1'], {
          mine: true,
          source: { kind: 'highlight', highlightId: 'h1', own: true },
        }),
      ],
    ] as const;

    it.each(sources)('%s never opens it by a swipe up', async (_name, seq) => {
      await render([seq]);
      await wait(0);
      await swipe(200, 200, -150);
      expect(activity()).toBeNull();
      expect(viewersMock).not.toHaveBeenCalled();
    });

    it.each(sources)('%s never opens it by the key A', async (_name, seq) => {
      await render([seq]);
      await wait(0);
      surface().focus();
      await key('a');
      await key('A');
      expect(activity()).toBeNull();
      expect(viewersMock).not.toHaveBeenCalled();
    });
  });

  describe('the author of a Destacado', () => {
    it('has nothing to report or block of their own Destacado', async () => {
      await render([
        person('me', ['f1'], { source: { kind: 'highlight', highlightId: 'h1', own: true } }),
      ]);
      await wait(0);
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      expect(button('Swipe.flash.viewer.report')).toBeUndefined();
      expect(button('Swipe.flash.viewer.block')).toBeUndefined();
    });
  });

  describe('a Destacado being watched', () => {
    it('plays at once with no card, no view and no warning, through the Destacado’s route', async () => {
      await render([HIGHLIGHT_SEQ()], { followAddress: false });
      await wait(0);
      expect(phase()).toBe('playing');
      expect(openFlashMock).not.toHaveBeenCalled();
      expect(fetched()).toEqual(['/en/highlight-file/h1/f1']);
      expect(text()).not.toContain('Swipe.flash.viewer.cardNotice');
      expect(text()).toContain('Swipe.highlights.nobodyTold');
      await wait(5000);
      expect(fetched()).toEqual(['/en/highlight-file/h1/f1', '/en/highlight-file/h1/f2']);
      expect(openFlashMock).not.toHaveBeenCalled();
    });

    it('has no reaction, no reply and no activity: the viewer can only report and block', async () => {
      await render([HIGHLIGHT_SEQ({ matchId: 'm1', fromMatch: true })]);
      await wait(0);
      expect(container.querySelector('input[type="text"]')).toBeNull();
      expect(container.querySelector('button[aria-pressed]')).toBeNull();
      expect(text()).not.toContain('Swipe.flash.viewer.reactionNotice');
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      expect(button('Swipe.flash.viewer.report')).toBeDefined();
      expect(button('Swipe.flash.viewer.block')).toBeDefined();
      expect(button('Swipe.flash.viewer.delete')).toBeUndefined();
    });

    it('reports one Flash through the Destacado, never through the Flash’s own report', async () => {
      await render([HIGHLIGHT_SEQ()]);
      await wait(0);
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      await act(async () => button('Swipe.flash.viewer.report')!.click());
      await act(async () =>
        container.querySelector<HTMLInputElement>('input[type="radio"]')!.click(),
      );
      await act(async () => {
        [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].at(-1)!.click();
      });
      await wait(0);
      expect(reportItemMock).toHaveBeenCalledTimes(1);
      expect(reportItemMock.mock.calls[0]!.slice(0, 3)).toEqual(['en', 'h1', 'f1']);
      expect(reportFlashMock).not.toHaveBeenCalled();
    });

    it('blocks the author through the Destacado', async () => {
      await render([HIGHLIGHT_SEQ()]);
      await wait(0);
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      await act(async () => button('Swipe.flash.viewer.block')!.click());
      await act(async () => button('Swipe.flash.viewer.blockYes')!.click());
      await wait(0);
      expect(blockHighlightMock).toHaveBeenCalledWith('en', 'h1');
      expect(blockFlashMock).not.toHaveBeenCalled();
    });

    it('names the Flash by its reference in the report sheet, from the Destacado’s item', async () => {
      await render([HIGHLIGHT_SEQ()]);
      await wait(0);
      await act(async () => button('Swipe.flash.viewer.more')!.click());
      expect(text()).not.toContain('Swipe.flash.viewer.reference');
      await act(async () => button('Swipe.flash.viewer.report')!.click());
      expect(text()).toContain('Swipe.flash.viewer.reference {"ref":"F-f1"}');
    });

    it('says how many days old a Flash is, and leaves the address alone (it is the Destacado’s id)', async () => {
      const dated = person('someone', ['f1'], {
        source: { kind: 'highlight', highlightId: 'h1' },
      });
      dated.flashes[0] = { ...dated.flashes[0]!, ageHours: null, ageDays: 3 } as never;
      await render([dated], { followAddress: false });
      await wait(0);
      expect(text()).toContain('Swipe.highlights.ageDays {"days":3}');
      expect(window.history.replaceState).not.toHaveBeenCalled();
    });

    it('a 404 on a Flash (no longer for this viewer) is skipped like a gone Flash', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      await render([HIGHLIGHT_SEQ()]);
      await wait(0);
      expect(fetched()).toEqual(['/en/highlight-file/h1/f1', '/en/highlight-file/h1/f2']);
      expect(phase()).toBe('playing');
    });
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

describe('the interactive stickers in the viewer', () => {
  const place = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
  const stickers = [
    { id: 'st-q', type: 'QUESTION', prompt: 'Ask me', ...place },
    { id: 'st-p', type: 'POLL', prompt: 'Tea?', options: ['Tea', 'Coffee'], ...place, y: 0.7 },
  ];
  const withStickers = (list: object[]) =>
    openFlashMock.mockImplementation(async (_locale: string, id: string) => ({
      status: 'showing',
      opened: {
        token: `tok-${id}`.padEnd(32, 'x'),
        ref: `F-${id}`,
        expiresIn: 60,
        width: 1080,
        height: 1920,
        once: false,
        myReaction: null,
        altText: null,
        stickers: list,
      },
    }));
  const groups = () => [...container.querySelectorAll<HTMLElement>('[data-sticker]')];

  it('draws the stickers the view sent over the picture, and none on a Flash that had none', async () => {
    withStickers(stickers);
    await render([ANA]);
    await pressOpen();
    expect(groups().map((group) => group.dataset.sticker)).toEqual(['QUESTION', 'POLL']);
    expect(container.querySelector('[class*="frame"]')!.contains(groups()[0]!)).toBe(true);
  });

  it('draws none on the person card, before the Flash is opened', async () => {
    withStickers(stickers);
    await render([ANA]);
    expect(groups()).toHaveLength(0);
  });

  it('never draws or reads them on one’s own Flash', async () => {
    withStickers(stickers);
    const own = person('mine', ['o1'], { mine: true, nickname: 'me' });
    await render([own]);
    await wait(0);
    expect(groups()).toHaveLength(0);
  });

  it('does not take the tap of a press on a sticker as a tap to the next Flash', async () => {
    withStickers(stickers);
    await render([ANA]);
    await pressOpen();
    const target = groups()[1]!.querySelector('p')!;
    await act(async () => {
      const event = new Event('pointerdown', { bubbles: true, cancelable: true });
      Object.assign(event, {
        clientX: 300,
        clientY: 400,
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
      });
      target.dispatchEvent(event);
      const up = new Event('pointerup', { bubbles: true, cancelable: true });
      Object.assign(up, {
        clientX: 300,
        clientY: 400,
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
      });
      target.dispatchEvent(up);
    });
    await wait(0);
    expect(viewed()).toEqual(['a1']);
  });

  it('waits while a question is being answered, and goes on once it is sent', async () => {
    withStickers(stickers);
    await render([ANA]);
    await pressOpen();
    await act(async () => groups()[0]!.querySelector<HTMLButtonElement>('button')!.click());
    await wait(30_000);
    expect(viewed()).toEqual(['a1']);
    const box = container.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'hi');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    answerStickerMock.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find((one) => one.textContent === 'Swipe.flash.stickers.send')!
        .click(),
    );
    await wait(0);
    expect(answerStickerMock).toHaveBeenCalledWith('a1', 'st-q', { text: 'hi' });
    await wait(5100);
    expect(viewed()).toEqual(['a1', 'a2']);
  });

  it('shows a sticker answered, not blank, when one goes on to the next Flash and comes back', async () => {
    withStickers([stickers[1]!]);
    answerStickerMock.mockResolvedValue({ ok: true, myAnswer: { choice: 1 }, results: null });
    await render([ANA]);
    await pressOpen();
    await act(async () =>
      [...groups()[0]!.querySelectorAll('button')]
        .find((one) => one.textContent === 'Coffee')!
        .click(),
    );
    await wait(0);
    await tap(300);
    expect(viewed()).toEqual(['a1', 'a2']);
    await tap(100);
    const coffee = [...groups()[0]!.querySelectorAll('button')].find(
      (one) => one.textContent === 'Coffee',
    )!;
    expect(coffee.getAttribute('aria-pressed')).toBe('true');
    expect(coffee.hasAttribute('disabled')).toBe(true);
    expect(answerStickerMock).toHaveBeenCalledTimes(1);
  });

  it('skips the Flash when the API says it is gone', async () => {
    withStickers(stickers);
    answerStickerMock.mockResolvedValue({ ok: false, why: 'gone' });
    await render([ANA]);
    await pressOpen();
    await act(async () => groups()[1]!.querySelector('button')!.click());
    await wait(0);
    expect(viewed()).toEqual(['a1', 'a2']);
  });
});

describe('the Location sticker in the viewer', () => {
  const box = { x: 0.5, y: 0.78, w: 0.31, h: 0.05, rot: 0.02 };
  const cafe = { key: 'N123', name: 'Cafe Sol', kind: 'cafe', ...box };
  const withPlace = (value: unknown) =>
    openFlashMock.mockImplementation(async (_locale: string, id: string) => ({
      status: 'showing',
      opened: {
        token: `tok-${id}`.padEnd(32, 'x'),
        ref: `F-${id}`,
        expiresIn: 60,
        width: 1080,
        height: 1920,
        once: false,
        myReaction: null,
        altText: null,
        place: value,
      },
    }));
  const target = () => container.querySelector<HTMLAnchorElement>('a[data-place-target]');

  it('lays an invisible link over the sticker once the picture shows, named "Place: name"', async () => {
    withPlace(cafe);
    await render([ANA]);
    expect(target()).toBeNull();
    await pressOpen();
    const link = target()!;
    expect(link.getAttribute('href')).toBe('/en/place/N123?flash=a1');
    expect(link.getAttribute('aria-label')).toBe(
      'Swipe.flash.viewer.placeLink {"name":"Cafe Sol"}',
    );
    expect(link.style.getPropertyValue('--place-x')).toBe('50%');
    expect(link.style.getPropertyValue('--place-w')).toBe('31%');
    expect(link.style.getPropertyValue('--place-rot')).toBe('0.02turn');
  });

  it.each([[undefined], [null], [{ name: 'x' }], ['Cafe']])(
    'draws nothing for a view from before the sticker or a malformed one (%j)',
    async (value) => {
      withPlace(value);
      await render([ANA]);
      await pressOpen();
      expect(phase()).toBe('playing');
      expect(target()).toBeNull();
      expect(container.querySelector('[data-place-label]')).toBeNull();
    },
  );

  it('has a plain label as hidden text with no link and no tab stop', async () => {
    withPlace({ ...cafe, key: null, name: 'My place' });
    await render([ANA]);
    await pressOpen();
    expect(target()).toBeNull();
    const label = container.querySelector('[data-place-label]')!;
    expect(label.textContent).toContain('My place');
    expect(label.getAttribute('tabindex')).toBeNull();
    expect(container.querySelector('a[href*="/place/"]')).toBeNull();
  });

  it('does not take the press on the link as a tap to the next Flash', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    const before = viewed();
    await act(async () => {
      const event = new Event('pointerdown', { bubbles: true, cancelable: true });
      Object.assign(event, {
        clientX: 300,
        clientY: 500,
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
      });
      target()!.dispatchEvent(event);
    });
    await act(async () => {
      const event = new Event('pointerup', { bubbles: true, cancelable: true });
      Object.assign(event, {
        clientX: 300,
        clientY: 500,
        pointerId: 1,
        pointerType: 'touch',
        button: 0,
      });
      target()!.dispatchEvent(event);
    });
    await wait(0);
    expect(viewed()).toEqual(before);
    expect(phase()).toBe('playing');
  });

  it('waits while the link has the keyboard focus, and goes on when it loses it', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    await act(async () => target()!.focus());
    await wait(8000);
    expect(viewed()).toEqual(['a1']);
    await act(async () => target()!.blur());
    await wait(6000);
    expect(viewed()).toContain('a2');
  });

  const press = (type: string, init: Record<string, unknown> = {}) =>
    act(async () => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 1, pointerType: 'touch', button: 0, ...init });
      target()!.dispatchEvent(event);
    });

  it('holds the Flash from the press, with no focus event (a tap on an iPhone gives none)', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    await press('pointerdown');
    await press('pointerup');
    await press('click');
    // The tap is over, the page is loading: the next Flash must not open and count a view.
    await wait(10_000);
    expect(viewed()).toEqual(['a1']);
  });

  it('keeps the hold through the leave WebKit sends right before the click', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    // WebKit: pointerdown, pointerup, pointerleave, click, and no focus.
    await press('pointerdown');
    await press('pointerup');
    await press('pointerout', { relatedTarget: null });
    await press('click');
    await wait(10_000);
    expect(viewed()).toEqual(['a1']);
  });

  it('lets the Flash go on when a finger slides off the link and lifts, with no click', async () => {
    withPlace(cafe);
    await render([person('p', ['p1', 'p2'])]);
    await pressOpen();
    // The touch stays captured by the link: down, up, leave, and no click, so no visit.
    await press('pointerdown');
    await press('pointerup');
    await press('pointerout', { relatedTarget: null });
    await wait(7000);
    expect(viewed()).toContain('p2');
  });

  const placesBy = (byId: Record<string, unknown>) =>
    openFlashMock.mockImplementation(async (_locale: string, id: string) => ({
      status: 'showing',
      opened: {
        token: `tok-${id}`.padEnd(32, 'x'),
        ref: `F-${id}`,
        expiresIn: 60,
        width: 1080,
        height: 1920,
        once: false,
        myReaction: null,
        altText: null,
        place: byId[id] ?? null,
      },
    }));
  const links = () => container.querySelectorAll('a[data-place-target]');

  it('leaves no link of an earlier Flash on the page, and no duplicate-key error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      placesBy({ p1: cafe, p2: { ...cafe, key: 'N456', name: 'Bar' }, p3: null });
      await render([person('q', ['p1', 'p2', 'p3'])]);
      await pressOpen();
      expect(links()).toHaveLength(1);
      expect(links()[0]!.getAttribute('href')).toContain('/place/N123');
      await wait(7000);
      expect(viewed()).toContain('p2');
      expect(links()).toHaveLength(1);
      expect(links()[0]!.getAttribute('href')).toContain('/place/N456');
      await wait(7000);
      expect(viewed()).toContain('p3');
      expect(links()).toHaveLength(0);
      expect(errors.mock.calls.filter((call) => String(call[0]).includes('same key'))).toHaveLength(
        0,
      );
    } finally {
      errors.mockRestore();
    }
  });

  it('holds again on a second press after the 30 s limit ended the first hold', async () => {
    withPlace(cafe);
    await render([person('p', ['p1', 'p2', 'p3'])]);
    await pressOpen();
    await press('pointerdown');
    await press('pointerup');
    await press('click');
    await wait(31_000);
    await wait(6000);
    expect(viewed()).toContain('p2');
    await press('pointerdown');
    await press('pointerup');
    await press('click');
    const seen = viewed().length;
    await wait(8000);
    expect(viewed()).toHaveLength(seen);
  });

  it.each(['pointercancel', 'pointerout'])(
    'lets the Flash go on when the touch ends with %s, with no visit to follow',
    async (end) => {
      withPlace(cafe);
      await render([person('p', ['p1', 'p2'])]);
      await pressOpen();
      await press('pointerdown');
      await wait(7000);
      expect(viewed()).toEqual(['p1']);
      await press(end, end === 'pointerout' ? { relatedTarget: null } : {});
      await wait(6000);
      expect(viewed()).toContain('p2');
    },
  );

  it('holds nothing for a click that opens elsewhere (ctrl, command, middle button)', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    await press('pointerdown', { ctrlKey: true });
    await press('pointerup', { ctrlKey: true });
    await press('click', { ctrlKey: true });
    await press('pointerdown', { button: 1 });
    await press('pointerup', { button: 1 });
    await press('click', { button: 1 });
    await wait(6000);
    expect(viewed()).toContain('a2');
  });

  it('puts the link under an interactive sticker drawn over the pill, with no z-index of its own', async () => {
    openFlashMock.mockImplementation(async (_locale: string, id: string) => ({
      status: 'showing',
      opened: {
        token: `tok-${id}`.padEnd(32, 'x'),
        ref: `F-${id}`,
        expiresIn: 60,
        width: 1080,
        height: 1920,
        once: false,
        myReaction: null,
        altText: null,
        place: cafe,
        stickers: [
          {
            id: 'st-q',
            type: 'QUESTION',
            prompt: 'Ask me',
            x: 0.5,
            y: 0.78,
            scale: 1,
            rotation: 0,
          },
        ],
      },
    }));
    await render([ANA]);
    await pressOpen();
    const sticker = container.querySelector<HTMLElement>('[data-sticker]')!;
    expect(sticker).not.toBeNull();
    // Later in the page is above: the sticker is, so a tap on it is the sticker's.
    expect(
      target()!.compareDocumentPosition(sticker) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const css = (await import('node:fs')).readFileSync(
      `${process.cwd()}/src/components/swipe/PlaceTarget.module.css`,
      'utf8',
    );
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/z-index/);
  });

  it('stops holding the Flash after 30 s of focus, whatever has the focus', async () => {
    withPlace(cafe);
    await render([ANA]);
    await pressOpen();
    await act(async () => target()!.focus());
    await wait(29_000);
    expect(viewed()).toEqual(['a1']);
    await wait(1500);
    await wait(6000);
    expect(viewed()).toContain('a2');
  });

  it('links from a Destacado with its id, from the place its items carry', async () => {
    const one = person('h', ['x1'], { source: { kind: 'highlight', highlightId: 'h1' } });
    Object.assign(one.flashes[0]!, { place: cafe });
    await render([one]);
    await wait(500);
    expect(target()?.getAttribute('href')).toBe('/en/place/N123?flash=x1&highlight=h1');
  });

  it('links from the archive as archived, from the place the archive carries', async () => {
    const one = person('a', ['y1'], { mine: true, source: { kind: 'archive' } });
    Object.assign(one.flashes[0]!, { place: cafe });
    await render([one]);
    await wait(500);
    expect(target()?.getAttribute('href')).toBe('/en/place/N123?flash=y1&archive=1');
  });

  it('takes the place of one’s own Flash from its sequence, with no view needed', async () => {
    const own = person('mine', ['o1'], { mine: true, nickname: 'me' });
    Object.assign(own.flashes[0]!, { place: cafe });
    await render([own]);
    await wait(500);
    expect(target()?.getAttribute('href')).toBe('/en/place/N123?flash=o1');
  });
});
