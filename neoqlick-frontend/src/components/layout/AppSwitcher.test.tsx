// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BELL_POLL_MS } from '@/lib/notifications';
import { WEBAPPS, type SwitcherSplit, type Webapp } from '@/lib/webapps';
import en from '@/messages/en.json';
import { BUSY_ATTRIBUTE } from '@/components/notifications/busy';
import { AppSwitcher } from './AppSwitcher';

// The real strings and their ICU plurals, with a translator that is the same on every render.
const state = vi.hoisted(() => ({ locale: 'en' as 'en' | 'es' }));
vi.mock('next-intl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-intl')>();
  const catalogues = {
    en: (await import('@/messages/en.json')).default,
    es: (await import('@/messages/es.json')).default,
  };
  const translators = {
    en: actual.createTranslator({
      locale: 'en',
      messages: catalogues.en,
      namespace: 'AppSwitcher',
    }),
    es: actual.createTranslator({
      locale: 'es',
      messages: catalogues.es,
      namespace: 'AppSwitcher',
    }),
  };
  return { ...actual, useTranslations: () => translators[state.locale] };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HREFS: Record<Webapp, string> = {
  cruising: 'https://cruising.neoqlick.com/en',
  swipe: 'https://swipe.neoqlick.com/en',
  videochat: 'https://videochat.neoqlick.com/en',
};
const PORTAL = 'https://neoqlick.com/en';
const ENDPOINT = '/en/api/notifications';
const COUNTS = { cruising: 1, swipe: 3, videochat: 0 };
const ALL: SwitcherSplit = { entered: ['cruising', 'swipe', 'videochat'], explore: [] };

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
const ticks: (() => void)[] = [];

type Props = Partial<Parameters<typeof AppSwitcher>[0]>;
function render(props: Props = {}) {
  act(() =>
    root.render(
      <AppSwitcher
        variant="panel"
        current="cruising"
        split={ALL}
        counts={COUNTS}
        hrefs={HREFS}
        portalHref={PORTAL}
        endpoint={ENDPOINT}
        {...props}
      />,
    ),
  );
}
const links = () => [...container.querySelectorAll<HTMLAnchorElement>('a')];
const names = () =>
  links().map(
    (a) => a.getAttribute('aria-label') ?? a.querySelector('.name, [class*="name"]')?.textContent,
  );
const headings = () => [...container.querySelectorAll('h2')].map((h) => h.textContent);
const button = () => container.querySelector<HTMLButtonElement>('button')!;
const panel = () =>
  container.querySelector<HTMLElement>(
    '[hidden], #' + CSS.escape(button().getAttribute('aria-controls')!),
  )!;
async function minute() {
  await act(async () => {
    for (const tick of ticks) tick();
  });
}

beforeEach(() => {
  state.locale = 'en';
  ticks.length = 0;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void) => {
    ticks.push(run);
    return 1;
  }) as never);
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
  fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ app: 3, total: 4, apps: { CRUISING: 1, SWIPE: 3, VIDEOCHAT: 0 } }),
  });
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the switcher for someone who has entered all three apps', () => {
  it('lists them under "Your apps", the current one marked and not a link, with counts in words', () => {
    render();
    expect(headings()).toEqual(['Your apps']);
    const current = container.querySelector('[aria-current="true"]')!;
    expect(current.tagName).toBe('SPAN');
    expect(current.textContent).toContain('Cruising');
    expect(current.closest('a')).toBeNull();
    // Its count is said in words, not only shown.
    expect(current.querySelector('.visually-hidden')!.textContent).toBe('Cruising, 1 unread');
    expect(current.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(names()).toEqual(['Swipe, 3 unread', 'Videochat', 'See all apps']);
    expect(links().map((a) => a.getAttribute('href'))).toEqual([
      HREFS.swipe,
      HREFS.videochat,
      PORTAL,
    ]);
  });

  it('shows nothing for zero and "99+" above 99, and names it "more than 99"', () => {
    render({ counts: { cruising: 0, swipe: 150, videochat: 0 } });
    expect(names()).toContain('Swipe, more than 99 unread');
    expect(container.textContent).toContain('99+');
    expect(container.textContent).not.toMatch(/\b0\b/);
  });

  it('has no "Explore" group when nothing is left to explore', () => {
    render();
    expect(headings()).not.toContain('Explore');
  });
});

