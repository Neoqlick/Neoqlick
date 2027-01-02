// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlashTrayData, LiveCard, TrayPerson } from '@/lib/api/swipe-social';
import { FlashTray, rowOf } from './FlashTray';

const spy = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: { name?: string }) =>
    `${namespace}.${key}${values?.name ? `:${values.name}` : ''}`,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: spy.refresh }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (nickname: string, extra: Partial<TrayPerson> = {}): TrayPerson => ({
  nickname,
  verified: false,
  fromMatch: false,
  photoId: null,
  unseen: 1,
  ageHours: 2,
  flashes: [{ id: `${nickname}-1`, once: false, seen: false, ageHours: 2 }],
  ...extra,
});
const tray = (people: TrayPerson[], live = 0, photoId: string | null = null): FlashTrayData => ({
  people,
  mine: { photoId, nickname: 'Me', live },
});

let host: HTMLDivElement;
let root: Root;

function show(
  data: FlashTrayData,
  extra: {
    ownFlashId?: string | null;
    blur?: boolean;
    base?: string;
    lives?: LiveCard[];
    refreshAction?: React.ComponentProps<typeof FlashTray>['refreshAction'];
  } = {},
) {
  act(() => {
    root.render(
      <FlashTray
        locale="en"
        tray={data}
        ownFlashId={extra.ownFlashId ?? null}
        blur={extra.blur ?? false}
        base={extra.base ?? '/en/swipe'}
        lives={extra.lives}
        refreshAction={extra.refreshAction}
      />,
    );
  });
}
const links = () => Array.from(host.querySelectorAll('a'));
const linkWith = (text: string) => links().find((a) => a.textContent?.includes(text));

