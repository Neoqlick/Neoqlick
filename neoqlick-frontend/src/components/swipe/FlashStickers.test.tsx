// @vitest-environment happy-dom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', async () => (await import('./composer/test-support')).intlMock);
const actions = vi.hoisted(() => ({ answer: vi.fn(), withdraw: vi.fn() }));
vi.mock('@/app/[locale]/swipe/flash/[id]/actions', () => ({
  answerStickerAction: actions.answer,
  withdrawAnswerAction: actions.withdraw,
}));

import { parseViewStickers } from '@/lib/flash-stickers';
import { click, mounted } from './composer/test-support';
import { FlashStickers } from './FlashStickers';

const state = mounted();
const at = { x: 0.5, y: 0.5, scale: 1, rotation: 0 };
const poll = {
  id: 'p1',
  type: 'POLL',
  prompt: 'Tea or coffee?',
  options: ['Tea', 'Coffee'],
  ...at,
};
const question = { id: 'q1', type: 'QUESTION', prompt: 'Ask me', ...at };
const slider = { id: 's1', type: 'SLIDER', prompt: 'How much?', emoji: '🔥', ...at };
const mention = { id: 'm1', type: 'MENTION', matchId: 'match-9', ...at };

const spies = {
  hold: vi.fn(),
  gone: vi.fn(),
  said: vi.fn(),
};

async function show(raw: object[]) {
  await act(async () =>
    state.root.render(
      <FlashStickers
        flashId="f1"
        stickers={parseViewStickers(raw)}
        authorName="Ana"
        chatHref={(id) => `/chat/${id}`}
        onHold={spies.hold}
        onGone={spies.gone}
        announce={spies.said}
      />,
    ),
  );
}
const T = (name: string) => `Swipe.flash.stickers.${name}`;
const button = (text: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find((one) =>
    one.textContent?.startsWith(text),
  )!;
const lastHold = () => spies.hold.mock.calls.at(-1)?.[0];
async function typeInto(field: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  for (const spy of [...Object.values(spies), ...Object.values(actions)]) spy.mockReset();
});

describe('the notice', () => {
  it('is said once, whatever the number of stickers, naming the author, and not for a mention alone', async () => {
    await show([poll, question, slider]);
    const notices = [...state.container.querySelectorAll('p')].filter((p) =>
      p.textContent!.startsWith(T('notice')),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]!.textContent).toContain('"name":"Ana"');
    // Every sticker points to it, so a screen reader reads it before the first tap.
    for (const group of state.container.querySelectorAll('[data-sticker]')) {
      expect(group.getAttribute('aria-describedby')).toBe(notices[0]!.id);
    }
    await show([mention]);
    expect(state.container.textContent).not.toContain(T('notice'));
  });

  it('goes once any answer is given', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { choice: 0 }, results: null });
    await show([poll, question]);
    await click(button('Tea'));
    expect(state.container.textContent).not.toContain(T('notice'));
  });
});

describe('a poll', () => {
  it('sends the option that was tapped, once, and says thanks when the API gives no results', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { choice: 1 }, results: null });
    await show([poll]);
    await click(button('Coffee'));
    expect(actions.answer).toHaveBeenCalledTimes(1);
    expect(actions.answer).toHaveBeenCalledWith('f1', 'p1', { choice: 1 });
    expect(state.container.textContent).not.toContain(T('percent'));
    expect(spies.said).toHaveBeenCalledWith(T('thanks'));
    expect(button('Coffee').hasAttribute('disabled')).toBe(true);
    expect(button('Coffee').getAttribute('aria-pressed')).toBe('true');
    expect(button('Tea').getAttribute('aria-pressed')).toBe('false');
  });

  it('shows the shares only when the API gives them, as it gives them', async () => {
    actions.answer.mockResolvedValue({
      ok: true,
      myAnswer: { choice: 0 },
      results: { percent: [70, 30] },
    });
    await show([poll]);
    await click(button('Tea'));
    expect(state.container.textContent).toContain(`${T('percent')} {"percent":70}`);
    expect(state.container.textContent).toContain(`${T('percent')} {"percent":30}`);
    expect(spies.said.mock.calls[0]![0]).toContain('"percent":70');
  });

  it('starts answered, with its results, when the view says it was answered before', async () => {
    await show([{ ...poll, myAnswer: { choice: 1 }, results: { percent: [10, 90] } }]);
    expect(button('Coffee').getAttribute('aria-pressed')).toBe('true');
    expect(state.container.textContent).toContain('"percent":90');
    expect(state.container.textContent).not.toContain(T('notice'));
    expect(actions.answer).not.toHaveBeenCalled();
  });

  it('turns into answered when the API says it already was, without asking again', async () => {
    actions.answer.mockResolvedValue({ ok: false, why: 'answered' });
    await show([poll]);
    await click(button('Tea'));
    expect(state.container.textContent).toContain(T('already'));
    expect(button('Tea').hasAttribute('disabled')).toBe(true);
    expect(actions.answer).toHaveBeenCalledTimes(1);
  });

  it('can be tapped again after a failure, holding nothing', async () => {
    actions.answer.mockResolvedValueOnce({ ok: false, why: 'failed' });
    await show([poll]);
    await click(button('Tea'));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('errors.failed'));
    expect(lastHold()).toBe(false);
    expect(button('Tea').hasAttribute('disabled')).toBe(false);
  });

  it('lets the viewer go when the API says the Flash is gone', async () => {
    actions.answer.mockResolvedValue({ ok: false, why: 'gone' });
    await show([poll]);
    await click(button('Tea'));
    expect(spies.gone).toHaveBeenCalledTimes(1);
  });
});

