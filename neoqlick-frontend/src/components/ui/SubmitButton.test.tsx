// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubmitButton } from './SubmitButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SubmitButton with a confirmation', () => {
  let container: HTMLDivElement;
  let root: Root;
  const confirm = vi.fn();

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    confirm.mockReset();
    vi.stubGlobal('confirm', confirm);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render(question?: string) {
    await act(async () => {
      root.render(
        <form>
          <SubmitButton name="decision" value="end" confirm={question}>
            End
          </SubmitButton>
        </form>,
      );
    });
  }

  /** A click; true when the form would have been sent (nobody stopped it). */
  function click(): boolean {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    container.querySelector('button')!.dispatchEvent(event);
    return !event.defaultPrevented;
  }

  it('asks the question and sends nothing on a "no"', async () => {
    confirm.mockReturnValue(false);
    await render('End this Live now?');
    expect(click()).toBe(false);
    expect(confirm).toHaveBeenCalledWith('End this Live now?');
  });

  it('sends on a "yes"', async () => {
    confirm.mockReturnValue(true);
    await render('End this Live now?');
    expect(click()).toBe(true);
  });

  it('does not ask when there is nothing to confirm', async () => {
    await render();
    expect(click()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
