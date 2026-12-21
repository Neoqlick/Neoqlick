// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import es from '@/messages/es.json';
import { BUSY_ATTRIBUTE } from '@/components/notifications/busy';
import { ShellBar } from './ShellBar';

const nav = vi.hoisted(() => ({ pathname: '/swipe/deck' }));
// The bar must not use the router's link at all: there is none here to use.
vi.mock('@/i18n/navigation', () => ({ usePathname: () => nav.pathname }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OTHER = '/es/other';
let container: HTMLDivElement;
let root: Root;
const ticks: (() => void)[] = [];
const fetchMock = vi.fn();

async function render(chats: number | null, endpoint: string | null = '/es/chats/api/counts') {
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="es" messages={{ Shell: es.Shell }} timeZone="UTC">
        <header data-shell-header="">
          <a href={OTHER}>logo</a>
          <ShellBar chats={chats} endpoint={endpoint} />
        </header>
        <a href={OTHER}>in the page</a>
      </NextIntlClientProvider>,
    );
  });
}
const entries = () => [...container.querySelectorAll<HTMLAnchorElement>('nav a')];
const chatsEntry = () => entries()[4]!;
const click = (element: Element, init: MouseEventInit = {}) => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
};

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
    'https://app.neoqlick.com/es/swipe/deck',
  );
  nav.pathname = '/swipe/deck';
  ticks.length = 0;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((run: () => void) => {
    ticks.push(run);
    return 1;
  }) as never);
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {});
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.documentElement.removeAttribute(BUSY_ATTRIBUTE);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the bar', () => {
  it('has the five entries in order, each a plain link with its icon and its visible name', async () => {
    await render(null);
    expect(entries().map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Descubrir', '/es/swipe/deck'],
      ['Mapa', '/es/cruising/map'],
      ['Crear', '/es/create'],
      ['En directo', '/es/videochat'],
      ['Chats', '/es/chats'],
    ]);
    for (const link of entries()) expect(link.querySelector('svg')).not.toBeNull();
    // Nothing but Create stops the browser from loading the page.
    for (const [index, link] of entries().entries()) {
      if (index !== 2) expect(click(link).defaultPrevented, link.textContent).toBe(false);
    }
  });

  it.each([
    ['/swipe/deck', 'Descubrir', 'page'],
    ['/cruising/spots/a-place', 'Mapa', 'true'],
    ['/swipe/matches/1', 'Chats', 'true'],
    ['/videochat/room', 'En directo', 'true'],
    ['/create', 'Crear', 'page'],
  ])('marks one entry on %s', async (pathname, name, at) => {
    nav.pathname = pathname;
    await render(null);
    const marked = entries().filter((a) => a.hasAttribute('aria-current'));
    expect(marked.map((a) => [a.textContent, a.getAttribute('aria-current')])).toEqual([
      [name, at],
    ]);
  });

  it('marks none on a profile or the settings', async () => {
    nav.pathname = '/swipe/me/profile';
    await render(null);
    expect(entries().filter((a) => a.hasAttribute('aria-current'))).toEqual([]);
  });
});

describe('the unread count of Chats', () => {
  it('is said in words, and its number is not read twice', async () => {
    await render(3);
    expect(chatsEntry().querySelector('[aria-hidden="true"]:not(svg)')?.textContent).toBe('3');
    expect(chatsEntry().querySelector('.visually-hidden')?.textContent).toBe(', 3 chats sin leer');
    await render(51);
    expect(chatsEntry().textContent).toBe('50+Chats, más de 50 chats sin leer');
    await render(0);
    expect(chatsEntry().textContent).toBe('Chats');
    await render(null);
    expect(chatsEntry().textContent).toBe('Chats');
  });

  it('follows the counts asked every minute, and a page shown again asks at once', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ app: 9, chats: 2 }) });
    await render(1);
    await act(async () => {
      for (const tick of ticks) tick();
    });
    expect(fetchMock).toHaveBeenCalledWith('/es/chats/api/counts', expect.anything());
    expect(chatsEntry().textContent).toContain('2 chats sin leer');

    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ app: 9, chats: 0 }) });
    const shown = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(shown, 'persisted', { value: true });
    await act(async () => {
      window.dispatchEvent(shown);
    });
    expect(chatsEntry().textContent).toBe('Chats');
  });

  it('asks nothing for a person who has entered no app', async () => {
    await render(null, null);
    expect(ticks).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Create', () => {
  const sheet = () => container.querySelector('dialog')!;

  it('opens a sheet with the three actions, plain links', async () => {
    await render(null);
    const showModal = vi.spyOn(sheet(), 'showModal').mockImplementation(() => {});
    expect(click(entries()[2]!).defaultPrevented).toBe(true);
    expect(showModal).toHaveBeenCalledOnce();
    expect(entries()[2]!.getAttribute('aria-expanded')).toBe('true');
    expect([...sheet().querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/es/swipe/create',
      '/es/swipe/live/go',
      '/es/cruising/new',
    ]);
    expect(sheet().textContent).toContain('Proponer un lugar');
  });

  it('leaves a click for another tab to the browser, which opens its page', async () => {
    await render(null);
    const showModal = vi.spyOn(sheet(), 'showModal').mockImplementation(() => {});
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { button: 1 }]) {
      expect(click(entries()[2]!, init).defaultPrevented).toBe(false);
    }
    expect(showModal).not.toHaveBeenCalled();
  });
});

describe('leaving a call or a broadcast', () => {
  const [logo, inPage] = ['header > a', 'div > a'];
  const link = (selector: string) => container.querySelector(selector)!;

  const ask = (answer: boolean) => {
    const confirm = vi.fn(() => answer);
    window.confirm = confirm;
    return confirm;
  };

  it('asks first from the header, and stays when the answer is no', async () => {
    await render(null);
    const confirm = ask(false);
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    expect(click(link(logo!)).defaultPrevented).toBe(true);
    expect(confirm).toHaveBeenCalledWith(es.Shell.leaveBusy);
  });

  it('goes when the answer is yes', async () => {
    await render(null);
    const confirm = ask(true);
    document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    expect(click(link(logo!)).defaultPrevented).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it.each([
    ['with no call on', logo!, {}, false],
    ['for a link of the page itself', inPage!, {}, true],
    ['for another tab, which ends nothing', logo!, { ctrlKey: true }, true],
  ] as const)('asks nothing %s', async (_, selector, init, busy) => {
    await render(null);
    const confirm = ask(false);
    if (busy) document.documentElement.setAttribute(BUSY_ATTRIBUTE, '1');
    expect(click(link(selector), init).defaultPrevented).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});