beforeEach(() => {
  spy.refresh.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('Your Flash', () => {
  it('with none live is one link to create, with the + drawn but no second control', () => {
    show(tray([]));
    expect(links()).toHaveLength(1);
    expect(links()[0]!.getAttribute('href')).toBe('/en/swipe/create');
    expect(links()[0]!.textContent).toContain('Swipe.flash.tray.yours');
    expect(host.textContent).toContain('+');
    expect(host.querySelector('nav ul li')).not.toBeNull();
  });

  it('with some live opens the author mode on its Flash, and a separate + link adds one', () => {
    show(tray([], 2), { ownFlashId: 'mine-1' });
    const all = links();
    expect(all).toHaveLength(2);
    expect(all[0]!.getAttribute('href')).toBe('/en/swipe/flash/mine-1');
    expect(all[1]!.getAttribute('href')).toBe('/en/swipe/create');
    expect(all[1]!.getAttribute('aria-label')).toBe('Swipe.flash.tray.add');
  });

  it.each([3, 4, 25])('still draws the + badge with %i live Flashes: there is no limit', (live) => {
    show(tray([], live), { ownFlashId: 'mine-1' });
    expect(links()).toHaveLength(2);
    expect(links()[0]!.getAttribute('href')).toBe('/en/swipe/flash/mine-1');
    expect(links()[1]!.getAttribute('href')).toBe('/en/swipe/create');
    expect(host.textContent).toContain('+');
  });

  it('is always first, before the people', () => {
    show(tray([person('Ana')]));
    expect(links()[0]!.getAttribute('href')).toBe('/en/swipe/create');
    expect(links()[1]!.textContent).toContain('Ana');
  });

  it('falls back to create when the own Flash id could not be read', () => {
    show(tray([], 1), { ownFlashId: null });
    expect(links()[0]!.getAttribute('href')).toBe('/en/swipe/create');
  });
});

describe('a person', () => {
  it('is a plain link to the first Flash not seen yet, or the oldest when all are seen', () => {
    const mixed = person('Ana', {
      flashes: [
        { id: 'a1', once: false, seen: true, ageHours: 5 },
        { id: 'a2', once: false, seen: false, ageHours: 3 },
        { id: 'a3', once: false, seen: false, ageHours: 1 },
      ],
    });
    const done = person('Bea', {
      unseen: 0,
      flashes: [
        { id: 'b1', once: false, seen: true, ageHours: 5 },
        { id: 'b2', once: false, seen: true, ageHours: 1 },
      ],
    });
    show(tray([mixed, done]));
    expect(linkWith('Ana')!.getAttribute('href')).toBe('/en/swipe/flash/a2');
    expect(linkWith('Bea')!.getAttribute('href')).toBe('/en/swipe/flash/b1');
    expect(host.querySelector('a[data-nextjs-link], a[data-prefetch]')).toBeNull();
  });

  it('is a plain link on the Swipe host too, without the app prefix', () => {
    show(tray([person('Ana')]), { base: '/en' });
    expect(linkWith('Ana')!.getAttribute('href')).toBe('/en/flash/Ana-1');
  });

  it('says New with an unseen ring and Seen with a plain one, in text', () => {
    show(tray([person('Ana'), person('Bea', { unseen: 0 })]));
    expect(linkWith('Ana')!.textContent).toContain('Swipe.flash.tray.new');
    expect(linkWith('Ana')!.className).toContain('circleNew');
    expect(linkWith('Bea')!.textContent).toContain('Swipe.flash.tray.seen');
    expect(linkWith('Bea')!.className).toContain('circleSeen');
  });

  it('marks a match and a Flash that can be opened once', () => {
    show(
      tray([
        person('Ana', {
          fromMatch: true,
          flashes: [{ id: 'a1', once: true, seen: false, ageHours: 1 }],
        }),
      ]),
    );
    expect(linkWith('Ana')!.textContent).toContain('Swipe.flash.tray.match');
    expect(linkWith('Ana')!.textContent).toContain('Swipe.flash.tray.once');
  });

  it('shows the photo through the BFF route, and the initial when there is none', () => {
    show(tray([person('Ana', { photoId: 'p1' }), person('zed')]));
    expect(linkWith('Ana')!.querySelector('img')!.getAttribute('src')).toBe('/en/swipe/img/p1');
    expect(linkWith('zed')!.querySelector('img')).toBeNull();
    expect(linkWith('zed')!.textContent).toContain('Z');
  });

  it('falls back to the initial when the photo fails to load', () => {
    show(tray([person('Ana', { photoId: 'p1' })]));
    const img = linkWith('Ana')!.querySelector('img')!;
    act(() => {
      img.dispatchEvent(new Event('error'));
    });
    expect(linkWith('Ana')!.querySelector('img')).toBeNull();
    expect(linkWith('Ana')!.textContent).toContain('A');
  });

  it('blurs the photos (own and others) only when the viewer asked for it', () => {
    const data = tray([person('Ana', { photoId: 'p1' })], 0, 'own');
    show(data, { blur: true });
    const imgs = Array.from(host.querySelectorAll('img'));
    expect(imgs).toHaveLength(2);
    expect(imgs.every((img) => img.dataset.blurred === 'true')).toBe(true);
    show(data, { blur: false });
    expect(Array.from(host.querySelectorAll('img')).some((i) => i.dataset.blurred === 'true')).toBe(
      false,
    );
  });

  it('loads the first circles at once and the ones further along lazily', () => {
    const many = Array.from({ length: 8 }, (_, i) => person(`P${i}`, { photoId: `p${i}` }));
    show(tray(many));
    const modes = Array.from(host.querySelectorAll('img')).map((img) =>
      img.getAttribute('loading'),
    );
    expect(modes).toEqual(['eager', 'eager', 'eager', 'eager', 'lazy', 'lazy', 'lazy', 'lazy']);
  });

  it('gives each link a name made of text and keeps the decorative photo out of it', () => {
    show(tray([person('Ana', { photoId: 'p1' })]));
    expect(linkWith('Ana')!.querySelector('img')!.getAttribute('alt')).toBe('');
  });

  it('renders no author id and no time of a Flash', () => {
    show(
      tray([
        person('Ana', {
          ageHours: 7,
          flashes: [{ id: 'a1', once: false, seen: false, ageHours: 7 }],
        }),
      ]),
    );
    const html = host.innerHTML;
    expect(html).not.toMatch(/ageHours|authorId|userId/);
    expect(host.textContent).not.toMatch(/\b7\b/);
    expect(host.querySelector('time')).toBeNull();
  });
});

describe('coming back by the Back button', () => {
  const pageshow = (persisted: boolean) => {
    const event = new Event('pageshow');
    Object.defineProperty(event, 'persisted', { value: persisted });
    act(() => {
      window.dispatchEvent(event);
    });
  };

  it('asks the server for the page again on pageshow with persisted, and only then', () => {
    show(tray([person('Ana')]));
    pageshow(false);
    expect(spy.refresh).not.toHaveBeenCalled();
    pageshow(true);
    expect(spy.refresh).toHaveBeenCalledTimes(1);
  });

  it('stops listening once the tray is gone', () => {
    show(tray([]));
    act(() => root.render(null));
    pageshow(true);
    expect(spy.refresh).not.toHaveBeenCalled();
  });
});

const live = (nickname: string, extra: Partial<LiveCard> = {}): LiveCard => ({
  id: `live-${nickname}`,
  title: '',
  audience: 'DECK',
  viewerCount: 3,
  startedAt: '2026-12-24T10:00:00.000Z',
  fromMatch: false,
  mine: false,
  host: { nickname, verified: false, photoId: null },
  ...extra,
});

describe('the people who are live', () => {
  it('come after the own circle and before the Flash people, in the list order', () => {
    show(tray([person('Ana'), person('Bea')]), { lives: [live('Cleo'), live('Dana')] });
    const hrefs = links().map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/en/swipe/create',
      '/en/swipe/live/live-Cleo',
      '/en/swipe/live/live-Dana',
      '/en/swipe/flash/Ana-1',
      '/en/swipe/flash/Bea-1',
    ]);
  });

  it('are plain links on the Swipe host too, with the ring, the text LIVE and a name that says who', () => {
    show(tray([]), { base: '/en', lives: [live('Cleo')] });
    const circle = linkWith('Cleo')!;
    expect(circle.getAttribute('href')).toBe('/en/live/live-Cleo');
    expect(circle.getAttribute('aria-label')).toBe('Swipe.live.ringLabel:Cleo');
    expect(circle.className).toContain('circleLive');
    expect(circle.textContent).toContain('Swipe.live.liveBadge');
    expect(host.querySelector('a[data-nextjs-link], a[data-prefetch]')).toBeNull();
  });

  it('are one circle, the live one, for a person who also has Flashes', () => {
    show(tray([person('Ana'), person('Bea')]), { lives: [live('ana')] });
    expect(links().map((a) => a.getAttribute('href'))).toEqual([
      '/en/swipe/create',
      '/en/swipe/live/live-ana',
      '/en/swipe/flash/Bea-1',
    ]);
  });

  it('show their Flashes again once the Live is over', () => {
    show(tray([person('Ana')]), { lives: [live('Ana')] });
    expect(links().some((a) => a.getAttribute('href') === '/en/swipe/flash/Ana-1')).toBe(false);
    show(tray([person('Ana')]), { lives: [] });
    expect(links().some((a) => a.getAttribute('href') === '/en/swipe/flash/Ana-1')).toBe(true);
  });

  it('open the studio from the own circle, with the ring, and keep the + for a Flash', () => {
    show(tray([], 1), {
      ownFlashId: 'mine-1',
      lives: [live('Me', { mine: true }), live('Cleo')],
    });
    const all = links();
    expect(all[0]!.getAttribute('href')).toBe('/en/swipe/live/go');
    expect(all[0]!.className).toContain('circleLive');
    expect(all[0]!.textContent).toContain('Swipe.flash.tray.yoursLive');
    expect(all[1]!.getAttribute('href')).toBe('/en/swipe/create');
    expect(all[2]!.getAttribute('href')).toBe('/en/swipe/live/live-Cleo');
    expect(links().filter((a) => a.getAttribute('href')?.includes('/live/go'))).toHaveLength(1);
  });

  it('keep the own circle as it is when nobody, not even the viewer, is live', () => {
    show(tray([], 1), { ownFlashId: 'mine-1', lives: [] });
    expect(links()[0]!.getAttribute('href')).toBe('/en/swipe/flash/mine-1');
    expect(links()[0]!.className).not.toContain('circleLive');
  });

  it('show the photo with the viewer’s blur switch', () => {
    show(tray([]), {
      lives: [live('Cleo', { host: { nickname: 'Cleo', verified: true, photoId: 'p9' } })],
      blur: true,
    });
    const img = linkWith('Cleo')!.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/en/swipe/img/p9');
    expect(img.dataset.blurred).toBe('true');
    expect(linkWith('Cleo')!.textContent).toContain('Swipe.verified');
  });
});

