// @vitest-environment happy-dom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveItem } from '@/lib/swipe-highlights';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const deleteSome = vi.hoisted(() => vi.fn());
const deleteAllStep = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={`/en${href}`} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}${values ? ` ${JSON.stringify(values)}` : ''}`,
}));
vi.mock('@/app/[locale]/swipe/archive/actions', () => ({
  deleteArchivedAction: deleteSome,
  deleteWholeArchiveAction: deleteAllStep,
}));
// The picker has its own tests: here it only reports its two outcomes.
vi.mock('./HighlightPicker', () => ({
  HighlightPicker: (props: {
    flashIds: string[];
    onDone: (message: string, created: null) => void;
    onTermsNeeded: () => void;
  }): ReactNode => (
    <div data-picker={props.flashIds.join(',')}>
      <button type="button" onClick={() => props.onDone('Added to Trip.', null)}>
        picked
      </button>
      <button type="button" onClick={props.onTermsNeeded}>
        terms
      </button>
    </div>
  ),
}));

import { ArchiveScreen } from './ArchiveScreen';

let container: HTMLDivElement;
let root: Root;

const items = (count: number, highlighted: number[] = []): ArchiveItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    ref: `R${index}`,
    endedAt: '2026-11-20T10:00:00.000Z',
    viewMode: 'WINDOW',
    audience: 'DECK',
    highlighted: highlighted.includes(index),
  }));
const ID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

type Props = Partial<React.ComponentProps<typeof ArchiveScreen>>;
async function render(props: Props = {}) {
  await act(async () => {
    root.render(
      <ArchiveScreen
        locale="en"
        items={items(3, [1])}
        page={1}
        totalPages={1}
        paused={false}
        keepArchive
        base="/en"
        {...props}
      />,
    );
  });
}

async function settle() {
  for (let round = 0; round < 4; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (element) =>
      element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
const click = async (element: Element | undefined | null) => {
  expect(element, 'the element to click').toBeTruthy();
  await act(async () => (element as HTMLElement).click());
  await settle();
};
const checkboxes = () => [
  ...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
];
const tiles = () => [...container.querySelectorAll('li')];
const text = () => document.body.textContent ?? '';

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  deleteSome.mockResolvedValue({ ok: true, deleted: 2, more: false });
  deleteAllStep.mockResolvedValue({ ok: true, deleted: 0, more: false });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('the Archive grid', () => {
  it('lists the ended Flashes by date, each a plain link to the author’s viewer with its picture through the BFF route', async () => {
    await render({ page: 2, totalPages: 3 });
    const links = [...container.querySelectorAll<HTMLAnchorElement>('ul a')];
    expect(links).toHaveLength(3);
    expect(links[0]!.getAttribute('href')).toBe(`/en/archive/${ID(0)}?page=2`);
    expect(links[0]!.querySelector('img')?.getAttribute('src')).toBe(`/en/archive-file/${ID(0)}`);
    expect(links[0]!.getAttribute('aria-label')).toContain('Swipe.archive.openLabel');
    expect(links[0]!.getAttribute('aria-label')).toContain('"date"');
    // The first page has no ?page=.
    await render();
    expect(container.querySelector('ul a')?.getAttribute('href')).toBe(`/en/archive/${ID(0)}`);
  });

  it('marks the Flashes that are in a Highlight', async () => {
    await render();
    expect(tiles()[1]!.textContent).toContain('Swipe.archive.inHighlight');
    expect(tiles()[0]!.textContent).not.toContain('Swipe.archive.inHighlight');
  });

  it('pages with plain links and says which page it is', async () => {
    await render({ page: 2, totalPages: 3 });
    const nav = container.querySelector('nav')!;
    expect(nav.textContent).toContain('Swipe.archive.page {"page":2,"total":3}');
    expect(nav.querySelector(`a[href="/en/archive"]`)?.textContent).toBe('Swipe.archive.previous');
    expect(nav.querySelector(`a[href="/en/archive?page=3"]`)?.textContent).toBe(
      'Swipe.archive.next',
    );
    await render();
    expect(container.querySelector('nav')).toBeNull();
  });

  it('says it is empty, and offers the first page when a later one is', async () => {
    await render({ items: [] });
    // A title, one sentence and one action: the way to a first Flash.
    expect(container.querySelector('h2')?.textContent).toBe('Swipe.archive.emptyTitle');
    expect(container.querySelector('[data-empty-state] p')?.textContent).toBe(
      'Swipe.archive.empty',
    );
    expect(container.querySelector('a[href="/en/swipe/create"]')?.textContent).toBe(
      'Swipe.archive.emptyAction',
    );
    expect(button('Swipe.archive.select')).toBeUndefined();
    // A page past the last one: the one action is the way back, not a new Flash.
    await render({ items: [], page: 3, totalPages: 3 });
    expect(container.querySelector('a[href="/en/archive"]')?.textContent).toBe(
      'Swipe.archive.firstPage',
    );
    expect(container.querySelector('a[href="/en/swipe/create"]')).toBeNull();
  });
});

describe('the toolbar', () => {
  const labels = () =>
    [...container.querySelectorAll('button')]
      .filter((one) => !one.closest('li') && !one.closest('[role="dialog"]'))
      .map((one) => one.textContent?.trim());

  it('orders the buttons as the spec does: primary, secondary, ghost, and the danger last', async () => {
    await render();
    expect(labels()).toEqual(['Swipe.archive.deleteAll', 'Swipe.archive.select']);
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[0]);
    expect(labels()).toEqual([
      'Swipe.highlights.button',
      'Swipe.archive.deleteAll',
      'Swipe.archive.cancelSelect',
      'Swipe.archive.delete',
    ]);
  });

  it('has no "delete the whole archive" when the first page is empty', async () => {
    await render({ items: [] });
    expect(button('Swipe.archive.deleteAll')).toBeUndefined();
    expect(button('Swipe.archive.select')).toBeUndefined();
  });
});

describe('the paused notice and the switch', () => {
  it('says that saving is paused while the capacity is spent, and nothing otherwise', async () => {
    await render({ paused: true });
    expect(container.querySelector('output')?.textContent).toBe('Swipe.archive.paused');
    await render({ paused: false });
    expect(container.textContent).not.toContain('Swipe.archive.paused');
  });

  it('says the archive is off when the profile switch is, with what stays', async () => {
    await render({ keepArchive: false });
    expect(container.querySelector('[role="note"]')?.textContent).toBe('Swipe.archive.off');
    await render({ keepArchive: true });
    expect(container.querySelector('[role="note"]')).toBeNull();
  });
});

describe('selecting, Delete and Highlight', () => {
  it('Select turns the tiles into checkboxes (no links) and counts the chosen', async () => {
    await render();
    expect(checkboxes()).toHaveLength(0);
    await click(button('Swipe.archive.select'));
    expect(checkboxes()).toHaveLength(3);
    expect(container.querySelectorAll('ul a')).toHaveLength(0);
    expect(container.textContent).toContain('Swipe.archive.selected {"count":0}');
    expect(button('Swipe.archive.delete')!.disabled).toBe(true);
    expect(button('Swipe.highlights.button')!.disabled).toBe(true);
    await click(checkboxes()[0]);
    await click(checkboxes()[2]);
    expect(container.textContent).toContain('Swipe.archive.selected {"count":2}');
    await click(checkboxes()[0]);
    expect(container.textContent).toContain('Swipe.archive.selected {"count":1}');
    // Cancel leaves the selection behind.
    await click(button('Swipe.archive.cancelSelect'));
    expect(checkboxes()).toHaveLength(0);
  });

  it('starts in selection mode from the profile’s New circle', async () => {
    await render({ startSelecting: true });
    expect(checkboxes()).toHaveLength(3);
  });

  it('Delete asks first, then deletes the chosen ones in one call and refreshes', async () => {
    await render();
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[0]);
    await click(checkboxes()[1]);
    await click(button('Swipe.archive.delete'));
    expect(document.querySelector('dialog')?.textContent).toContain('Swipe.archive.deleteText');
    expect(deleteSome).not.toHaveBeenCalled();
    await click(button('Swipe.archive.deleteYes {"count":2}'));
    expect(deleteSome).toHaveBeenCalledWith('en', [ID(0), ID(1)]);
    expect(text()).toContain('Swipe.archive.deleted {"count":2}');
    expect(refresh).toHaveBeenCalled();
    expect(checkboxes()).toHaveLength(0);
  });

  it('keeps everything when the question is answered Keep', async () => {
    await render();
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[0]);
    await click(button('Swipe.archive.delete'));
    await click(button('Swipe.archive.keep'));
    expect(deleteSome).not.toHaveBeenCalled();
    expect(document.querySelector('dialog')).toBeNull();
    expect(checkboxes()).toHaveLength(3);
  });

  it('says a failed deletion and keeps the selection', async () => {
    deleteSome.mockResolvedValueOnce({ ok: false, message: 'We could not delete them.' });
    await render();
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[0]);
    await click(button('Swipe.archive.delete'));
    await click(button('Swipe.archive.deleteYes {"count":1}'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'We could not delete them.',
    );
    expect(checkboxes()[0]!.checked).toBe(true);
  });

  it('never lets more than 50 be chosen, the most one deletion takes', async () => {
    await render({ items: items(60) });
    await click(button('Swipe.archive.select'));
    for (const box of checkboxes()) await click(box);
    expect(container.textContent).toContain('Swipe.archive.selected {"count":50}');
  });

  it('Highlight opens the picker with the chosen Flashes, and tells what it did', async () => {
    await render();
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[2]);
    await click(checkboxes()[0]);
    await click(button('Swipe.highlights.button'));
    expect(document.querySelector('[data-picker]')?.getAttribute('data-picker')).toBe(
      `${ID(2)},${ID(0)}`,
    );
    await click(button('picked'));
    expect(text()).toContain('Added to Trip.');
    expect(document.querySelector('dialog')).toBeNull();
    expect(refresh).toHaveBeenCalled();
    expect(checkboxes()).toHaveLength(0);
  });

  it('Highlight is off, with the reason, while the selection has an old ONCE Flash', async () => {
    const rows = items(3);
    rows[1] = { ...rows[1]!, viewMode: 'ONCE' };
    await render({ items: rows });
    await click(button('Swipe.archive.select'));
    await click(checkboxes()[0]);
    expect(button('Swipe.highlights.button')!.disabled).toBe(false);
    await click(checkboxes()[1]);
    expect(button('Swipe.highlights.button')!.disabled).toBe(true);
    expect(container.textContent).toContain('Swipe.archive.onceNoHighlight');
    // Delete stays: the person can still get rid of it.
    expect(button('Swipe.archive.delete')!.disabled).toBe(false);
    await click(checkboxes()[1]);
    expect(button('Swipe.highlights.button')!.disabled).toBe(false);
    expect(container.textContent).not.toContain('Swipe.archive.onceNoHighlight');
  });

  it('Highlight takes at most 30 Flashes at once, and asks to accept the rules on 409 ARCHIVE_TERMS', async () => {
    await render({ items: items(40) });
    await click(button('Swipe.archive.select'));
    for (const box of checkboxes().slice(0, 31)) await click(box);
    expect(button('Swipe.highlights.button')!.disabled).toBe(true);
    expect(container.textContent).toContain('Swipe.archive.highlightMax {"max":30}');
    await click(checkboxes()[30]);
    await click(button('Swipe.highlights.button'));
    await click(button('terms'));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.highlights.errors.terms',
    );
    // No Highlight button until the rules are accepted.
    expect(button('Swipe.highlights.button')).toBeUndefined();
  });
});

describe('Delete whole archive', () => {
  it('asks first (a native dialog) and does nothing on Keep', async () => {
    await render();
    await click(button('Swipe.archive.deleteAll'));
    expect(document.querySelector('dialog')?.textContent).toContain('Swipe.archive.deleteAllText');
    await click(button('Swipe.archive.keep'));
    expect(deleteAllStep).not.toHaveBeenCalled();
  });

  it('goes on while the API says there is more, and says the total at the end', async () => {
    deleteAllStep
      .mockResolvedValueOnce({ ok: true, deleted: 200, more: true })
      .mockResolvedValueOnce({ ok: true, deleted: 200, more: true })
      .mockResolvedValueOnce({ ok: true, deleted: 30, more: false });
    await render();
    await click(button('Swipe.archive.deleteAll'));
    await click(button('Swipe.archive.deleteAllYes'));
    await settle();
    expect(deleteAllStep).toHaveBeenCalledTimes(3);
    expect(deleteAllStep).toHaveBeenCalledWith('en');
    expect(text()).toContain('Swipe.archive.deletedAll {"count":430}');
    expect(refresh).toHaveBeenCalled();
    expect(document.querySelector('dialog')).toBeNull();
  });

  it('stops at the first failure and says how many went', async () => {
    deleteAllStep
      .mockResolvedValueOnce({ ok: true, deleted: 200, more: true })
      .mockResolvedValueOnce({ ok: false, message: 'busy' });
    await render();
    await click(button('Swipe.archive.deleteAll'));
    await click(button('Swipe.archive.deleteAllYes'));
    await settle();
    expect(deleteAllStep).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Swipe.archive.deleteAllStopped {"count":200}',
    );
  });
});
