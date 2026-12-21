// @vitest-environment happy-dom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', async () => (await import('./test-support')).intlMock);

import { AdjustPanel } from './AdjustPanel';
import { click, mounted } from './test-support';

const state = mounted();
const T = (name: string) => `FlashComposer.adjust.${name}`;

async function open(canEdit: boolean) {
  const calls = { onAction: vi.fn(), onClose: vi.fn() };
  await act(async () => state.root.render(<AdjustPanel canEdit={canEdit} {...calls} />));
  return calls;
}
const button = (name: string) =>
  [...state.container.querySelectorAll('button')].find((b) => b.textContent === T(name))!;

describe('the adjust panel', () => {
  it('does what the keys do, as buttons, with moves of 5 % of the frame', async () => {
    const { onAction } = await open(false);
    await click(button('left'));
    await click(button('down'));
    await click(button('larger'));
    await click(button('smaller'));
    await click(button('rotateRight'));
    await click(button('rotateLeft'));
    expect(onAction.mock.calls.map(([action]) => action)).toEqual([
      { kind: 'move', dx: -0.05, dy: 0 },
      { kind: 'move', dx: 0, dy: 0.05 },
      { kind: 'scale', by: 1.1 },
      { kind: 'scale', by: 1 / 1.1 },
      { kind: 'rotate', by: expect.closeTo(5 / 360, 6) },
      { kind: 'rotate', by: expect.closeTo(-5 / 360, 6) },
    ]);
  });

  it('can edit a text and delete an element, and offers editing only for a text', async () => {
    const withEdit = await open(true);
    await click(button('edit'));
    await click(button('delete'));
    expect(withEdit.onAction.mock.calls.map(([action]) => action.kind)).toEqual(['edit', 'remove']);
    await open(false);
    expect(button('edit')).toBeUndefined();
    expect(button('delete')).toBeTruthy();
  });

  it('focuses its first button and closes with Done', async () => {
    const { onClose } = await open(false);
    expect(document.activeElement).toBe(button('left'));
    await click(button('done'));
    expect(onClose).toHaveBeenCalled();
  });
});
