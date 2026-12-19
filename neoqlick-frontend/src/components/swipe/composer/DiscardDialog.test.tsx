// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DiscardDialog } from './DiscardDialog';

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // happy-dom has no modal dialog: a stand-in that sets `open`, as the browser does.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const show = (open: boolean, keep = vi.fn(), discard = vi.fn()) =>
  act(async () => root.render(<DiscardDialog open={open} onKeep={keep} onDiscard={discard} />));

describe('the discard question', () => {
  it('opens as a modal dialog with Keep editing in focus', async () => {
    await show(false);
    expect(container.querySelector('dialog')!.hasAttribute('open')).toBe(false);
    await show(true);
    const dialog = container.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe('flash-discard-title');
    expect(document.activeElement?.textContent).toBe('FlashComposer.discard.keep');
  });

  it('Keep editing and Discard each tell the page', async () => {
    const keep = vi.fn();
    const discard = vi.fn();
    await show(true, keep, discard);
    const [first, second] = [...container.querySelectorAll('button')];
    await act(async () => first!.click());
    await act(async () => second!.click());
    expect(keep).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('takes Escape as Keep editing and never closes by itself', async () => {
    const keep = vi.fn();
    await show(true, keep);
    const cancel = new Event('cancel', { cancelable: true });
    await act(async () => container.querySelector('dialog')!.dispatchEvent(cancel));
    expect(cancel.defaultPrevented).toBe(true);
    expect(keep).toHaveBeenCalledTimes(1);
  });

  it('takes a close by the browser (a repeated Escape) as Keep editing, but not its own close', async () => {
    const keep = vi.fn();
    await show(true, keep);
    const dialog = container.querySelector('dialog')!;
    dialog.removeAttribute('open');
    await act(async () => dialog.dispatchEvent(new Event('close')));
    expect(keep).toHaveBeenCalledTimes(1);
    // The page closes it after an answer: the `close` that follows asks nothing more.
    await show(true, keep);
    await show(false, keep);
    await act(async () => dialog.dispatchEvent(new Event('close')));
    expect(keep).toHaveBeenCalledTimes(1);
  });
});
