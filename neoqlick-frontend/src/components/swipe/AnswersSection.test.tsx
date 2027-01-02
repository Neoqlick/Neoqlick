// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', async () => (await import('./composer/test-support')).intlMock);
const actions = vi.hoisted(() => ({ list: vi.fn(), block: vi.fn(), report: vi.fn() }));
vi.mock('@/app/[locale]/swipe/flash/[id]/actions', () => ({
  listAnswersAction: actions.list,
  blockViewerFromSheetAction: actions.block,
  reportAnswerAction: actions.report,
}));

import { click, mounted } from './composer/test-support';
import { AnswersSection } from './AnswersSection';

const state = mounted();
const T = (name: string) => `Swipe.flash.answers.${name}`;
const W = (name: string) => `Swipe.flash.viewers.${name}`;
const spies = { blocked: vi.fn(), said: vi.fn() };

const person = (n: number, extra = {}) => ({ ref: `r${n}`, nickname: `user${n}`, ...extra });
const poll = {
  id: 'p1',
  type: 'POLL',
  prompt: 'Tea or coffee?',
  options: ['Tea', 'Coffee'],
  tally: { options: [3, 1] },
  items: [person(1, { choice: 1 }), person(2, { choice: 0 })],
  page: 1,
  totalPages: 1,
};
const question = {
  id: 'q1',
  type: 'QUESTION',
  prompt: 'Ask me',
  tally: { count: 40 },
  // A full page of the 40 who answered.
  items: [
    person(3, { text: 'Hello there' }),
    ...Array.from({ length: 19 }, (_, at) => person(100 + at, { text: `Filler ${at}` })),
  ],
  page: 1,
  totalPages: 2,
};
const slider = {
  id: 's1',
  type: 'SLIDER',
  prompt: 'How much?',
  emoji: '🔥',
  tally: { average: 64, count: 9 },
  items: [person(4, { choice: 80 })],
  page: 1,
  totalPages: 1,
};

async function show(hidden = false) {
  await act(async () =>
    state.root.render(
      <AnswersSection
        locale="en"
        flashId="f1"
        hidden={hidden}
        onBlocked={spies.blocked}
        announce={spies.said}
      />,
    ),
  );
  await act(async () => void (await Promise.resolve()));
}
const text = () => state.container.textContent ?? '';
const byLabel = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (one) => one.getAttribute('aria-label') === label || one.textContent === label,
  )!;