describe('the switcher for someone who has entered one app', () => {
  it('splits it: the one entered with its count, the others to explore with no count', () => {
    render({
      current: 'swipe',
      split: { entered: ['swipe'], explore: ['cruising', 'videochat'] },
      counts: { cruising: 5, swipe: 2, videochat: 7 },
    });
    expect(headings()).toEqual(['Your apps', 'Explore']);
    const [yours, explore] = [...container.querySelectorAll('section')];
    expect(yours!.querySelectorAll('a')).toHaveLength(0);
    expect(yours!.querySelector('[aria-current="true"]')!.textContent).toContain('2');
    expect(explore!.querySelectorAll('a')).toHaveLength(2);
    // An app not entered shows no count, whatever the numbers hold, and says what it is.
    expect(explore!.textContent).not.toMatch(/[57]/);
    expect(explore!.textContent).toContain('Map of cruising spots');
    expect(explore!.querySelector('a')!.getAttribute('aria-label')).toBeNull();
  });
});

describe('the switcher for someone who has entered none', () => {
  it('shows only "Explore"', () => {
    render({
      current: null,
      split: { entered: [], explore: [...WEBAPPS] },
      counts: { cruising: 0, swipe: 0, videochat: 0 },
    });
    expect(headings()).toEqual(['Explore']);
    expect(container.querySelector('[aria-current]')).toBeNull();
    expect(links()).toHaveLength(4);
  });
});

describe('the plain list (a visitor, the portal, a list that could not be read)', () => {
  const plain: Props = { split: null, counts: null, endpoint: null, current: null };

  it('lists the three apps and the portal with no split, no count and no unread name', () => {
    render(plain);
    expect(headings()).toEqual(['Neoqlick apps']);
    expect(links().map((a) => a.getAttribute('href'))).toEqual([
      HREFS.cruising,
      HREFS.swipe,
      HREFS.videochat,
      PORTAL,
    ]);
    expect(container.textContent).not.toMatch(/unread|Your apps|Explore|\d/);
    expect(links().every((a) => a.getAttribute('aria-label') === null)).toBe(true);
  });

  it('never asks the route handler, not even when the panel opens or a minute passes', async () => {
    render(plain);
    act(() => button().click());
    await minute();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ticks).toHaveLength(0);
  });

  it('does not poll without a split, even if it is handed an address', async () => {
    render({ ...plain, endpoint: ENDPOINT });
    act(() => button().click());
    await minute();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ticks).toHaveLength(0);
  });

  it('ignores counts it is given: without the split there is nothing to show them under', () => {
    render({ ...plain, counts: { cruising: 9, swipe: 9, videochat: 9 } });
    expect(container.textContent).not.toContain('9');
  });

  it('marks the current app and does not link it to itself', () => {
    render({ ...plain, current: 'videochat' });
    expect(container.querySelector('[aria-current="true"]')!.textContent).toContain('Videochat');
    expect(links().map((a) => a.getAttribute('href'))).not.toContain(HREFS.videochat);
  });
});