describe('a question', () => {
  const open = async () => {
    await show([question]);
    await click(button(T('open')));
    return state.container.querySelector<HTMLTextAreaElement>('textarea')!;
  };

  it('opens a box on the sticker with the focus in it and holds the Flash while it is open', async () => {
    const box = await open();
    expect(document.activeElement).toBe(box);
    expect(lastHold()).toBe(true);
    expect(button(T('send')).hasAttribute('disabled')).toBe(true);
  });

  it('sends the text trimmed, and keeps the box, its text and the hold when it fails', async () => {
    actions.answer.mockResolvedValueOnce({ ok: false, why: 'tooMany' });
    const box = await open();
    await typeInto(box, '  hello  ');
    await click(button(T('send')));
    expect(actions.answer).toHaveBeenCalledWith('f1', 'q1', { text: 'hello' });
    expect(state.container.querySelector('textarea')!.value).toBe('  hello  ');
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('errors.tooMany'));
    expect(lastHold()).toBe(true);
  });

  it('never shows a result for a question, and ends the hold once answered', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hello' }, results: null });
    const box = await open();
    await typeInto(box, 'hello');
    await click(button(T('send')));
    expect(state.container.querySelector('textarea')).toBeNull();
    expect(lastHold()).toBe(false);
    expect(spies.said).toHaveBeenCalledWith(T('answerSent'));
  });

  it('flattens a line break into a space and shows the counter only near the limit', async () => {
    const box = await open();
    await typeInto(box, 'a\nb');
    expect(state.container.querySelector('textarea')!.value).toBe('a b');
    expect(state.container.textContent).not.toContain(T('remaining'));
    await typeInto(state.container.querySelector('textarea')!, 'x'.repeat(170));
    expect(state.container.textContent).toContain(`${T('remaining')} {"count":30}`);
  });

  it('closes on Cancel with nothing sent, and Escape ends the box but never reaches the viewer', async () => {
    const box = await open();
    await typeInto(box, 'draft');
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    await act(async () => {
      state.container
        .querySelector('textarea')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(outer).not.toHaveBeenCalled();
    expect(state.container.querySelector('textarea')).toBeNull();
    expect(actions.answer).not.toHaveBeenCalled();
    // The keyboard person is put back on the sticker, which still holds the Flash while focused.
    expect(state.container.contains(document.activeElement)).toBe(true);
    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(lastHold()).toBe(false);
    await click(button(T('open')));
    await click(button(T('cancel')));
    expect(state.container.querySelector('textarea')).toBeNull();
  });
});

describe('a slider', () => {
  it('holds once moved, sends the value on Send, and shows the average only if the API gave it', async () => {
    actions.answer.mockResolvedValue({
      ok: true,
      myAnswer: { choice: 80 },
      results: { average: 64 },
    });
    await show([slider]);
    const range = state.container.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '80');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(lastHold()).toBe(true);
    await click(button(T('send')));
    expect(actions.answer).toHaveBeenCalledWith('f1', 's1', { choice: 80 });
    expect(state.container.textContent).toContain(`${T('average')} {"average":64}`);
    expect(lastHold()).toBe(false);
    expect(state.container.querySelector<HTMLInputElement>('input[type="range"]')!.disabled).toBe(
      true,
    );
  });
});

describe('changing one’s mind about a question', () => {
  it('takes the answer back with a button and says so', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    actions.withdraw.mockResolvedValue(true);
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await click(button(T('withdraw')));
    expect(actions.withdraw).toHaveBeenCalledWith('f1', 'q1');
    expect(spies.said).toHaveBeenCalledWith(T('withdrawn'));
    expect(state.container.textContent).toContain(T('withdrawn'));
    expect(state.container.querySelector('button')).toBeNull();
  });

  it('says it failed, and keeps the answer, when the withdrawal does not go through', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    actions.withdraw.mockResolvedValue(false);
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await click(button(T('withdraw')));
    expect(spies.said).toHaveBeenLastCalledWith(T('errors.failed'));
    expect(button(T('withdraw'))).toBeTruthy();
  });
});

describe('a mention', () => {
  it('is a link to the chat with the author for the person mentioned, and says so by name', async () => {
    await show([mention]);
    const link = state.container.querySelector<HTMLAnchorElement>('a')!;
    expect(link.getAttribute('href')).toBe('/chat/match-9');
    expect(link.textContent).toContain('"name":"@Ana"');
  });

  it('is not drawn at all for anybody else, whose view holds no such entry', async () => {
    await show([{ id: 'm2', type: 'MENTION', nickname: 'bea', ...at }]);
    expect(state.container.querySelector('a')).toBeNull();
    expect(state.container.textContent).toBe('');
  });
});

describe('the layer going away', () => {
  it('lets the Flash go on: its hold is released', async () => {
    await show([question]);
    await click(button(T('open')));
    expect(lastHold()).toBe(true);
    await act(async () => state.root.render(null));
    expect(lastHold()).toBe(false);
  });
});