describe('rowOf', () => {
  it('leaves a Flash person with no nickname alone', () => {
    const anon = person('x', { nickname: null });
    expect(rowOf([anon], [live('Cleo')]).people).toEqual([anon]);
  });
});

describe('asking again', () => {
  const visibility = async (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  const names = () => links().map((a) => a.getAttribute('href'));

  it('reads only the row when the tab is visible again, never the page, and not when hidden', async () => {
    const refreshAction = vi.fn(async () => ({
      tray: tray([person('Ana')], 1),
      ownFlashId: 'mine-1',
      lives: [live('Dana')],
    }));
    show(tray([]), { lives: [live('Cleo')], refreshAction });
    await visibility('hidden');
    expect(refreshAction).not.toHaveBeenCalled();
    await visibility('visible');
    expect(refreshAction).toHaveBeenCalledTimes(1);
    expect(spy.refresh).not.toHaveBeenCalled();
    expect(names()).toEqual([
      '/en/swipe/flash/mine-1',
      '/en/swipe/create',
      '/en/swipe/live/live-Dana',
      '/en/swipe/flash/Ana-1',
    ]);
  });

  it('keeps what it had of a part that could not be read, and all of it with no network', async () => {
    const refreshAction = vi
      .fn<() => Promise<{ tray: null; ownFlashId: null; lives: LiveCard[] | null }>>()
      .mockResolvedValueOnce({ tray: null, ownFlashId: null, lives: [] })
      .mockRejectedValueOnce(new Error('offline'));
    show(tray([person('Ana')], 1), { ownFlashId: 'mine-1', lives: [live('Cleo')], refreshAction });
    await visibility('visible');
    const kept = ['/en/swipe/flash/mine-1', '/en/swipe/create', '/en/swipe/flash/Ana-1'];
    expect(names()).toEqual(kept);
    await visibility('visible');
    expect(refreshAction).toHaveBeenCalledTimes(2);
    expect(names()).toEqual(kept);
  });

  it('takes what the page brings when the page itself comes again', async () => {
    show(tray([]), { lives: [live('Cleo')] });
    show(tray([]), { lives: [live('Dana')] });
    expect(names()).toContain('/en/swipe/live/live-Dana');
    expect(names()).not.toContain('/en/swipe/live/live-Cleo');
  });

  it('never on a timer, and not once the row is gone', async () => {
    vi.useFakeTimers();
    const refreshAction = vi.fn(async () => ({ tray: null, ownFlashId: null, lives: null }));
    try {
      show(tray([]), { lives: [live('Cleo')], refreshAction });
      vi.advanceTimersByTime(10 * 60_000);
      act(() => root.render(null));
      await visibility('visible');
      expect(refreshAction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