describe('the links', () => {
  it('are plain addresses of the apps’ hosts: no query, no fragment, no prefetch, no referrer data', () => {
    render({ split: { entered: ['swipe'], explore: ['cruising', 'videochat'] } });
    for (const link of links()) {
      const href = link.getAttribute('href')!;
      expect(href).toMatch(/^https:\/\/[a-z]*\.?neoqlick\.com\/en$/);
      expect(href).not.toMatch(/[?#]/);
      expect(
        link
          .getAttributeNames()
          .filter((name) => name.startsWith('data-') && !name.startsWith('data-umami')),
      ).toEqual([]);
      expect(link.hasAttribute('rel')).toBe(false);
    }
  });

  it('record the target app only in the analytics event', () => {
    render();
    const events = links().map((a) =>
      Object.fromEntries(
        a
          .getAttributeNames()
          .filter((n) => n.startsWith('data-umami'))
          .map((n) => [n, a.getAttribute(n)]),
      ),
    );
    expect(events).toEqual([
      { 'data-umami-event': 'app-switcher', 'data-umami-event-to': 'swipe' },
      { 'data-umami-event': 'app-switcher', 'data-umami-event-to': 'videochat' },
      { 'data-umami-event': 'app-switcher', 'data-umami-event-to': 'all' },
    ]);
  });

  it('ask before leaving a call or a Live, and stay when the person says no', () => {
    render();
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    const swipe = links()[0]!;
    let allowed = swipe.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(confirm).not.toHaveBeenCalled();
    expect(allowed).toBe(true);
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    allowed = swipe.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(confirm).toHaveBeenCalledWith(en.AppSwitcher.leaveBusy);
    expect(allowed).toBe(false);
    confirm.mockReturnValue(true);
    expect(swipe.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
      true,
    );
  });

  it('are in the page’s language', () => {
    state.locale = 'es';
    render();
    expect(headings()).toEqual(['Tus apps']);
    expect(names()).toContain('Swipe, 3 sin leer');
  });
});

describe('the counts', () => {
  it('refresh every minute and when the panel opens, from the one route handler', async () => {
    render();
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => button().click());
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(ENDPOINT);
    await minute();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('show the new number and its name when the answer changes', async () => {
    render();
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ app: 1, total: 11, apps: { CRUISING: 1, SWIPE: 10, VIDEOCHAT: 0 } }),
    });
    await minute();
    expect(names()).toContain('Swipe, 10 unread');
  });

  it('keep what is shown, with no error, when the route handler fails or the network is down', async () => {
    render();
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    await minute();
    fetchMock.mockRejectedValue(new Error('offline'));
    await minute();
    expect(names()).toContain('Swipe, 3 unread');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toMatch(/error|failed|unavailable/i);
  });

  it('keep what is shown when an answer has no counts in it', async () => {
    render();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ app: 3 }) });
    await minute();
    expect(names()).toContain('Swipe, 3 unread');
  });

  it('appear on a later poll when the first read failed', async () => {
    render({ counts: null });
    expect(names()).toEqual(['Swipe', 'Videochat', 'See all apps']);
    await minute();
    expect(names()).toContain('Swipe, 3 unread');
  });

  it('are first painted without any when the server could not read them', () => {
    render({ counts: null });
    expect(names()).toEqual(['Swipe', 'Videochat', 'See all apps']);
  });

  it('are never asked where the person may not (an app they have not entered)', async () => {
    render({
      endpoint: null,
      current: 'cruising',
      split: { entered: ['swipe'], explore: ['cruising', 'videochat'] },
    });
    act(() => button().click());
    await minute();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('are not asked while a call or a Live is on', async () => {
    render();
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    await minute();
    act(() => button().click());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('use one request for the switcher in the header and the one in the drawer', async () => {
    act(() =>
      root.render(
        <>
          <AppSwitcher
            variant="panel"
            current="cruising"
            split={ALL}
            counts={COUNTS}
            hrefs={HREFS}
            portalHref={PORTAL}
            endpoint={ENDPOINT}
          />
          <dialog>
            <AppSwitcher
              variant="list"
              current="cruising"
              split={ALL}
              counts={COUNTS}
              hrefs={HREFS}
              portalHref={PORTAL}
              endpoint={ENDPOINT}
            />
          </dialog>
        </>,
      ),
    );
    await minute();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(BELL_POLL_MS).toBe(60_000);
  });

  it('refresh in the drawer when the drawer opens', async () => {
    act(() =>
      root.render(
        <dialog>
          <AppSwitcher
            variant="list"
            current="cruising"
            split={ALL}
            counts={COUNTS}
            hrefs={HREFS}
            portalHref={PORTAL}
            endpoint={ENDPOINT}
          />
        </dialog>,
      ),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = container.querySelector('dialog')!;
    await act(async () => {
      dialog.setAttribute('open', '');
      await Promise.resolve();
    });
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the panel', () => {
  it('is a disclosure: a named button with aria-expanded and aria-controls, a labelled nav inside', () => {
    render();
    // The accessible name is the whole one; a phone shows the short "Apps" in its place.
    expect(button().getAttribute('aria-label')).toBe('Neoqlick apps');
    expect(button().textContent).toBe('Neoqlick appsApps');
    expect(button().getAttribute('aria-expanded')).toBe('false');
    const target = document.getElementById(button().getAttribute('aria-controls')!)!;
    expect(target.hidden).toBe(true);
    expect(target.querySelector('nav')!.getAttribute('aria-label')).toBe('Neoqlick apps');
    expect(container.querySelector('[role="menu"], [aria-haspopup]')).toBeNull();
    act(() => button().click());
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(target.hidden).toBe(false);
  });

  it('moves the focus to the first link when it opens, and Escape closes it and gives the focus back', () => {
    render();
    act(() => button().click());
    expect(document.activeElement).toBe(links()[0]);
    act(() => {
      links()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button());
  });

  it('closes on a click outside and on the focus moving outside, and keeps the focus where it went', () => {
    const outside = document.createElement('input');
    document.body.appendChild(outside);
    render();
    act(() => button().click());
    act(() => outside.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(button().getAttribute('aria-expanded')).toBe('false');
    act(() => button().click());
    act(() => outside.focus());
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('keeps the focus where it is when it re-renders while open', () => {
    render();
    act(() => button().click());
    const second = links()[1]!;
    act(() => second.focus());
    // A server render hands over a new `split` object each time, with the same content.
    render({
      split: { entered: [...ALL.entered], explore: [...ALL.explore] },
      counts: { cruising: 2, swipe: 3, videochat: 0 },
    });
    expect(document.activeElement).toBe(second);
  });

  it('stays open for a click inside it and closes on the button again', () => {
    render();
    act(() => button().click());
    act(() => panel().dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(button().getAttribute('aria-expanded')).toBe('true');
    act(() => button().click());
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('is the list alone, with no button, in the drawer', () => {
    render({ variant: 'list' });
    expect(container.querySelector('button')).toBeNull();
    expect(links()).toHaveLength(3);
  });
});
