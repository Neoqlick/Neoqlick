// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUSY_ATTRIBUTE } from './busy';
import { NotificationBell } from './NotificationBell';

// Like next-intl's, the translator is the same function on every render.
const translate = (key: string, values?: { count?: number }) =>
  values?.count === undefined ? key : `${key}:${values.count}`;
vi.mock('next-intl', () => ({ useTranslations: () => translate }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  usePathname: () => '/swipe',
}));

let container: HTMLDivElement;
let root: Root;
const ticks: (() => void)[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

function answer(app: number) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ app, total: app, apps: {} }) });
}
async function render(initial: number) {
  await act(async () => {
    root.render(
      <NotificationBell app="swipe" initial={initial} endpoint="/en/api/notifications" />,
    );
  });
}
/** One minute passes: the bell's timer fires. */
async function minute() {
  await act(async () => {
    for (const tick of ticks) tick();
  });
}
const label = () => container.querySelector('a')!.getAttribute('aria-label');
const live = () => container.querySelector('output')!.textContent;

beforeEach(() => {
  ticks.length = 0;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void) => {
    ticks.push(run);
    return 1;
  }) as never);
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the bell of the app host', () => {
  it('is a plain link to the address it is given, and asks only when the page moves on', async () => {
    answer(3);
    await act(async () => {
      root.render(
        <NotificationBell
          app="swipe"
          initial={3}
          endpoint="/en/chats/api/counts"
          href="/en/swipe/notifications?app=all"
        />,
      );
    });
    expect(container.querySelector('a')!.getAttribute('href')).toBe(
      '/en/swipe/notifications?app=all',
    );
    expect(label()).toBe('bellUnread:3');
    // The server has just counted: nothing is asked until a minute goes by.
    expect(fetchMock).not.toHaveBeenCalled();
    answer(4);
    await minute();
    expect(label()).toBe('bellUnread:4');
  });
});

describe('the bell', () => {
  it('shows the server’s first count, named in words, linking to the app’s page', async () => {
    answer(3);
    await render(3);
    expect(container.querySelector('a')!.getAttribute('href')).toBe('/swipe/notifications');
    expect(label()).toBe('bellUnread:3');
    expect(container.textContent).toContain('3');
  });

  it('says plainly there is nothing new, with no number', async () => {
    answer(0);
    await render(0);
    expect(label()).toBe('bell');
    expect(container.querySelector('a')!.textContent).toBe('');
  });

  it('caps the number at 99+ and the name says "many"', async () => {
    answer(150);
    await render(150);
    expect(container.querySelector('a')!.textContent).toBe('99+');
    expect(label()).toBe('bellMany');
  });

  it('asks its own endpoint, with nothing from the page, every minute', async () => {
    answer(1);
    await render(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('/en/api/notifications');
    await minute();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not ask while a call or a Live is on, or while the tab is hidden', async () => {
    answer(1);
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '');
    await render(1);
    await minute();
    expect(fetchMock).not.toHaveBeenCalled();
    document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await minute();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the new count and tells it politely once, when it rises', async () => {
    answer(1);
    await render(1);
    expect(live()).toBe('');
    answer(4);
    await minute();
    expect(label()).toBe('bellUnread:4');
    expect(live()).toBe('newAnnouncement:3');
    expect(container.querySelector('output')!.getAttribute('aria-live')).toBe('polite');
  });

  it('keeps the count when the route handler fails', async () => {
    answer(2);
    await render(2);
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    await minute();
    expect(label()).toBe('bellUnread:2');
  });
});
