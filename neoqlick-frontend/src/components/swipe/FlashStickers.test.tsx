// @vitest-environment happy-dom
import { act, useCallback, useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', async () => (await import('./composer/test-support')).intlMock);
const actions = vi.hoisted(() => ({ answer: vi.fn(), withdraw: vi.fn() }));
vi.mock('@/app/[locale]/swipe/flash/[id]/actions', () => ({
  answerStickerAction: actions.answer,
  withdrawAnswerAction: actions.withdraw,
}));

import { parseViewStickers, type StickerState } from '@/lib/flash-stickers';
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

/*
 * What the viewer does around the layer: it keeps the outcomes by Flash and sticker, it can take the
 * layer away and bring it back (Next, then Back), and its root is the element an open box is drawn in.
 */
const viewer = { show: (_shown: boolean) => {} };
const setShown = (shown: boolean) => viewer.show(shown);
function Viewer({ raw }: { raw: object[] }) {
  const [shown, show] = useState(true);
  const [outcomes, setOutcomes] = useState<Record<string, StickerState>>({});
  useEffect(() => {
    viewer.show = show;
  }, []);
  const keep = useCallback(
    (_flashId: string, stickerId: string, outcome: StickerState) =>
      setOutcomes((now) => (now[stickerId] === outcome ? now : { ...now, [stickerId]: outcome })),
    [],
  );
  return (
    <div data-phase="playing">
      {shown ? (
        <FlashStickers
          flashId="f1"
          stickers={parseViewStickers(raw)}
          authorName="Ana"
          chatHref={(id) => `/chat/${id}`}
          onHold={spies.hold}
          onGone={spies.gone}
          announce={spies.said}
          outcomes={outcomes}
          onOutcome={keep}
        />
      ) : null}
    </div>
  );
}

async function show(raw: object[]) {
  await act(async () => state.root.render(<Viewer raw={raw} />));
}
const offline = async () => {
  throw new Error('Failed to fetch');
};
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

const escape = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

describe('Escape inside an open sticker', () => {
  let outer = vi.fn();
  beforeEach(() => {
    outer = vi.fn();
    document.body.addEventListener('keydown', outer);
  });
  afterEach(() => {
    document.body.removeEventListener('keydown', outer);
  });

  it('with the focus on Send or Cancel ends the draft and never reaches the viewer', async () => {
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'draft');
    await escape(button(T('send')));
    expect(outer).not.toHaveBeenCalled();
    expect(state.container.querySelector('textarea')).toBeNull();
    await click(button(T('open')));
    await escape(button(T('cancel')));
    expect(outer).not.toHaveBeenCalled();
    expect(state.container.querySelector('textarea')).toBeNull();
  });

  it('on a slider that was moved ends the draft from the slider itself', async () => {
    await show([slider]);
    const range = state.container.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '80');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await escape(range);
    expect(outer).not.toHaveBeenCalled();
    expect(state.container.textContent).not.toContain(T('send'));
  });

  it('while the answer is on its way is ignored, and does not reach the viewer either', async () => {
    let finish: (value: unknown) => void = () => undefined;
    actions.answer.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await escape(state.container.querySelector('textarea')!);
    expect(outer).not.toHaveBeenCalled();
    expect(state.container.querySelector('textarea')).not.toBeNull();
    await act(async () => finish({ ok: true, myAnswer: { text: 'hi' }, results: null }));
  });

  it('finds the focus in the sticker, not on the page, when Send starts, so Escape is still kept', async () => {
    actions.answer.mockImplementation(() => new Promise(() => {}));
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await act(async () => button(T('send')).focus());
    await click(button(T('send')));
    const at = document.activeElement!;
    expect(at).not.toBe(document.body);
    expect(state.container.contains(at)).toBe(true);
    // A disabled control does not keep the focus in a browser: the sticker itself does.
    expect(at).toBe(state.container.querySelector('[data-sticker]'));
    await escape(at);
    expect(outer).not.toHaveBeenCalled();
  });

  it('finds the focus in the sticker when a withdrawal starts, so Escape is still kept', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    actions.withdraw.mockImplementation(() => new Promise(() => {}));
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await act(async () => button(T('withdraw')).focus());
    await click(button(T('withdraw')));
    const at = document.activeElement!;
    expect(at).not.toBe(document.body);
    expect(state.container.contains(at)).toBe(true);
    await escape(at);
    expect(outer).not.toHaveBeenCalled();
  });

  it('on a sticker with nothing open is left to the viewer', async () => {
    await show([poll]);
    await escape(button('Tea'));
    expect(outer).toHaveBeenCalledTimes(1);
  });
});

