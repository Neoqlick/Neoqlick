// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { Chip } from './Chip';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Chip', () => {
  async function show(pressed: boolean, onClick = () => {}) {
    const container = document.createElement('div');
    document.body.append(container);
    await act(async () =>
      createRoot(container).render(
        <Chip pressed={pressed} onClick={onClick}>
          Noir
        </Chip>,
      ),
    );
    return container.querySelector('button')!;
  }

  it('is a toggle button that says whether it is on', async () => {
    const off = await show(false);
    expect(off.type).toBe('button');
    expect(off.getAttribute('aria-pressed')).toBe('false');
    expect((await show(true)).getAttribute('aria-pressed')).toBe('true');
  });

  it('calls back when pressed', async () => {
    const onClick = vi.fn();
    const chip = await show(false, onClick);
    await act(async () => chip.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
