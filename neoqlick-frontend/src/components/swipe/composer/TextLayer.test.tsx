// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_TEXT_STYLE } from '@/lib/flash-composer/elements';
import { TEXT_MAX } from '@/lib/flash-composer/limits';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);

import { TextLayer } from './TextLayer';
import { click, key, mounted } from './test-support';

const state = mounted();
const T = (name: string) => `FlashComposer.${name}`;

async function open(text = '', onDone = vi.fn(), registerEscape = vi.fn()) {
  await act(async () =>
    state.root.render(
      <TextLayer
        initial={{ text, style: DEFAULT_TEXT_STYLE }}
        onDone={onDone}
        registerEscape={registerEscape}
      />,
    ),
  );
  return { onDone, registerEscape };
}
const field = () => state.container.querySelector('textarea')!;
const type = (value: string) =>
  act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
const byLabel = (label: string) =>
  [...state.container.querySelectorAll<HTMLElement>('button')].find(
    (button) => button.getAttribute('aria-label') === label || button.textContent?.includes(label),
  )!;

describe('the text layer', () => {
  it('opens with the field focused and labelled, in a region of its own', async () => {
    await open('Hi');
    expect(document.activeElement).toBe(field());
    expect(field().getAttribute('aria-label')).toBe(T('text.label'));
    expect(field().value).toBe('Hi');
    expect(state.container.querySelector('section')?.getAttribute('aria-label')).toBe(
      T('text.layer'),
    );
  });

  it('gives five fonts, twelve colours, three backgrounds and three alignments, each named', async () => {
    await open();
    const groups = [...state.container.querySelectorAll('fieldset')].map((group) => [
      group.querySelector('legend')?.textContent,
      group.querySelectorAll('button').length,
    ]);
    expect(groups).toEqual([
      [T('text.font'), 5],
      [T('text.color'), 12],
      [T('text.background'), 3],
      [T('text.align'), 3],
    ]);
    const colours = [
      ...state.container.querySelectorAll('fieldset')[1]!.querySelectorAll('button'),
    ];
    expect(
      colours.every((swatch) => swatch.getAttribute('aria-label')?.startsWith(T('colors.'))),
    ).toBe(true);
  });

  it('hands back what was typed with the style chosen, on Done', async () => {
    const { onDone } = await open();
    await type('Hello there');
    await click(byLabel(T('fonts.mono')));
    await click(byLabel(T('colors.coral')));
    await click(byLabel(T('backgrounds.solid')));
    await click(byLabel(T('aligns.right')));
    await click(byLabel(T('text.done')));
    expect(onDone).toHaveBeenCalledWith({
      text: 'Hello there',
      style: { font: 'mono', color: 'coral', background: 'solid', align: 'right' },
    });
  });

  it('marks the chosen style as pressed', async () => {
    await open();
    expect(byLabel(T('fonts.display700')).getAttribute('aria-pressed')).toBe('true');
    await click(byLabel(T('fonts.body')));
    expect(byLabel(T('fonts.body')).getAttribute('aria-pressed')).toBe('true');
    expect(byLabel(T('fonts.display700')).getAttribute('aria-pressed')).toBe('false');
  });

  it('strips what must not be typed and stops at 200 code points', async () => {
    await open();
    await type('a‮b\u0007c');
    expect(field().value).toBe('abc');
    await type('😀'.repeat(300));
    expect(Array.from(field().value)).toHaveLength(TEXT_MAX);
    expect(field().maxLength).toBe(TEXT_MAX);
  });

  it('ends on Escape without closing the composer, and on Ctrl or Cmd with Enter', async () => {
    const { onDone } = await open('x');
    const stop = vi.fn();
    await act(async () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      event.stopPropagation = stop;
      field().dispatchEvent(event);
    });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
    await key(field(), 'Enter', { ctrlKey: true });
    await key(field(), 'Enter', { metaKey: true });
    expect(onDone).toHaveBeenCalledTimes(3);
  });

  it('leaves a plain Enter to make a new line', async () => {
    const { onDone } = await open('x');
    await key(field(), 'Enter');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('lets the composer’s own Escape end it with what is typed now, and lets go on close', async () => {
    const { onDone, registerEscape } = await open();
    await type('typed');
    const end = registerEscape.mock.calls.at(-1)![0] as () => void;
    end();
    expect(onDone).toHaveBeenCalledWith({ text: 'typed', style: DEFAULT_TEXT_STYLE });
    await act(async () => state.root.render(null));
    expect(registerEscape).toHaveBeenLastCalledWith(null);
  });
});