describe('where the focus is after an answer', () => {
  it('is on the sticker, not the page, once the answer has been sent', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    await show([question]);
    await click(button(T('open')));
    const box = state.container.querySelector('textarea')!;
    await typeInto(box, 'hi');
    await act(async () => button(T('send')).focus());
    await click(button(T('send')));
    expect(state.container.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('is on the box again, with its text, when the answer failed', async () => {
    actions.answer.mockResolvedValue({ ok: false, why: 'failed' });
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await act(async () => button(T('send')).focus());
    await click(button(T('send')));
    expect(document.activeElement).toBe(state.container.querySelector('textarea'));
  });

  it('is on a poll’s option again after a failure', async () => {
    actions.answer.mockResolvedValue({ ok: false, why: 'failed' });
    await show([poll]);
    await act(async () => button('Tea').focus());
    await click(button('Tea'));
    expect(document.activeElement).toBe(button('Tea'));
  });
});

describe('a newer view', () => {
  it('wins over what the viewer kept of an answer', async () => {
    actions.answer.mockResolvedValue({
      ok: true,
      myAnswer: { choice: 0 },
      results: { percent: [60, 40] },
    });
    await show([poll]);
    await click(button('Tea'));
    expect(state.container.textContent).toContain('"percent":60');
    await act(async () => setShown(false));
    await act(async () =>
      state.root.render(
        <Viewer raw={[{ ...poll, myAnswer: { choice: 0 }, results: { percent: [75, 25] } }]} />,
      ),
    );
    await act(async () => setShown(true));
    expect(state.container.textContent).toContain('"percent":75');
    expect(state.container.textContent).not.toContain('"percent":60');
  });
});

describe('a call that is rejected (offline, a page from before a deploy)', () => {
  it('is a failure for a poll: it says so, holds nothing and can be tapped again', async () => {
    actions.answer.mockImplementationOnce(offline);
    await show([poll]);
    await click(button('Tea'));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('errors.failed'));
    expect(state.container.textContent).not.toContain(T('sending'));
    expect(lastHold()).toBe(false);
    expect(button('Tea').hasAttribute('disabled')).toBe(false);
  });

  it('keeps a question’s box, its text and the hold, and can send again', async () => {
    actions.answer.mockImplementationOnce(offline);
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hello');
    await click(button(T('send')));
    expect(state.container.querySelector('textarea')!.value).toBe('hello');
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('errors.failed'));
    expect(button(T('send')).hasAttribute('disabled')).toBe(false);
    expect(lastHold()).toBe(true);
  });

  it('keeps the answer and says the withdrawal failed, visibly, and can try again', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    actions.withdraw.mockImplementationOnce(offline).mockResolvedValueOnce(true);
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await click(button(T('withdraw')));
    expect(state.container.querySelector('[role="alert"]')!.textContent).toBe(T('withdrawFailed'));
    expect(button(T('withdraw')).hasAttribute('disabled')).toBe(false);
    await click(button(T('withdraw')));
    expect(state.container.textContent).toContain(T('withdrawn'));
  });
});

