// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { emojiBox, halfEm, textBox, timeBox } from '@/lib/flash-composer/test-elements';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);

import { blockOf } from '@/lib/flash-composer/blocks';
import { ElementsLayer, elementStyle, lineStyle, unit, withAlpha } from './ElementsLayer';
import { key, mounted } from './test-support';

const state = mounted();
const noop = () => {};

function show(
  props: Partial<Parameters<typeof ElementsLayer>[0]> & {
    elements: Parameters<typeof ElementsLayer>[0]['elements'];
  },
) {
  return act(async () =>
    state.root.render(
      <ElementsLayer
        measure={halfEm}
        selectedId={null}
        fontsVersion={0}
        onSelect={noop}
        onKey={noop}
        trash={null}
        {...props}
      />,
    ),
  );
}
const items = () => [...state.container.querySelectorAll<HTMLElement>('[data-element-id]')];

describe('the elements over the frame', () => {
  it('shows each element as a button with a name a screen reader can say', async () => {
    await show({ elements: [textBox(), emojiBox(), timeBox()] });
    expect(items().map((item) => item.getAttribute('aria-label'))).toEqual([
      'FlashComposer.editor.element.text {"text":"Hello"}',
      'FlashComposer.editor.element.emoji {"emoji":"😀"}',
      'FlashComposer.editor.element.time {"time":"14:05"}',
    ]);
    for (const item of items()) {
      expect(item.tagName).toBe('BUTTON');
      expect(item.getAttribute('aria-describedby')).toBeTruthy();
    }
    expect(
      state.container.querySelector('#' + CSS.escape(items()[0]!.getAttribute('aria-describedby')!))
        ?.textContent,
    ).toBe('FlashComposer.editor.elementKeys');
  });

  it('puts an element where its fractions say, scaled and turned around its centre', () => {
    const element = textBox({ x: 0.25, y: 0.75, scale: 2, rotation: 0.125 });
    const style = elementStyle(element, blockOf(element, halfEm)) as Record<string, string>;
    expect(style.left).toBe('25%');
    expect(style.top).toBe('75%');
    expect(style.transform).toBe('translate(-50%, -50%) rotate(0.125turn) scale(2)');
    expect(style['--inverse-scale']).toBe('0.5');
    expect(style.width).toBe(unit(5 * 32));
  });

  it('sets each line where the overlay draws it, by the box’s alignment', () => {
    // 'abcd' is 128 px wide and 'ab' 64 px, in a box of 128: right-aligned, the second starts at 64.
    const block = blockOf(textBox({ text: 'abcd\nab', align: 'right' }), halfEm);
    expect(lineStyle(block, block.lines[0]!, 0).left).toBe(unit(0));
    expect(lineStyle(block, block.lines[1]!, 1).left).toBe(unit(64));
    expect(lineStyle(block, block.lines[1]!, 1).top).toBe(unit(80));
    const centred = blockOf(textBox({ text: 'abcd\nab', align: 'center' }), halfEm);
    expect(lineStyle(centred, centred.lines[1]!, 1).left).toBe(unit(32));
    const left = blockOf(textBox({ text: 'abcd\nab', align: 'left' }), halfEm);
    expect(lineStyle(left, left.lines[1]!, 1).left).toBe(unit(0));
  });

  it('draws the lines it was given, one span each', async () => {
    await show({ elements: [textBox({ text: 'abcd\nab' })] });
    expect([...state.container.querySelectorAll('span')].map((line) => line.textContent)).toEqual([
      'abcd',
      'ab',
    ]);
  });

  it('draws a solid background as the overlay will and none for plain text', () => {
    const solid = textBox({ color: 'coral', background: 'solid' });
    const style = elementStyle(solid, blockOf(solid, halfEm)) as Record<string, string>;
    expect(style.background).toBe('color-mix(in srgb, #ff5a7a 100%, transparent)');
    const plain = textBox({ background: 'none' });
    expect(elementStyle(plain, blockOf(plain, halfEm))).not.toHaveProperty('background');
  });

  it('marks the selected element and tells the page which one has the focus', async () => {
    const onSelect = vi.fn();
    await show({
      elements: [textBox({ id: 'a' }), textBox({ id: 'b' })],
      selectedId: 'b',
      onSelect,
    });
    expect(items().map((item) => item.dataset.selected)).toEqual([undefined, 'true']);
    await act(async () => items()[0]!.focus());
    expect(onSelect).toHaveBeenCalledWith('a');
  });
});

describe('the keyboard on an element', () => {
  it('sends each key of the spec to the page with its action', async () => {
    const onKey = vi.fn();
    await show({ elements: [textBox()], onKey });
    const target = items()[0]!;
    await key(target, 'ArrowLeft');
    await key(target, 'ArrowDown', { shiftKey: true });
    await key(target, '+');
    await key(target, ']');
    await key(target, 'Delete');
    await key(target, 'Enter');
    expect(onKey.mock.calls.map(([id, action]) => [id, action.kind])).toEqual([
      ['t1', 'move'],
      ['t1', 'move'],
      ['t1', 'scale'],
      ['t1', 'rotate'],
      ['t1', 'remove'],
      ['t1', 'edit'],
    ]);
    expect(onKey.mock.calls[1]![1]).toEqual({ kind: 'move', dx: 0, dy: 0.05 });
    expect(onKey.mock.calls[0]![2]).toBe('t1:move');
  });

  it('leaves other keys and the browser’s own shortcuts alone', async () => {
    const onKey = vi.fn();
    await show({ elements: [textBox()], onKey });
    const target = items()[0]!;
    await key(target, 'a');
    await key(target, 'Tab');
    await key(target, '+', { ctrlKey: true });
    await key(target, 'ArrowLeft', { metaKey: true });
    expect(onKey).not.toHaveBeenCalled();
  });
});

describe('the trash target', () => {
  it('is drawn only while an element is dragged, and lights up over it', async () => {
    await show({ elements: [textBox()], trash: null });
    expect(state.container.querySelector('[data-over]')).toBeNull();
    await show({ elements: [textBox()], trash: { over: false } });
    expect(state.container.querySelector('[data-over]')?.getAttribute('data-over')).toBe('false');
    await show({ elements: [textBox()], trash: { over: true } });
    expect(state.container.querySelector('[data-over]')?.getAttribute('data-over')).toBe('true');
  });
});

describe('helpers', () => {
  it('measures a length of the 1080 px overlay as a share of the frame’s width', () => {
    expect(unit(1080)).toBe('100.0000cqw');
    expect(unit(540)).toBe('50.0000cqw');
  });

  it('turns a hex colour and an alpha into a CSS colour', () => {
    expect(withAlpha('#1a1033', 0.55)).toBe('color-mix(in srgb, #1a1033 55%, transparent)');
  });
});
