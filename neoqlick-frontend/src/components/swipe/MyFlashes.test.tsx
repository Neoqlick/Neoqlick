// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormState } from '@/lib/forms';
import { FlashRefresh } from './FlashRefresh';
import { MyFlashes, type FlashRow } from './MyFlashes';

const spy = vi.hoisted(() => ({
  refresh: vi.fn(),
  deleted: [] as string[],
  blocked: [] as [string, string][],
  onDelete: null as null | ((id: string) => void),
  onBlock: null as null | ((flash: string, ref: string) => void),
  fail: false,
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) =>
        `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
      {
        rich: (key: string, values?: Record<string, unknown | ((chunks: string) => unknown)>) => {
          const when = values?.when ? String(values.when) : '';
          const time = typeof values?.time === 'function' ? values.time(when) : when;
          return (
            <>
              {`${namespace}.${key} `}
              {time as ReactNode}
            </>
          );
        },
      },
    ),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: spy.refresh }) }));
vi.mock('@/app/[locale]/swipe/my-flashes/actions', () => ({
  deleteFlashAction: {
    bind: (_this: unknown, _locale: string, id: string) => async (): Promise<FormState> => {
      spy.deleted.push(id);
      if (spy.fail) return { status: 'error', message: 'Swipe.flash.mine.deleteError' };
      spy.onDelete?.(id);
      return { status: 'success' };
    },
  },
  blockViewerAction: {
    bind:
      (_this: unknown, _locale: string, flash: string, ref: string) =>
      async (): Promise<FormState> => {
        spy.blocked.push([flash, ref]);
        if (spy.fail) return { status: 'error', message: 'Swipe.flash.viewers.blockError' };
        spy.onBlock?.(flash, ref);
        return { status: 'success' };
      },
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FAR = '2026-12-02T10:00:00.000Z';
const row = (id: string, status: FlashRow['status'], extra: Partial<FlashRow> = {}): FlashRow => ({
  id,
  ref: `REF${id}`,
  status,
  viewMode: 'WINDOW',
  audience: 'DECK',
  expiresAt: FAR,
  views: null,
  live: false,
  open: false,
  viewers: null,
  ...extra,
});
const person = (nickname: string, reaction: 'HEART' | 'FIRE' | null = null) => ({
  ref: Buffer.from(nickname).toString('hex').padEnd(24, '0').slice(0, 24),
  nickname,
  photoId: null,
  reaction,
});
const live = (id: string, people: ReturnType<typeof person>[], extra: Partial<FlashRow> = {}) =>
  row(id, 'LIVE', {
    live: true,
    open: true,
    views: people.length,
    viewers: { items: people, total: people.length, pages: 1 },
    ...extra,
  });

describe('My Flashes', () => {
  let container: HTMLDivElement;
  let root: Root;
  let set: (rows: FlashRow[]) => void;

  const text = (el: Element | null | undefined) => el?.textContent ?? '';
  const item = (id: string) =>
    container.querySelector<HTMLElement>(`article[aria-labelledby="flash-${id}"]`)!;
  const button = (scope: ParentNode, label: string) =>
    [...scope.querySelectorAll<HTMLElement>('button, summary')].find((b) =>
      text(b).includes(label),
    );
  const open = async (details: HTMLDetailsElement) => {
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
  };

  async function render(initial: FlashRow[], endsAt: number | null = null, withViewers = true) {
    function Harness() {
      const [rows, setRows] = useState(initial);
      set = setRows;
      return <MyFlashes locale="en" flashes={rows} endsAt={endsAt} withViewers={withViewers} />;
    }
    await act(async () => root.render(<Harness />));
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    spy.refresh.mockClear();
    spy.deleted = [];
    spy.blocked = [];
    spy.onDelete = null;
    spy.onBlock = null;
    spy.fail = false;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  describe('the way to see my own Flash', () => {
    it('offers View on a LIVE Flash only, as a plain link to the viewer', async () => {
      await render([live('a', []), row('b', 'EXPIRED'), row('c', 'REMOVED')]);
      const link = item('a').querySelector<HTMLAnchorElement>('a[href="/en/swipe/flash/a"]');
      expect(link).not.toBeNull();
      expect(text(link)).toContain('mine.view');
      expect(item('b').querySelector('a[href*="/flash/"]')).toBeNull();
      expect(item('c').querySelector('a[href*="/flash/"]')).toBeNull();
    });

    it('offers it on the host path it is given, and not while the person cannot publish', async () => {
      const render2 = (withViewers: boolean) =>
        act(async () =>
          root.render(
            <MyFlashes
              locale="en"
              flashes={[live('a', [])]}
              endsAt={null}
              withViewers={withViewers}
              viewBaseHref="/en/flash"
            />,
          ),
        );
      await render2(true);
      expect(item('a').querySelector('a[href="/en/flash/a"]')).not.toBeNull();
      // Gated (suspended, old terms): the API would answer 409 or 403, so no link.
      await render2(false);
      expect(item('a').querySelector('a[href*="/flash/"]')).toBeNull();
    });
  });

  describe('each state the author is told', () => {
    it('LIVE: named by when it ends, reference as metadata, who opened it, and the way to delete it', async () => {
      await render([live('a', [person('ana_88')])]);
      const a = item('a');
      const heading = a.querySelector('h2')!;
      expect(heading.querySelector('time')?.getAttribute('datetime')).toBe(FAR);
      expect(text(heading)).not.toContain('REFa');
      expect(text(a)).toContain('mine.refLabel');
      expect(text(a)).toContain('REFa');
      expect(text(a)).toContain('mine.status.LIVE');
      expect(text(a)).toContain('mine.stateText.LIVE');
      expect(text(a)).toContain('viewers.title');
      expect(button(a, 'mine.delete')).toBeDefined();
    });

    it('HIDDEN: its state and where to write, no list and no number, and it can be deleted', async () => {
      await render([row('h', 'HIDDEN', { views: 3 })]);
      const h = item('h');
      expect(text(h)).toContain('mine.status.HIDDEN');
      expect(text(h)).toContain('mine.stateText.HIDDEN');
      expect(text(h)).toContain('hello@neoqlick.com');
      expect(h.querySelector('section')).toBeNull();
      expect(text(h)).not.toContain('viewers.count');
      expect(button(h, 'mine.delete')).toBeDefined();
    });

    it.each(['HELD', 'REMOVED', 'EXPIRED'] as const)(
      '%s: its state, no list, no number and nothing to delete',
      async (status) => {
        await render([row('x', status, { views: 5 })]);
        const x = item('x');
        expect(text(x)).toContain(`mine.status.${status}`);
        expect(text(x)).toContain(`mine.stateText.${status}`);
        expect(x.querySelector('section')).toBeNull();
        expect(text(x)).not.toContain('viewers.');
        expect(button(x, 'mine.delete')).toBeUndefined();
        expect(x.querySelector('details')).toBeNull();
      },
    );

    it('hides the viewers list when withViewers is false, while keeping delete available', async () => {
      await render([live('a', [person('ana_88')])], null, false);
      const a = item('a');
      expect(a.querySelector('section')).toBeNull();
      expect(text(a)).not.toContain('ana_88');
      expect(button(a, 'mine.delete')).toBeDefined();
    });

    it('shows one that says LIVE but is over as ended: nothing is left after the end', async () => {
      await render([
        live('o', [person('ana_88')], { live: false, expiresAt: '2020-01-01T00:00:00.000Z' }),
      ]);
      const o = item('o');
      expect(text(o)).toContain('mine.status.EXPIRED');
      expect(text(o)).not.toContain('ana_88');
      expect(text(o)).not.toContain('viewers.');
      expect(button(o, 'mine.delete')).toBeUndefined();
    });

    it('tells each Flash by who can open it and how', async () => {
      await render([row('m', 'EXPIRED', { audience: 'MATCHES', viewMode: 'ONCE' })]);
      expect(text(item('m'))).toContain('mine.audience.MATCHES');
      expect(text(item('m'))).toContain('mine.mode.ONCE');
    });
  });

  describe('the list of who opened it, closed until the person asks', () => {
    it('shows the number and a plain link that opens this Flash’s list only', async () => {
      await render([
        row('a', 'LIVE', { live: true, views: 3 }),
        row('b', 'LIVE', { live: true, views: 1 }),
      ]);
      const a = item('a');
      expect(text(a)).toContain('viewers.count {"count":3}');
      expect(a.querySelector('section li')).toBeNull();
      const show = a.querySelector<HTMLAnchorElement>('a[href*="more="]');
      expect(show?.getAttribute('href')).toBe('?more=a#viewers-a');
      expect(show?.getAttribute('aria-label')).toBe('Swipe.flash.viewers.showLabel');
      expect(show?.textContent).toBe('Swipe.flash.viewers.show');
      expect(button(a, 'viewers.block')).toBeUndefined();
    });

    it('offers nothing to open when nobody has, and a way back when it is open', async () => {
      await render([row('a', 'LIVE', { live: true, views: 0 }), live('b', [person('ana_88')])]);
      expect(text(item('a'))).toContain('viewers.empty');
      expect(item('a').querySelector('a[href*="more="]')).toBeNull();
      const hide = item('b').querySelector<HTMLAnchorElement>('a[href^="?#flash-b"]');
      expect(hide?.textContent).toBe('Swipe.flash.viewers.hide');
    });
  });

  describe('the list of who opened it', () => {
    it('is by name, with the reaction of each, as the API sent it', async () => {
      await render([
        live('a', [person('ana_88', 'HEART'), person('luis', null), person('zoe', 'FIRE')]),
      ]);
      const names = [...container.querySelectorAll('section li')].map((li) =>
        text(li.querySelector('span')),
      );
      expect(names).toEqual(['@ana_88', '@luis', '@zoe']);
      const lines = [...container.querySelectorAll('section li')].map((li) => text(li));
      expect(lines[0]).toContain('viewers.reaction {"kind":"Swipe.flash.viewers.reactions.HEART"}');
      expect(lines[1]).not.toContain('viewers.reaction');
      expect(lines[2]).toContain('viewers.reactions.FIRE');
      expect(text(item('a'))).toContain('viewers.count {"count":3}');
    });

    it('says nobody yet, with no count', async () => {
      await render([live('a', [])]);
      expect(text(item('a'))).toContain('viewers.empty');
      expect(text(item('a'))).not.toContain('viewers.count');
    });

    it('says that it could not be read, and keeps the rest of the Flash', async () => {
      await render([live('a', [], { viewers: null, views: null })]);
      expect(text(item('a'))).toContain('viewers.loadError');
      expect(button(item('a'), 'mine.delete')).toBeDefined();
    });

    it('says how many it shows and offers a "See more" link when the list has over 100 people', async () => {
      await render([
        live('a', [person('ana_88')], {
          viewers: { items: [person('ana_88')], total: 140, pages: 1 },
          views: 140,
        }),
      ]);
      const a = item('a');
      expect(text(a)).toContain('viewers.shown {"shown":1,"total":140}');
      expect(text(a)).toContain('viewers.count {"count":140}');
      const more = a.querySelector<HTMLAnchorElement>('a[href*="more=a"]');
      expect(more?.getAttribute('href')).toBe('?more=a&pages=2#more-a');
      expect(more?.textContent).toBe('Swipe.flash.viewers.more');
    });

    it('drops the "See more" link at the maximum page limit and anchors the new page when pages > 1', async () => {
      await render([
        live('a', [person('ana_88'), person('luis')], {
          viewers: { items: [person('ana_88'), person('luis')], total: 2500, pages: 20 },
          views: 2500,
        }),
      ]);
      const a = item('a');
      expect(a.querySelector('a[href*="more=a"]')).toBeNull();
      expect(a.querySelector('#more-a')).not.toBeNull();
    });
  });

  describe('block, with a question first', () => {
    it('does nothing until it is confirmed, and Cancel closes it and gives the focus back', async () => {
      await render([live('a', [person('ana_88')])]);
      const details = container.querySelector<HTMLDetailsElement>('li li details')!;
      const summary = details.querySelector('summary')!;
      expect(details.open).toBe(false);
      expect(summary.getAttribute('aria-label')).toBe(
        'Swipe.flash.viewers.blockLabel {"name":"ana_88"}',
      );
      await open(details);
      // The focus is on the question itself, not on the page around it.
      expect(document.activeElement?.tagName).toBe('P');
      expect(document.activeElement?.textContent).toContain(
        'viewers.blockQuestion {"name":"ana_88"}',
      );
      await act(async () => button(details, 'viewers.cancel')!.click());
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(summary);
      expect(spy.blocked).toEqual([]);
    });

    it('closes with Escape and gives the focus back', async () => {
      await render([live('a', [person('ana_88')])]);
      const details = container.querySelector<HTMLDetailsElement>('li li details')!;
      await open(details);
      await act(async () => {
        details
          .querySelector('p')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(details.querySelector('summary'));
    });

    it('blocks the person of that row and no other, from that Flash', async () => {
      await render([live('a', [person('ana_88'), person('luis')]), live('b', [person('ana_88')])]);
      const rows = item('a').querySelectorAll('section li');
      const details = rows[1]!.querySelector('details')!;
      await open(details);
      await act(async () => button(details, 'viewers.blockYes')!.click());
      expect(spy.blocked).toHaveLength(1);
      expect(spy.blocked[0]![0]).toBe('a');
      expect(spy.blocked[0]![1]).toBe(person('luis').ref);
    });

    it('says it, and puts the focus on the list’s heading, when the person leaves the list', async () => {
      await render([live('a', [person('ana_88'), person('luis')])]);
      spy.onBlock = () => set([live('a', [person('luis')])]);
      const details = container.querySelector<HTMLDetailsElement>('li li details')!;
      await open(details);
      await act(async () => button(details, 'viewers.blockYes')!.click());
      expect(container.querySelectorAll('section li')).toHaveLength(1);
      expect(document.activeElement?.id).toBe('viewers-a');
      expect(text(container.querySelector('output'))).toBe(
        'Swipe.flash.viewers.blocked {"name":"ana_88"}',
      );
    });

    it('also focuses and announces when the list length stays the same (another viewer slides in)', async () => {
      await render([live('a', [person('ana_88'), person('luis')])]);
      spy.onBlock = () => set([live('a', [person('luis'), person('zoe')])]);
      const details = container.querySelector<HTMLDetailsElement>('li li details')!;
      await open(details);
      await act(async () => button(details, 'viewers.blockYes')!.click());
      expect(container.querySelectorAll('section li')).toHaveLength(2);
      expect(document.activeElement?.id).toBe('viewers-a');
      expect(text(container.querySelector('output'))).toBe(
        'Swipe.flash.viewers.blocked {"name":"ana_88"}',
      );
    });

    it('keeps the row, says it failed outside <details>, and announces nothing when it is refused', async () => {
      await render([live('a', [person('ana_88')])]);
      spy.fail = true;
      const details = container.querySelector<HTMLDetailsElement>('li li details')!;
      await open(details);
      await act(async () => button(details, 'viewers.blockYes')!.click());
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.textContent).toBe('Swipe.flash.viewers.blockError');
      expect(details.contains(alert)).toBe(false);
      expect(container.querySelectorAll('section li')).toHaveLength(1);
      expect(text(container.querySelector('output'))).toBe('');
    });
  });

  describe('delete, with a question first', () => {
    it('asks the live one and the hidden one in their own words, and deletes nothing yet', async () => {
      await render([live('a', []), row('h', 'HIDDEN')]);
      expect(text(item('a').querySelector('details'))).toContain('mine.deleteQuestionLive');
      expect(text(item('h').querySelector('details'))).toContain('mine.deleteQuestion');
      expect(text(item('h').querySelector('details'))).not.toContain('mine.deleteQuestionLive');
      expect(spy.deleted).toEqual([]);
    });

    it('ends only the Flash asked about, then says so and puts the focus on it', async () => {
      await render([live('a', [person('ana_88')]), live('b', [])]);
      spy.onDelete = (id) => set([row(id, 'EXPIRED'), live('b', [])]);
      const details = item('a').querySelector<HTMLDetailsElement>(':scope > div > details')!;
      await open(details);
      await act(async () => button(details, 'mine.deleteYes')!.click());
      expect(spy.deleted).toEqual(['a']);
      expect(text(item('a'))).toContain('mine.status.EXPIRED');
      expect(text(item('a'))).not.toContain('ana_88');
      expect(item('a').querySelector('details')).toBeNull();
      expect(document.activeElement?.id).toBe('flash-a');
      expect(text(container.querySelector('output'))).toBe('Swipe.flash.mine.deleted');
      // The other one is untouched.
      expect(text(item('b'))).toContain('mine.status.LIVE');
    });

    it('stays as it is and says why outside <details> when the API refuses', async () => {
      await render([live('a', [])]);
      spy.fail = true;
      const details = item('a').querySelector<HTMLDetailsElement>(':scope > div > details')!;
      await open(details);
      await act(async () => button(details, 'mine.deleteYes')!.click());
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.textContent).toBe('Swipe.flash.mine.deleteError');
      expect(details.contains(alert)).toBe(false);
      expect(text(item('a'))).toContain('mine.status.LIVE');
      expect(text(container.querySelector('output'))).toBe('');
    });
  });

  describe('asking the server again', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(Date.parse('2026-12-01T12:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
    const visibility = (value: 'visible' | 'hidden') =>
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
    const mount = async (props: { active: boolean; endsAt: number | null }) => {
      await act(async () => root.render(<FlashRefresh {...props} />));
    };

    it('every 15 seconds while a Flash is live and the page is visible', async () => {
      await mount({ active: true, endsAt: null });
      await act(async () => vi.advanceTimersByTime(14_999));
      expect(spy.refresh).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(1));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTime(30_000));
      expect(spy.refresh).toHaveBeenCalledTimes(3);
    });

    it('not while the page is hidden, and again when it is visible', async () => {
      await mount({ active: true, endsAt: null });
      visibility('hidden');
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(spy.refresh).not.toHaveBeenCalled();
      visibility('visible');
      await act(async () => vi.advanceTimersByTime(15_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });

    it('never when no Flash is live, and it stops as soon as none is', async () => {
      await mount({ active: false, endsAt: null });
      await act(async () => vi.advanceTimersByTime(120_000));
      expect(spy.refresh).not.toHaveBeenCalled();
      await mount({ active: true, endsAt: null });
      await act(async () => vi.advanceTimersByTime(15_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
      await mount({ active: false, endsAt: null });
      await act(async () => vi.advanceTimersByTime(120_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });

    it('one more time when the nearest Flash ends, so nothing outlasts its end', async () => {
      await mount({ active: true, endsAt: Date.now() + 5_000 });
      await act(async () => vi.advanceTimersByTime(5_999));
      expect(spy.refresh).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(1));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });

    it('brings a page up to date as soon as it is seen, when its Flash ended while hidden', async () => {
      await mount({ active: true, endsAt: Date.now() + 5_000 });
      visibility('hidden');
      await act(async () => vi.advanceTimersByTime(20_000));
      expect(spy.refresh).not.toHaveBeenCalled();
      visibility('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });

    it('refreshes once at the end even without the 15-second interval (restricted My Flashes)', async () => {
      await mount({ active: false, endsAt: Date.now() + 5_000 });
      await act(async () => vi.advanceTimersByTime(5_999));
      expect(spy.refresh).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(1));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });

    it('is also what the list uses: active with a live one, silent without', async () => {
      await render([live('a', [])], Date.now() + 3_600_000);
      await act(async () => vi.advanceTimersByTime(15_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
      await act(async () => set([row('a', 'EXPIRED')]));
      await act(async () => vi.advanceTimersByTime(120_000));
      expect(spy.refresh).toHaveBeenCalledTimes(1);
    });
  });
});