describe('what the viewer keeps of an answer', () => {
  it('shows a poll answered, with its result, after the next Flash and Back', async () => {
    actions.answer.mockResolvedValue({
      ok: true,
      myAnswer: { choice: 1 },
      results: { percent: [20, 80] },
    });
    await show([poll]);
    await click(button('Coffee'));
    await act(async () => setShown(false));
    expect(state.container.querySelector('[data-sticker]')).toBeNull();
    await act(async () => setShown(true));
    expect(button('Coffee').getAttribute('aria-pressed')).toBe('true');
    expect(button('Coffee').hasAttribute('disabled')).toBe(true);
    expect(state.container.textContent).toContain('"percent":80');
    expect(state.container.textContent).not.toContain(T('notice'));
    expect(actions.answer).toHaveBeenCalledTimes(1);
  });

  it('keeps a question’s answer with its Withdraw, and the withdrawal too', async () => {
    actions.answer.mockResolvedValue({ ok: true, myAnswer: { text: 'hi' }, results: null });
    actions.withdraw.mockResolvedValue(true);
    await show([question]);
    await click(button(T('open')));
    await typeInto(state.container.querySelector('textarea')!, 'hi');
    await click(button(T('send')));
    await act(async () => setShown(false));
    await act(async () => setShown(true));
    expect(state.container.textContent).toContain(T('answerSent'));
    await click(button(T('withdraw')));
    await act(async () => setShown(false));
    await act(async () => setShown(true));
    expect(state.container.textContent).toContain(T('withdrawn'));
    expect(state.container.querySelector('button')).toBeNull();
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
    // The keyboard person is put back on the sticker.
    expect(state.container.contains(document.activeElement)).toBe(true);
    await click(button(T('open')));
    await click(button(T('cancel')));
    expect(state.container.querySelector('textarea')).toBeNull();
  });

  it('lets the timer go on after Cancel by touch: the box’s own focus does not stay as a hold', async () => {
    // A text field always matches :focus-visible; a button touched does not.
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ':focus-visible'
        ? this instanceof HTMLTextAreaElement
        : matches.call(this, selector);
    });
    try {
      const box = await open();
      await typeInto(box, 'draft');
      expect(lastHold()).toBe(true);
      await click(button(T('cancel')));
      expect(state.container.querySelector('textarea')).toBeNull();
      expect(lastHold()).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('holds while a keyboard focus is on its button, and lets go when the focus leaves', async () => {
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ':focus-visible' ? true : matches.call(this, selector);
    });
    try {
      await show([question]);
      await act(async () => button(T('open')).focus());
      expect(lastHold()).toBe(true);
      await act(async () => button(T('open')).blur());
      expect(lastHold()).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('is drawn upright and full size in the viewer’s root, inside what the keyboard leaves', async () => {
    const viewport = {
      height: 300,
      offsetTop: 40,
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
    try {
      await show([{ ...question, scale: 0.4, rotation: 0.05, x: 0.9, y: 0.9 }]);
      const sticker = state.container.querySelector<HTMLElement>('[data-sticker]')!;
      expect(sticker.closest<HTMLElement>('[style*="rotate"]')).not.toBeNull();
      await click(button(T('open')));
      const open = state.container
        .querySelector('textarea')!
        .closest<HTMLElement>('[data-sticker]')!;
      expect(open.closest('[style*="rotate"]')).toBeNull();
      expect(open.closest('[data-phase]')).not.toBeNull();
      const layer = open.parentElement!.parentElement!;
      expect(layer.style.top).toBe('40px');
      expect(layer.style.height).toBe('300px');
      // Nothing of the sticker stays in its place while the box is open.
      expect(state.container.querySelectorAll('[data-sticker]')).toHaveLength(1);
      await click(button(T('cancel')));
      expect(
        state.container.querySelector('[data-sticker]')!.closest('[style*="rotate"]'),
      ).not.toBeNull();
    } finally {
      Reflect.deleteProperty(window, 'visualViewport');
    }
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

  it('says the answered value, not a draft, to a screen reader once answered', async () => {
    await show([{ ...slider, myAnswer: { choice: 30 }, results: { average: 50 } }]);
    const range = state.container.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(range.getAttribute('aria-valuetext')).toBe(`${T('sliderValue')} {"value":30}`);
    expect(range.value).toBe('30');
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
    expect(spies.said).toHaveBeenLastCalledWith(T('withdrawFailed'));
    expect(button(T('withdraw'))).toBeTruthy();
  });
});

describe('a sticker that sticks out of the frame', () => {
  it('is shifted back inside, whatever its width', async () => {
    const real = Element.prototype.getBoundingClientRect;
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const own = String(this.getAttribute('class'));
      const box = (left: number, right: number) =>
        ({ left, right, top: 100, bottom: 200, width: right - left, height: 100 }) as DOMRect;
      if (own.includes('item')) return box(150, 260);
      if (own.includes('layer')) return box(0, 200);
      return real.call(this);
    });
    try {
      await show([mention]);
      const item = state.container.querySelector<HTMLElement>('a')!.parentElement!;
      expect(item.style.translate).toBe('-60px 0px');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('measuring where a sticker is', () => {
  it('happens when it changes size, not each time the viewer draws (ten times a second)', async () => {
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    try {
      await show([mention]);
      spy.mockClear();
      for (let draw = 0; draw < 5; draw += 1) await show([mention]);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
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