beforeEach(() => {
  vi.useFakeTimers();
  for (const spy of [...Object.values(actions), ...Object.values(spies)]) spy.mockReset();
  actions.list.mockResolvedValue({ ok: true, stickers: [poll, question, slider] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what the author reads of the answers', () => {
  it('shows nothing at all, not even a heading, for a Flash with no poll, question or slider', async () => {
    actions.list.mockResolvedValue({ ok: true, stickers: [] });
    await show();
    expect(state.container.innerHTML).toBe('');
  });

  it('shows nothing while the first read is out, and the title with an error when it fails', async () => {
    actions.list.mockReturnValue(new Promise(() => {}));
    await show();
    expect(state.container.innerHTML).toBe('');
    actions.list.mockResolvedValue({ ok: false });
    await act(async () => state.root.render(null));
    await show();
    expect(text()).toContain(T('title'));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('loadError'));
  });

  it('names the people and what they chose: the option text, the number, the words', async () => {
    await show();
    expect(text()).toContain('@user1');
    expect(text()).toContain('Coffee');
    expect(text()).toContain('Hello there');
    expect(text()).toContain(`${T('value')} {"value":80}`);
    expect(text()).toContain(`${T('optionCount')} {"option":"Tea","count":3}`);
    expect(text()).toContain(`${T('optionCount')} {"option":"Coffee","count":1}`);
    expect(text()).toContain(`${T('average')} {"average":64,"count":9}`);
    expect(text()).toContain(`${T('count')} {"count":40}`);
  });

  it('reads the next page of a block on See more, and stops offering it at the last page', async () => {
    await show();
    actions.list.mockResolvedValue({
      ok: true,
      stickers: [
        {
          ...question,
          items: [
            person(5, { text: 'Second page' }),
            ...Array.from({ length: 19 }, (_, at) => person(200 + at, { text: `Later ${at}` })),
          ],
          page: 2,
        },
      ],
    });
    await click(byLabel(`${T('moreLabel')} {"prompt":"Ask me"}`));
    expect(actions.list).toHaveBeenLastCalledWith('f1', 2);
    expect(text()).toContain('Second page');
    expect(text()).toContain('Hello there');
    expect(byLabel(`${T('moreLabel')} {"prompt":"Ask me"}`)).toBeUndefined();
  });

  it('reads the first page again every 15 seconds while the tab shows, and not while it is hidden', async () => {
    await show();
    expect(actions.list).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(actions.list).toHaveBeenCalledTimes(2);
    await show(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
    expect(actions.list).toHaveBeenCalledTimes(2);
  });

  it('keeps what it has, with a note, when a later read fails', async () => {
    await show();
    actions.list.mockResolvedValue({ ok: false });
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(text()).toContain('Hello there');
    expect(state.container.querySelector('output')!.textContent).toBe(T('loadError'));
  });
});

const offline = async () => {
  throw new Error('Failed to fetch');
};

describe('a call that is rejected (offline, a page from before a deploy)', () => {
  it('is a failed first read: the title with its error, not a silent empty sheet', async () => {
    actions.list.mockImplementation(offline);
    await show();
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('loadError'));
  });

  it('keeps what is held with a note, and the 15 seconds go on, when a refresh is rejected', async () => {
    await show();
    actions.list.mockImplementation(offline);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(state.container.querySelector('output')!.textContent).toBe(T('loadError'));
    expect(text()).toContain('Hello there');
    const reads = actions.list.mock.calls.length;
    actions.list.mockResolvedValue({ ok: true, stickers: [poll, question, slider] });
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(actions.list.mock.calls.length).toBeGreaterThan(reads);
    expect(state.container.querySelector('output')).toBeNull();
  });

  it('keeps what is held with a note when See more is rejected', async () => {
    await show();
    actions.list.mockImplementation(offline);
    await click(byLabel(`${T('moreLabel')} {"prompt":"Ask me"}`));
    expect(state.container.querySelector('output')!.textContent).toBe(T('loadError'));
    expect(text()).toContain('Hello there');
  });

  it('says a rejected block by its row, and can be tried again', async () => {
    actions.block.mockImplementationOnce(offline).mockResolvedValueOnce({ ok: true });
    await show();
    await click(byLabel(`${T('rowMore')} {"name":"user1"}`));
    await click(byLabel(`${W('blockLabel')} {"name":"user1"}`));
    await click(byLabel(W('blockYes')));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('reportError'));
    expect(byLabel(W('blockYes')).hasAttribute('disabled')).toBe(false);
    await click(byLabel(W('blockYes')));
    expect(spies.blocked).toHaveBeenCalledTimes(1);
  });

  it('says a rejected report beside its form, and keeps the form', async () => {
    actions.report.mockImplementation(offline);
    await show();
    await click(byLabel(`${T('rowMore')} {"name":"user3"}`));
    await click(byLabel(`${T('reportLabel')} {"name":"user3"}`));
    await click(state.container.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await act(async () => {
      state.container.querySelector('form')!.requestSubmit();
    });
    await act(async () => void (await Promise.resolve()));
    const alert = state.container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe(T('reportError'));
    expect(alert.parentElement).toBe(state.container.querySelector('form')!.parentElement);
    expect(state.container.querySelector('form')).not.toBeNull();
  });
});

describe('blocking and reporting a person from an answer', () => {
  const rowMore = (n: number) => byLabel(`${T('rowMore')} {"name":"user${n}"}`);

  it('blocks after a confirmation, and tells the sheet to read its list again', async () => {
    actions.block.mockResolvedValue({ ok: true });
    await show();
    await click(rowMore(1));
    await click(byLabel(`${W('blockLabel')} {"name":"user1"}`));
    expect(text()).toContain(`${W('blockQuestion')} {"name":"user1"}`);
    expect(actions.block).not.toHaveBeenCalled();
    await click(byLabel(W('blockYes')));
    expect(actions.block).toHaveBeenCalledWith('en', 'f1', 'r1');
    expect(spies.blocked).toHaveBeenCalledTimes(1);
    expect(spies.said).toHaveBeenCalledWith(`${W('blocked')} {"name":"user1"}`);
  });

  it('takes a blocked person’s answer off the list at once, and See more asks for the page after the people held', async () => {
    actions.block.mockResolvedValue({ ok: true });
    await show();
    // The refresh after the block has not come back with anything new.
    actions.list.mockImplementation(offline);
    await click(rowMore(3));
    await click(byLabel(`${W('blockLabel')} {"name":"user3"}`));
    await click(byLabel(W('blockYes')));
    expect(text()).not.toContain('Hello there');
    expect(text()).toContain('Filler 0');
    await click(byLabel(`${T('moreLabel')} {"prompt":"Ask me"}`));
    expect(actions.list).toHaveBeenLastCalledWith('f1', 1);
  });

  it('puts the focus back where the person is: on the menu, then on the row’s button, then on the title', async () => {
    actions.block.mockResolvedValue({ ok: true });
    await show();
    await click(rowMore(1));
    expect(document.activeElement).toBe(byLabel(`${W('blockLabel')} {"name":"user1"}`));
    await click(byLabel(W('cancel')));
    expect(document.activeElement).toBe(rowMore(1));
    await click(rowMore(1));
    await click(byLabel(`${W('blockLabel')} {"name":"user1"}`));
    expect(document.activeElement).toBe(byLabel(W('blockYes')));
    await click(byLabel(W('blockYes')));
    expect(document.activeElement).toBe(state.container.querySelector('h3'));
  });

  it('says "Reported" on the row, offers no second report, and keeps the focus on the row', async () => {
    actions.report.mockResolvedValue({ ok: true });
    await show();
    await click(rowMore(3));
    await click(byLabel(`${T('reportLabel')} {"name":"user3"}`));
    await click(state.container.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await act(async () => {
      state.container.querySelector('form')!.requestSubmit();
    });
    await act(async () => void (await Promise.resolve()));
    const row = [...state.container.querySelectorAll('li')].find((li) =>
      li.textContent!.includes('@user3'),
    )!;
    expect(row.textContent).toContain(T('reported'));
    expect(document.activeElement).toBe(rowMore(3));
    await click(rowMore(3));
    expect(byLabel(`${T('reportLabel')} {"name":"user3"}`)).toBeUndefined();
  });

  it('offers Report only on a question’s answer, never on a poll’s or a slider’s', async () => {
    await show();
    await click(rowMore(1));
    expect(byLabel(`${T('reportLabel')} {"name":"user1"}`)).toBeUndefined();
    await click(byLabel(W('cancel')));
    await click(rowMore(4));
    expect(byLabel(`${T('reportLabel')} {"name":"user4"}`)).toBeUndefined();
    await click(byLabel(W('cancel')));
    await click(rowMore(3));
    expect(byLabel(`${T('reportLabel')} {"name":"user3"}`)).toBeDefined();
  });

  it('reports with a reason, leaves "also block" unticked until asked, and says it was sent', async () => {
    actions.report.mockResolvedValue({ ok: true });
    await show();
    await click(rowMore(3));
    await click(byLabel(`${T('reportLabel')} {"name":"user3"}`));
    const also = state.container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(also.checked).toBe(false);
    await click(state.container.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await act(async () => {
      state.container.querySelector('form')!.requestSubmit();
    });
    await act(async () => void (await Promise.resolve()));
    expect(actions.report).toHaveBeenCalledWith('f1', 'r3', {
      reason: 'MINOR',
      details: '',
      block: false,
    });
    expect(spies.said).toHaveBeenCalledWith(T('reported'));
    expect(spies.blocked).not.toHaveBeenCalled();
  });

  it('says so when a report is refused for being too many', async () => {
    actions.report.mockResolvedValue({ ok: false, why: 'tooMany' });
    await show();
    await click(rowMore(3));
    await click(byLabel(`${T('reportLabel')} {"name":"user3"}`));
    await click(state.container.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await act(async () => {
      state.container.querySelector('form')!.requestSubmit();
    });
    await act(async () => void (await Promise.resolve()));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('reportTooMany'));
  });
});
